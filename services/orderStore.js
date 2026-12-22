const { config, publicClient } = require('../config/chain');
const NFT = require('../models/NFT');
const Order = require('../models/Order');
const {
  OrderError, buildOrder, confirmedBlock, isSignatureStillValid, isSignatureValid, orderHash,
  readOrderState, readTokenURI, readWethLimit,
} = require('./seaport');

const LIVE = ['active', 'inactive'];
const SETTLED = ['filled', 'cancelled'];
const MAX_CONFLICTS = 20;
const OFFER_MESSAGE = 'Cancel your old offer first; it could be accepted again';
// Selama ini reorg masih mungkin, jadi filled/cancelled tetap diperiksa ulang.
const FINALITY_BLOCKS = Math.max(64, Number(config.confirmations));
/** Order yang statusnya masih bisa berubah. */
const UNSETTLED = { $or: [{ status: { $in: LIVE } }, { status: { $in: SETTLED }, final: { $ne: true } }] };
/**
 * Order yang tanda tangannya masih bisa dieksekusi di Seaport, sekarang atau nanti, walau situs ini
 * tidak menyajikannya sebagai aktif. Hanya pembatalan di chain atau waktu yang mengakhirinya.
 */
const executable = () => ({
  $or: [{ status: { $in: LIVE } }, { status: 'cancelled', reason: 'TOKEN_REUSED' }],
  endTime: { $gt: new Date() },
});
const isExecutable = (order) =>
  (LIVE.includes(order.status) || order.reason === 'TOKEN_REUSED') && order.endTime > new Date();
const isUnsettled = (order) => LIVE.includes(order.status) || (SETTLED.includes(order.status) && !order.final);

const toJson = (value) => JSON.parse(JSON.stringify(value, (k, v) => (typeof v === 'bigint' ? v.toString() : v)));
const tokenOf = ({ contractAddress, tokenId }) => ({ contractAddress, tokenId });

const activeListings = (extra) => ({ kind: 'listing', status: 'active', endTime: { $gt: new Date() }, ...extra });
const CHEAPEST = { priceWei: 1, _id: 1 };

async function syncListing(nftId) {
  const cheapest = () => Order.findOne(activeListings({ nft: nftId })).sort(CHEAPEST);
  let best = await cheapest();
  // Penulisan bisa kalah cepat dari penyegaran lain, jadi periksa lagi setelah menulis.
  for (let attempt = 0; attempt < 3; attempt++) {
    const listing = best && { orderHash: best.orderHash, priceWei: best.priceWei, endTime: best.endTime };
    await NFT.updateOne({ _id: nftId }, listing ? { $set: { listing } } : { $unset: { listing: 1 } });
    const now = await cheapest();
    if (now?.orderHash === best?.orderHash) return;
    best = now;
  }
}

/** Perbaiki NFT.listing yang tidak cocok dengan tabel order, misalnya karena proses mati di tengah. */
async function reconcileListings() {
  const [cheapest, listed] = await Promise.all([
    Order.aggregate([
      { $match: activeListings() },
      { $sort: CHEAPEST },
      { $group: { _id: '$nft', orderHash: { $first: '$orderHash' } } },
    ]),
    NFT.find({ 'listing.orderHash': { $type: 'string' } }, 'listing.orderHash'),
  ]);
  const wanted = new Map(cheapest.map((row) => [String(row._id), row.orderHash]));
  const actual = new Map(listed.map((nft) => [String(nft._id), nft.listing.orderHash]));
  for (const nftId of new Set([...wanted.keys(), ...actual.keys()])) {
    if (wanted.get(nftId) !== actual.get(nftId)) await syncListing(nftId);
  }
}

/** Tandai order yang lewat waktu. Tidak butuh RPC. */
async function expireOrders() {
  const due = {
    $or: [{ status: { $in: LIVE } }, { status: 'cancelled', reason: 'TOKEN_REUSED' }],
    endTime: { $lte: new Date() },
  };
  const nftIds = await Order.distinct('nft', { ...due, kind: 'listing' });
  await Order.updateMany(due, { status: 'expired', reason: null });
  for (const nftId of nftIds) await syncListing(nftId);
}

/**
 * Apakah token di chain masih token yang ditautkan ke NFT ini? Setelah reorg, nomor yang sama bisa
 * menjadi milik mint lain. Tautan di DB saja tidak cukup karena indexer bisa tertinggal.
 */
async function isTokenOfNft(nftId, token, blockNumber) {
  const nft = await NFT.findOne({ _id: nftId, ...tokenOf(token) });
  return Boolean(nft) && (await readTokenURI(token.tokenId, blockNumber)) === nft.metadataURL;
}

const readState = (order, blockNumber) =>
  readOrderState({
    kind: order.kind,
    orderHash: order.orderHash,
    offerer: order.offerer,
    tokenId: order.tokenId,
    priceWei: order.priceWei.toString(),
    counter: order.components.counter,
    blockNumber,
  });

