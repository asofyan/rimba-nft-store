const { config, publicClient } = require('../config/chain');
const NFT = require('../models/NFT');
const Order = require('../models/Order');
const {
  OrderError, buildOrder, confirmedBlock, isSignatureValid, orderHash, readOrderState, readTokenURI,
} = require('./seaport');

const LIVE = ['active', 'inactive'];
const SETTLED = ['filled', 'cancelled'];
// Selama ini reorg masih mungkin, jadi filled/cancelled tetap diperiksa ulang.
const FINALITY_BLOCKS = Math.max(64, Number(config.confirmations));
/** Order yang statusnya masih bisa berubah. */
const UNSETTLED = { $or: [{ status: { $in: LIVE } }, { status: { $in: SETTLED }, final: { $ne: true } }] };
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
  const due = { status: { $in: LIVE }, endTime: { $lte: new Date() } };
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
  const update = { status, reason, settledBlock, final, checkedAt: new Date() };
  order.set(update);
  await Order.updateOne({ _id: order._id }, update); // bukan save(): order bisa sudah dihapus
  if (order.kind === 'listing') await syncListing(order.nft);
  return order;
}

async function refreshOrders(filter, limit = 0) {
  const orders = await Order.find(filter).sort({ checkedAt: 1 }).limit(limit);
  for (const order of orders) await refreshOrder(order);
}

/**
 * Order lain milik offerer untuk token ini yang masih bisa dieksekusi, sekarang atau nanti. Dicari
 * lewat nomor token, bukan NFT: tanda tangan Seaport hanya mengenal nomor token.
 * Return { orderHash, message } atau null.
 */
async function findConflict({ kind, nft, offerer, exclude = null }) {
  const filter = { kind, ...tokenOf(nft), offerer, orderHash: { $ne: exclude }, ...UNSETTLED };
  await refreshOrders(filter);
  for (const order of await Order.find(filter)) {
    const { orderHash: hash } = order;
    if (LIVE.includes(order.status) || order.reason === 'TOKEN_REUSED') {
      return { orderHash: hash, message: 'Cancel your existing order first' };
    }
    // Pembatalan yang belum cukup konfirmasi bisa hilang lagi, dan order lama hidup kembali.
    if (config.confirmations > 0n && LIVE.includes((await readState(order, await confirmedBlock())).status)) {
      return { orderHash: hash, message: 'Your previous order is closed but not final yet; try again in a few blocks' };
    }
  }
  return null;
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

  const assertNoConflict = async () => {
    const conflict = await findConflict({ kind, nft, offerer, exclude: hash });
    if (conflict) {
      throw Object.assign(new OrderError('ORDER_EXISTS', conflict.message, 409), { orderHash: conflict.orderHash });
    }
  };
  await assertNoConflict();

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
    await assertNoConflict();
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
  UNSETTLED, assertTradeable, expireOrders, findConflict, isUnsettled, reconcileListings, refreshOrder, refreshOrders,
  serializeOrders, submitOrder, toJson,
};
