const { isAddressEqual, zeroAddress } = require('viem');
const { config, publicClient, seaportAbi, collectionAbi } = require('../config/chain');
const Activity = require('../models/Activity');
const IndexerState = require('../models/IndexerState');
const NFT = require('../models/NFT');
const Order = require('../models/Order');
const User = require('../models/User');
const { confirmedBlock, readOwner } = require('./seaport');
const {
  SETTLED, UNSETTLED, expireOrders, queueOrders, reconcileListings, suspendOrders, sweepOrders,
} = require('./orderStore');

const BATCH_BLOCKS = 1000n;
const MAX_CHECKPOINTS = 200;
const SWEEP_AGE_MS = 30 * 1000;
const SWEEP_LIMIT = 50; // order yang dibaca dari chain per putaran
const PENDING_LIMIT = 50; // token yang dibaca ulang per putaran setelah reorg

let lastReconcile = 0;

const abiEvent = (abi, name) => abi.find((entry) => entry.type === 'event' && entry.name === name);
const EVENTS = [
  abiEvent(collectionAbi, 'Transfer'),
  abiEvent(collectionAbi, 'Minted'),
  ...['OrderFulfilled', 'OrderCancelled', 'CounterIncremented'].map((name) => abiEvent(seaportAbi, name)),
];

const stateId = () => `${config.chainId}:${config.collection}`;
const token = (tokenId) => ({
  contractAddress: config.collection,
  tokenId: typeof tokenId === 'object' ? tokenId : String(tokenId),
});

/**
 * Samakan pemilik dengan chain. Pemilik dibaca lewat ownerOf, bukan dihitung dari event, sehingga aman
 * diulang dan benar setelah reorg. Dibaca pada blok yang sudah dikonfirmasi, bukan head: transfer yang
 * belum final bisa hilang tanpa pernah terlihat di log yang diindeks.
 */
async function syncOwner(tokenId, blockNumber) {
  const owner = await readOwner(tokenId, blockNumber);
  if (owner) await NFT.updateOne(token(tokenId), { owner });
  else await NFT.updateMany(token(tokenId), NFT.CLEAR_MINT);
}

/**
 * Tautkan token yang baru di-mint. Setelah reorg nomor token bisa tertukar, bahkan dengan URI yang sama,
 * jadi semua tautan yang salah dilepas dulu: NFT yang masih memegang nomor lama tidak bisa ditautkan.
 */
async function linkMints(minted) {
  for (const { tokenId, transactionHash } of minted) {
    await NFT.updateMany({ ...token(tokenId), mintTxHash: { $ne: transactionHash } }, NFT.CLEAR_MINT);
  }
  for (const { tokenId, transactionHash, creator, uri, royaltyBps } of minted) {
    // Hanya uploader sendiri yang bisa menautkan token ke record-nya. Mint URI curian diabaikan.
    const uploader = await User.findOne({ walletAddress: creator });
    if (!uploader || (await NFT.exists(token(tokenId)))) continue;
    // Order lama tidak ikut dipindahkan: penawarnya memilih NFT lain (lihat TOKEN_REUSED).
    await NFT.findOneAndUpdate(
      { metadataURL: uri, uploadedBy: uploader._id, tokenId: null },
      {
        $set: { ...token(tokenId), minted: true, mintTxHash: transactionHash, royaltyBps: Number(royaltyBps) },
        $unset: { mintingAt: 1 },
      }
    );
  }
}