async function evaluate(order) {
  const state = await readState(order);
  if (!LIVE.includes(state.status)) return state;
  if (order.endTime <= new Date()) return { status: 'expired', reason: null };
  if (state.reason !== 'TOKEN_MISSING' && !(await isTokenOfNft(order.nft, order))) {
    // Tidak boleh ditawarkan lagi di sini, tetapi tanda tangannya masih sah di Seaport.
    return { status: 'cancelled', reason: 'TOKEN_REUSED' };
  }
  if (state.status === 'active' && !(await isSignatureStillValid(order))) {
    return { status: 'inactive', reason: 'SIGNATURE_INVALID' };
  }
  return state;
}

/** Samakan satu order dengan chain. Aman diulang kapan saja, termasuk setelah reorg. */
async function refreshOrder(order) {
  const { status, reason } = await evaluate(order);
  let settledBlock = null;
  let final = false;
  if (SETTLED.includes(status) && reason !== 'TOKEN_REUSED') {
    const head = Number(await publicClient.getBlockNumber());
    settledBlock = order.settledBlock ?? head;
    final = head - settledBlock >= FINALITY_BLOCKS;
  }
  const update = { status, reason, settledBlock, final, queued: false, checkedAt: new Date() };
  order.set(update);
  await Order.updateOne({ _id: order._id }, update); // bukan save(): order bisa sudah dihapus
  if (order.kind === 'listing') await syncListing(order.nft);
  return order;
}

async function refreshAll(orders) {
  for (const order of orders) await refreshOrder(order);
}
const refreshOrders = async (filter) => refreshAll(await Order.find(filter));

/** Antrekan pemeriksaan ulang tanpa RPC. Status lama tetap tersaji sampai gilirannya. */
const queueOrders = (filter) => Order.updateMany(filter, { queued: true });

/**
 * Antrekan order yang status aktifnya tidak bisa dipercaya lagi. Sampai diperiksa, order itu tidak
 * tersaji sebagai aktif.
 */
async function suspendOrders(filter) {
  const active = { $and: [filter, { status: 'active' }] };
  const nftIds = await Order.distinct('nft', { ...active, kind: 'listing' });
  await queueOrders(filter);
  await Order.updateMany(active, { status: 'inactive', reason: 'RECHECKING' });
  for (const nftId of nftIds) await syncListing(nftId);
}

/**
 * Periksa paling banyak `limit` order. Antrean didahulukan, tetapi separuh tempat disediakan untuk
 * order yang paling lama tidak diperiksa: antrean bisa diisi terus oleh siapa pun lewat transfer.
 */
async function sweepOrders(limit, maxAgeMs) {
  const oldest = (filter) =>
    Order.find({ contractAddress: config.collection, ...filter, ...UNSETTLED }).sort({ checkedAt: 1 }).limit(limit);
  const queued = await oldest({ queued: true });
  const aged = await oldest({ queued: { $ne: true }, checkedAt: { $lt: new Date(Date.now() - maxAgeMs) } });
  const agedSlots = Math.min(aged.length, Math.max(Math.floor(limit / 2), limit - queued.length));
  await refreshAll([...queued.slice(0, limit - agedSlots), ...aged.slice(0, agedSlots)]);
}

/**
 * Order lain milik offerer untuk token ini yang masih bisa dieksekusi, sekarang atau nanti. Dicari
 * lewat nomor token, bukan NFT: tanda tangan Seaport hanya mengenal nomor token.
 */
async function findConflicts({ kind, nft, offerer, exclude = null }, message) {
  const filter = { kind, ...tokenOf(nft), offerer, orderHash: { $ne: exclude }, ...UNSETTLED };
  await refreshOrders(filter);
  const conflicts = [];
  for (const order of await Order.find(filter)) {
    if (isExecutable(order)) {
      conflicts.push({ orderHash: order.orderHash, message });
    } else if (
      // Pembatalan yang belum cukup konfirmasi bisa hilang lagi, dan order lama hidup kembali.
      SETTLED.includes(order.status) &&
      config.confirmations > 0n &&
      order.endTime > new Date() &&
      LIVE.includes((await readState(order, await confirmedBlock())).status)
    ) {
      conflicts.push({
        orderHash: order.orderHash,
        message: 'Your previous order is closed but not final yet; try again in a few blocks',
      });
    }
  }
  return conflicts;
}

/** Offer sendiri yang kini mati karena WETH atau approval, dan hidup lagi begitu user mengisinya. */
async function findDormantOffers({ offerer, exclude }) {
  const limit = await readWethLimit(offerer);
  const filter = {
    contractAddress: config.collection, kind: 'offer', offerer, orderHash: { $ne: exclude },
    priceWei: { $gt: String(limit) }, ...executable(),
  };
  for (;;) {
    const orders = await Order.find(filter).sort({ _id: 1 }).limit(MAX_CONFLICTS);
    if (!orders.length) return [];
    await refreshAll(orders);
    const dormant = orders.filter(
      (o) => isExecutable(o) && ['INSUFFICIENT_WETH', 'NOT_APPROVED', 'TOKEN_REUSED'].includes(o.reason)
    );
    if (dormant.length) return dormant.map((o) => ({ orderHash: o.orderHash, message: OFFER_MESSAGE }));
    filter._id = { $gt: orders.at(-1)._id };
  }
}

