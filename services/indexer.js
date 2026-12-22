const { isAddressEqual, zeroAddress } = require('viem');
const { config, publicClient, seaportAbi, collectionAbi } = require('../config/chain');
const Activity = require('../models/Activity');
const IndexerState = require('../models/IndexerState');
const NFT = require('../models/NFT');
const Order = require('../models/Order');
const User = require('../models/User');
const { readOwner } = require('./seaport');
const { LIVE, refreshOrders } = require('./orderStore');

const BATCH_BLOCKS = 1000n;
const MAX_CHECKPOINTS = 200;
const SWEEP_AGE_MS = 30 * 1000;
const SWEEP_LIMIT = 50;

const abiEvent = (abi, name) => abi.find((entry) => entry.type === 'event' && entry.name === name);
const EVENTS = [
  abiEvent(collectionAbi, 'Transfer'),
  abiEvent(collectionAbi, 'Minted'),
  ...['OrderFulfilled', 'OrderCancelled', 'CounterIncremented'].map((name) => abiEvent(seaportAbi, name)),
];

const stateId = () => `${config.chainId}:${config.collection}`;
const token = (tokenId) => ({ contractAddress: config.collection, tokenId: String(tokenId) });

/**
 * Samakan NFT dengan chain. Pemilik dibaca lewat ownerOf, bukan dihitung dari event,
 * sehingga aman diulang dan benar setelah reorg. `minted` hanya ada kalau log Minted baru dibaca.
 */
async function syncToken(tokenId, minted) {
  const owner = await readOwner(tokenId);
  if (!owner) {
    await NFT.updateMany(token(tokenId), NFT.CLEAR_MINT);
    return;
  }
  if (minted) {
    // Setelah reorg, nomor token yang sama bisa menjadi milik mint lain.
    await NFT.updateMany({ ...token(tokenId), metadataURL: { $ne: minted.uri } }, NFT.CLEAR_MINT);
    // Hanya uploader sendiri yang bisa menautkan token ke record-nya. Mint URI curian diabaikan.
    const uploader = await User.findOne({ walletAddress: minted.creator });
    if (uploader && !(await NFT.exists(token(tokenId)))) {
      const linked = await NFT.findOneAndUpdate(
        { metadataURL: minted.uri, uploadedBy: uploader._id, tokenId: null },
        {
          $set: { ...token(tokenId), minted: true, mintTxHash: minted.txHash, royaltyBps: Number(minted.royaltyBps) },
          $unset: { mintingAt: 1 },
        }
      );
      if (linked) await Order.updateMany(token(tokenId), { nft: linked._id });
    }
  }
  await NFT.updateOne(token(tokenId), { owner });
}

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
  // Tanpa titik temu = chain diganti total (mis. node lokal di-restart): ulang dari awal.
  const orphaned = { contractAddress: config.collection, blockNumber: { $gt: ancestor ?? -1 } };
  for (const tokenId of await Activity.distinct('tokenId', orphaned)) {
    await syncToken(tokenId);
    await refreshOrders(token(tokenId));
  }
  if (ancestor === null) {
    // Chain lokal yang di-restart memakai chainId, alamat, dan counter yang sama, sehingga
    // tanda tangan lama kembali sah untuk token baru. Buang; di jaringan publik jangan.
    if (config.chainId === 1337) {
      await Order.deleteMany({ contractAddress: config.collection });
      await NFT.updateMany({ contractAddress: config.collection }, { $unset: { listing: 1 } });
    }
    for (const tokenId of await NFT.distinct('tokenId', { contractAddress: config.collection })) await syncToken(tokenId);
  }
  // Checkpoint dipotong paling akhir: kalau proses mati di tengah, rollback diulang dari awal.
  await Activity.deleteMany(orphaned);
  state.checkpoints = state.checkpoints.filter((c) => ancestor !== null && c.number <= ancestor);
  await state.save();
}

async function processRange(fromBlock, toBlock) {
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
  const minted = new Map(from(config.collection, 'Minted').map((l) => [l.args.tokenId, { ...l.args, txHash: l.transactionHash }]));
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

  const touched = new Set(transfers.map((l) => l.args.tokenId));
  for (const tokenId of touched) await syncToken(tokenId, minted.get(tokenId));

  const sales = settled.filter((l) => l.eventName === 'OrderFulfilled' && orders.has(l.args.orderHash));
  const soldKeys = new Set(sales.map((l) => `${l.transactionHash}:${orders.get(l.args.orderHash).tokenId}`));
  for (const log of transfers) {
    const { from: sender, to, tokenId } = log.args;
    await row(log, {
      type: sender === zeroAddress ? 'mint' : 'transfer',
      tokenId: String(tokenId),
      from: sender,
      to,
      hidden: soldKeys.has(`${log.transactionHash}:${tokenId}`),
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
    const listing = order.kind === 'listing';
    await row(log, {
      ...base,
      type: 'sale',
      from: listing ? order.offerer : log.args.recipient,
      to: listing ? log.args.recipient : order.offerer,
      priceWei: order.priceWei,
      currency: listing ? 'ETH' : 'WETH',
    });
  }

  await refreshOrders({
    $or: [
      { contractAddress: config.collection, tokenId: { $in: [...touched].map(String) } },
      { orderHash: { $in: [...orders.keys()] } },
      { offerer: { $in: from(config.seaport, 'CounterIncremented').map((l) => l.args.offerer) } },
    ],
  });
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

  const head = (await publicClient.getBlockNumber()) - config.confirmations;
  let next = state.checkpoints.length ? BigInt(state.checkpoints.at(-1).number) + 1n : config.startBlock;
  while (next <= head) {
    const to = next + BATCH_BLOCKS - 1n < head ? next + BATCH_BLOCKS - 1n : head;
    state.checkpoints.push(await processRange(next, to));
    state.checkpoints = state.checkpoints.slice(-MAX_CHECKPOINTS);
    await state.save();
    next = to + 1n;
  }

  // Approval, saldo WETH, dan allowance berubah tanpa event yang diindeks, jadi periksa bergilir.
  await refreshOrders(
    {
      contractAddress: config.collection,
      status: { $in: LIVE },
      checkedAt: { $lt: new Date(Date.now() - SWEEP_AGE_MS) },
    },
    SWEEP_LIMIT
  );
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

module.exports = { tick, start, syncToken };