/** Kembali ke blok terakhir yang masih sama. Tanpa RPC per token atau order: semuanya diantrekan. */
async function rollback(state) {
  let ancestor = null;
  for (const checkpoint of [...state.checkpoints].reverse()) {
    const block = await publicClient.getBlock({ blockNumber: BigInt(checkpoint.number) }).catch((err) => {
      if (err.name === 'BlockNotFoundError') return null;
      throw err;
    });
    if (block?.hash === checkpoint.hash) {
      ancestor = checkpoint.number;
      break;
    }
  }
  const orphaned = { contractAddress: config.collection, blockNumber: { $gt: ancestor ?? -1 } };
  let tokenIds = await Activity.distinct('tokenId', orphaned);
  // Tanpa titik temu = chain diganti total (mis. node lokal di-restart): ulang dari awal.
  if (ancestor === null) tokenIds = await NFT.distinct('tokenId', { contractAddress: config.collection });
  // Mint yang hilang dilepas sekarang dan ditautkan lagi saat lognya dibaca. Metadata dikunci sementara
  // karena mint yang sama biasanya muncul lagi. Di jaringan publik tanpa titik temu, node yang tertinggal
  // lebih mungkin daripada reorg, jadi token diperiksa satu per satu.
  const localReset = ancestor === null && config.chainId === 1337;
  if (ancestor !== null || localReset) {
    const lost = localReset ? tokenIds : await Activity.distinct('tokenId', { ...orphaned, type: 'mint' });
    const { mintingAt, ...unset } = NFT.CLEAR_MINT.$unset;
    await NFT.updateMany(token({ $in: lost }), { $set: { minted: false, mintingAt: new Date() }, $unset: unset });
  }
  if (localReset) {
    // Chain lokal yang di-restart memakai chainId, alamat, dan counter yang sama, sehingga
    // tanda tangan lama kembali sah untuk token baru. Buang; di jaringan publik jangan.
    await Order.deleteMany({ contractAddress: config.collection });
  }
  await suspendOrders({ ...token({ $in: tokenIds }), ...UNSETTLED });
  // Penjualan, pembatalan, dan kenaikan counter juga bisa hilang, termasuk yang sudah dianggap final bila
  // reorg-nya sangat dalam: hitung ulang finalitasnya dari awal.
  await Order.updateMany(
    {
      contractAddress: config.collection,
      status: { $in: SETTLED },
      $or: [{ final: { $ne: true } }, { settledBlock: { $gt: ancestor ?? -1 } }],
    },
    { settledBlock: null, final: false, queued: true }
  );
  // Checkpoint dipotong paling akhir: kalau proses mati di tengah, rollback diulang dari awal.
  await Activity.deleteMany(orphaned);
  state.checkpoints = state.checkpoints.filter((c) => ancestor !== null && c.number <= ancestor);
  state.pendingTokens = localReset ? [] : [...new Set([...state.pendingTokens, ...tokenIds])];
  await state.save();
}

/**
 * Pihak penjualan diambil dari perpindahan tokennya. `recipient` di event Seaport adalah penerima
 * yang dipilih pengeksekusi, dan kosong pada matchOrders. Tiap transfer hanya dipakai satu sale.
 */
function pairSales(sales, transfers, orders) {
  const pairs = new Map();
  const used = new Set();
  for (const sale of sales) {
    const { kind, offerer, tokenId } = orders.get(sale.args.orderHash);
    const transfer = transfers.find(
      (t) =>
        !used.has(t) &&
        t.transactionHash === sale.transactionHash &&
        String(t.args.tokenId) === tokenId &&
        (kind === 'listing' ? t.args.from : t.args.to) === offerer
    );
    if (!transfer) continue;
    used.add(transfer);
    pairs.set(sale, transfer);
  }
  return pairs;
}

/** `head` = blok terkonfirmasi terbaru; sama dengan toBlock kecuali saat mengejar ketinggalan. */
async function processRange(fromBlock, toBlock, head) {
  const before = await publicClient.getBlock({ blockNumber: toBlock });
  const logs = await publicClient.getLogs({
    address: [config.collection, config.seaport],
    events: EVENTS,
    fromBlock,
    toBlock,
  });
  const after = await publicClient.getBlock({ blockNumber: toBlock });
  if (before.hash !== after.hash) throw new Error('Chain reorganized while reading logs');

  const from = (address, eventName) => logs.filter((l) => l.eventName === eventName && isAddressEqual(l.address, address));
  const transfers = from(config.collection, 'Transfer');
  const settled = [...from(config.seaport, 'OrderFulfilled'), ...from(config.seaport, 'OrderCancelled')];
  const orders = new Map(
    (await Order.find({ orderHash: { $in: settled.map((l) => l.args.orderHash) } })).map((o) => [o.orderHash, o])
  );

  const times = new Map([[toBlock, before.timestamp]]);
  const row = async (log, fields) => {
    if (!times.has(log.blockNumber)) {
      times.set(log.blockNumber, (await publicClient.getBlock({ blockNumber: log.blockNumber })).timestamp);
    }
    const nft = await NFT.findOne(token(fields.tokenId));
    const key = { txHash: log.transactionHash, logIndex: log.logIndex };
    await Activity.updateOne(
      key,
      {
        ...fields,
        nft: nft?._id ?? null,
        contractAddress: config.collection,
        blockNumber: Number(log.blockNumber),
        timestamp: new Date(Number(times.get(log.blockNumber)) * 1000),
      },
      { upsert: true }
    );
  };

  await linkMints(from(config.collection, 'Minted').map((l) => ({ ...l.args, transactionHash: l.transactionHash })));
  const touched = new Set(transfers.map((l) => l.args.tokenId));
  for (const tokenId of touched) await syncOwner(tokenId, head);

  const sales = settled.filter((l) => l.eventName === 'OrderFulfilled' && orders.has(l.args.orderHash));
  const pairs = pairSales(sales, transfers, orders);
  const sold = new Set(pairs.values());
  for (const log of transfers) {
    const { from: sender, to, tokenId } = log.args;
    await row(log, {
      type: sender === zeroAddress ? 'mint' : 'transfer',
      tokenId: String(tokenId),
      from: sender,
      to,
      hidden: sold.has(log),
    });
  }
  for (const log of settled) {
    const order = orders.get(log.args.orderHash);
    if (!order) continue; // order Seaport dari marketplace lain
    const base = { tokenId: order.tokenId, orderHash: order.orderHash };
    if (log.eventName === 'OrderCancelled') {
      await row(log, { ...base, type: 'cancel', from: order.offerer });
      continue;
    }
    const isListing = order.kind === 'listing';
    const transfer = pairs.get(log)?.args;
    await row(log, {
      ...base,
      type: 'sale',
      from: transfer?.from ?? (isListing ? order.offerer : null),
      to: transfer?.to ?? (isListing ? null : order.offerer),
      priceWei: order.priceWei,
      currency: isListing ? 'ETH' : 'WETH',
    });
  }

  // Hanya diantrekan: jumlah order tidak terbatas, jadi pemeriksaannya dicicil di akhir putaran.
  const touchedTokens = token({ $in: [...touched].map(String) });
  await suspendOrders({ orderHash: { $in: [...orders.keys()] }, ...UNSETTLED });
  await suspendOrders({ ...touchedTokens, kind: 'listing', ...UNSETTLED });
  const bumped = from(config.seaport, 'CounterIncremented').map((l) => l.args.offerer);
  await queueOrders({ $and: [{ $or: [{ ...touchedTokens, kind: 'offer' }, { offerer: { $in: bumped } }] }, UNSETTLED] });
  return { number: Number(toBlock), hash: before.hash };
}

