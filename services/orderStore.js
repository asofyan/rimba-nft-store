const NFT = require('../models/NFT');
const Order = require('../models/Order');
const {
  OrderError, buildOrder, isSignatureValid, orderHash, readOrderState,
} = require('./seaport');

const LIVE = ['active', 'inactive'];
const toJson = (value) => JSON.parse(JSON.stringify(value, (k, v) => (typeof v === 'bigint' ? v.toString() : v)));

async function syncListing(nftId) {
  const best = await Order.findOne({ nft: nftId, kind: 'listing', status: 'active' }).sort({ priceWei: 1 });
  const listing = best && { orderHash: best.orderHash, priceWei: best.priceWei, endTime: best.endTime };
  await NFT.updateOne({ _id: nftId }, listing ? { $set: { listing } } : { $unset: { listing: 1 } });
}

/** Samakan satu order dengan chain. Aman diulang kapan saja, termasuk setelah reorg. */
async function refreshOrder(order) {
  let { status, reason } = await readOrderState({
    kind: order.kind,
    orderHash: order.orderHash,
    offerer: order.offerer,
    tokenId: order.tokenId,
    priceWei: order.priceWei.toString(),
    counter: order.components.counter,
  });
  if (LIVE.includes(status) && order.endTime <= new Date()) {
    status = 'expired';
    reason = null;
  }
  order.set({ status, reason, checkedAt: new Date() });
  await order.save();
  if (order.kind === 'listing') await syncListing(order.nft);
  return order;
}

async function refreshOrders(filter, limit = 0) {
  const orders = await Order.find(filter).sort({ checkedAt: 1 }).limit(limit);
  for (const order of orders) await refreshOrder(order);
}

/** Order lain milik offerer untuk token ini yang masih bisa dieksekusi (sekarang atau nanti). */
async function findLiveOrder({ kind, nft, offerer, exclude }) {
  const filter = { kind, nft: nft._id, offerer, status: { $in: LIVE }, orderHash: { $ne: exclude } };
  await refreshOrders(filter);
  return Order.findOne(filter);
}

async function submitOrder({ kind, nft, offerer, priceWei, startTime, endTime, salt, signature }) {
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

  const conflict = await findLiveOrder({ kind, nft, offerer, exclude: hash });
  if (conflict) throw new OrderError('ORDER_EXISTS', 'Cancel your existing order first', 409);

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
  if (await findLiveOrder({ kind, nft, offerer, exclude: hash })) {
    await order.deleteOne();
    throw new OrderError('ORDER_EXISTS', 'Cancel your existing order first', 409);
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

module.exports = { LIVE, toJson, refreshOrder, refreshOrders, findLiveOrder, serializeOrders, submitOrder };