/** Tolak order baru selama order lama milik offerer bisa merugikannya. */
async function assertNoConflict({ kind, nft, offerer, exclude = null }) {
  const refuse = (code, conflicts) => {
    if (!conflicts.length) return;
    const orderHashes = conflicts.slice(0, MAX_CONFLICTS).map((c) => c.orderHash);
    throw Object.assign(new OrderError(code, conflicts[0].message, 409), { orderHash: orderHashes[0], orderHashes });
  };
  const target = { nft, offerer, exclude };
  refuse('ORDER_EXISTS', await findConflicts({ ...target, kind }, 'Cancel your existing order first'));
  refuse(
    'OFFER_MUST_BE_CANCELLED',
    kind === 'listing' ? await findConflicts({ ...target, kind: 'offer' }, OFFER_MESSAGE) : await findDormantOffers(target)
  );
}

/** Mint harus sudah mendapat INDEXER_CONFIRMATIONS, dan token itu memang milik NFT ini. */
async function assertTradeable(nft) {
  const linked = nft.tokenId && nft.contractAddress === config.collection;
  if (!linked || !(await isTokenOfNft(nft._id, nft, await confirmedBlock()))) {
    throw new OrderError('NOT_TRADEABLE', 'NFT is not on the marketplace contract, or its mint is not confirmed yet');
  }
}

async function submitOrder({ kind, nft, offerer, priceWei, startTime, endTime, salt, signature }) {
  await assertTradeable(nft);
  // Server membentuk ulang order dari nilai tepercaya. Kalau klien menandatangani fee, royalti,
  // penerima, token, atau counter yang berbeda, hash-nya berbeda dan tanda tangannya gagal.
  const built = await buildOrder({ kind, offerer, tokenId: nft.tokenId, priceWei, startTime, endTime, salt });
  if (!(await isSignatureValid(built.components, signature))) {
    throw new OrderError('BAD_SIGNATURE', 'Signature does not match the expected order');
  }
  const hash = orderHash(built.components);
  if (await Order.exists({ orderHash: hash })) throw new OrderError('DUPLICATE', 'Order already submitted', 409);

  const state = { kind, orderHash: hash, offerer, tokenId: nft.tokenId, priceWei, counter: built.components.counter };
  const { status, reason } = await readOrderState(state);
  if (status !== 'active') throw new OrderError(reason || status.toUpperCase(), 'Order cannot be fulfilled');

  const target = { kind, nft, offerer, exclude: hash };
  await assertNoConflict(target);

  const order = await Order.create({
    orderHash: hash,
    kind,
    status,
    nft: nft._id,
    contractAddress: nft.contractAddress,
    tokenId: nft.tokenId,
    offerer,
    priceWei,
    feeWei: String(built.feeWei),
    royaltyWei: String(built.royaltyWei),
    startTime: new Date(startTime * 1000),
    endTime: new Date(endTime * 1000),
    components: toJson(built.components),
    signature,
    checkedAt: new Date(),
  });
  // Dua permintaan bersamaan bisa sama-sama lolos pemeriksaan di atas.
  try {
    await assertNoConflict(target);
  } catch (err) {
    await order.deleteOne();
    throw err;
  }
  // Order bisa terisi atau batal di antara pembacaan state dan penyimpanan.
  return refreshOrder(order);
}

const serializeOrder = (o, nftName) => ({
  orderHash: o.orderHash,
  kind: o.kind,
  status: o.status,
  reason: o.reason,
  stillExecutable: isExecutable(o),
  nftId: String(o.nft),
  nftName,
  contractAddress: o.contractAddress,
  tokenId: o.tokenId,
  offerer: o.offerer,
  priceWei: o.priceWei.toString(),
  currency: o.kind === 'listing' ? 'ETH' : 'WETH',
  feeWei: o.feeWei,
  royaltyWei: o.royaltyWei,
  startTime: o.startTime,
  endTime: o.endTime,
  createdAt: o.createdAt,
  components: o.components,
  signature: o.signature,
});

/** Bentuk JSON untuk API. Nama NFT diambil dengan satu query untuk semua baris. */
async function serializeOrders(orders) {
  const nfts = await NFT.find({ _id: { $in: orders.map((o) => o.nft) } }, 'name');
  const names = new Map(nfts.map((nft) => [String(nft._id), nft.name]));
  return orders.map((o) => serializeOrder(o, names.get(String(o.nft)) ?? null));
}

module.exports = {
  SETTLED, UNSETTLED, assertNoConflict, assertTradeable, executable, expireOrders, isUnsettled, queueOrders,
  reconcileListings, refreshOrder, serializeOrders, submitOrder, suspendOrders, sweepOrders, toJson,
};