/** Satu putaran. Semua langkah idempoten; checkpoint disimpan terakhir. */
async function tick() {
  const chainId = await publicClient.getChainId();
  if (chainId !== config.chainId) throw new Error(`RPC is on chain ${chainId}, expected ${config.chainId}`);
  if (!(await publicClient.getCode({ address: config.collection }))) {
    throw new Error(`No contract deployed at ${config.collection} — run the deploy script.`);
  }

  let state = await IndexerState.findById(stateId());
  if (!state) {
    // Koleksi baru: lepaskan data token dari kontrak lama yang tidak lagi didukung.
    await NFT.updateMany({ contractAddress: { $nin: [null, config.collection] } }, NFT.CLEAR_MINT);
    state = new IndexerState({ _id: stateId(), checkpoints: [] });
  }
  const last = state.checkpoints.at(-1);
  if (last) {
    const block = await publicClient.getBlock({ blockNumber: BigInt(last.number) }).catch((err) => {
      if (err.name === 'BlockNotFoundError') return null;
      throw err;
    });
    if (block?.hash !== last.hash) await rollback(state);
  }

  // Head dibaca ulang tiap potongan: state di blok yang terlalu lama tidak lagi disimpan node publik.
  const confirmedHead = async () => (await publicClient.getBlockNumber()) - config.confirmations;
  let head = await confirmedHead();
  let next = state.checkpoints.length ? BigInt(state.checkpoints.at(-1).number) + 1n : config.startBlock;
  while (next <= head) {
    const to = next + BATCH_BLOCKS - 1n < head ? next + BATCH_BLOCKS - 1n : head;
    state.checkpoints.push(await processRange(next, to, head));
    state.checkpoints = state.checkpoints.slice(-MAX_CHECKPOINTS);
    await state.save();
    next = to + 1n;
    if (next <= head) head = await confirmedHead();
  }

  // Jumlahnya bisa ribuan setelah reorg, jadi dicicil. Yang gagal dibaca tetap tinggal di daftar.
  const pending = state.pendingTokens.slice(0, PENDING_LIMIT);
  if (pending.length) {
    for (const tokenId of pending) await syncOwner(tokenId, head);
    state.pendingTokens = state.pendingTokens.slice(PENDING_LIMIT);
    await state.save();
  }

  await expireOrders();
  // Selain antrean: approval, saldo WETH, allowance, dan tanda tangan wallet kontrak berubah tanpa event
  // yang diindeks, dan status akhir masih bisa dibatalkan reorg, jadi semua order diperiksa bergilir.
  await sweepOrders(SWEEP_LIMIT, SWEEP_AGE_MS);
  if (Date.now() - lastReconcile >= SWEEP_AGE_MS) {
    await reconcileListings();
    lastReconcile = Date.now();
  }
}

function start(intervalMs = 2000) {
  let stopped = false;
  let timer;
  const loop = async () => {
    try {
      await tick();
    } catch (err) {
      console.error('Indexer:', err.shortMessage || err.message);
    }
    if (!stopped) timer = setTimeout(loop, intervalMs);
  };
  loop();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}

module.exports = { tick, start };
