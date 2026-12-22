const mongoose = require('mongoose');
const { parseEther } = require('viem');
const { startChain } = require('./helpers/chain');
const { createMarket } = require('./helpers/market');
const { connectDatabase, disconnectDatabase } = require('./helpers/db');

jest.setTimeout(90000);

let chain, market, config, indexer, orderStore, seaport, uploader;
let User, NFT, Order, Activity, IndexerState;

beforeAll(async () => {
  chain = await startChain();
  ({ config } = require('../config/chain'));
  indexer = require('../services/indexer');
  orderStore = require('../services/orderStore');
  seaport = require('../services/seaport');
  ({ User, NFT, Order, Activity, IndexerState } = mongoose.models);
  await connectDatabase();
  market = createMarket(chain.keys);
  const { seller } = market.address;
  uploader = await User.create({ username: 'seller', ethAddress: seller, walletAddress: seller });
});
afterAll(async () => {
  await disconnectDatabase();
  chain?.stop();
});

const ETH = parseEther('1');
const createNft = (uri) => NFT.create({ name: uri, metadataURL: uri, uploadedBy: uploader._id });
const mine = (blocks) => chain.rpc('hardhat_mine', [`0x${blocks.toString(16)}`]);
const snapshot = () => chain.rpc('evm_snapshot');
const revertTo = async (id) => expect(await chain.rpc('evm_revert', [id])).toBe(true);

async function mintLinked(uri) {
  const nft = await createNft(uri);
  await market.mint('seller', uri);
  await indexer.tick();
  return NFT.findById(nft._id);
}

/** Simpan listing langsung, tanpa lewat HTTP. Route-nya dites di orders.chain.test.js. */
async function createListing(who, nft, priceWei = ETH) {
  const startTime = Math.floor(Date.now() / 1000) - 60;
  const endTime = startTime + 7200;
  const salt = seaport.newSalt();
  const terms = { kind: 'listing', offerer: market.address[who], priceWei: String(priceWei), startTime, endTime, salt };
  const { components } = await seaport.buildOrder({ ...terms, tokenId: nft.tokenId });
  const signature = await market.wallets[who].signTypedData(seaport.typedData(components));
  return orderStore.submitOrder({ ...terms, nft, signature });
}

it('mint tertaut hanya ke record uploader; URI curian diabaikan', async () => {
  const nft = await createNft('u://a');
  await market.mint('buyer', 'u://a');
  await indexer.tick();
  expect((await NFT.findById(nft._id)).toPublic()).toMatchObject({ minted: false, tokenId: null });

  await market.mint('seller', 'u://a');
  await indexer.tick();
  expect((await NFT.findById(nft._id)).toPublic()).toMatchObject({
    minted: true, tokenId: '2', owner: market.address.seller, contractAddress: config.collection, royaltyBps: 500,
  });

  // Mint kedua dengan URI yang sama tidak menggeser token yang sudah tertaut.
  await market.mint('seller', 'u://a');
  await indexer.tick();
  expect((await NFT.findById(nft._id)).tokenId).toBe('2');
  expect(await Activity.countDocuments({ type: 'mint' })).toBe(3);
});

it('memproses ulang blok yang sama tidak menggandakan aktivitas', async () => {
  const count = await Activity.countDocuments();
  await indexer.tick();
  expect(await Activity.countDocuments()).toBe(count);

  // Mati sebelum checkpoint terakhir tersimpan.
  const state = await IndexerState.findOne();
  state.checkpoints = state.checkpoints.slice(0, 1);
  await state.save();
  await indexer.tick();
  expect(await Activity.countDocuments()).toBe(count);
});

it('blok yang lewat saat server mati ikut terbaca', async () => {
  await market.transfer('seller', 'bidder', 2);
  await mine(5);
  await indexer.tick();
  expect((await NFT.findOne({ tokenId: '2' })).owner).toBe(market.address.bidder);
});

it('order dari JSON menghasilkan hash dan tanda tangan yang sama', async () => {
  const startTime = Math.floor(Date.now() / 1000);
  const { components } = await seaport.buildOrder({
    kind: 'listing', offerer: market.address.bidder, tokenId: '2', priceWei: ETH, startTime, endTime: startTime + 60, salt: '7',
  });
  const stored = orderStore.toJson(components);
  expect(seaport.orderHash(stored)).toBe(seaport.orderHash(components));
  const sign = (value) => market.wallets.bidder.signTypedData(seaport.typedData(value));
  expect(await sign(stored)).toBe(await sign(components));
});

it('reorg membatalkan sale dan mengembalikan pemilik serta status order', async () => {
  const nft = await NFT.findOne({ tokenId: '2' });
  await market.approve('bidder', 2);
  const order = await createListing('bidder', nft);
  await indexer.tick();

  const id = await snapshot();
  await market.fulfill('buyer', order);
  await indexer.tick();
  const sale = await Activity.findOne({ type: 'sale' });
  expect(sale).toMatchObject({
    from: market.address.bidder, to: market.address.buyer, currency: 'ETH', tokenId: '2', orderHash: order.orderHash,
  });
  expect(sale.priceWei.toString()).toBe(String(ETH));
  expect(await Activity.countDocuments({ txHash: sale.txHash, type: 'transfer', hidden: true })).toBe(1);
  expect((await Order.findById(order._id)).status).toBe('filled');
  expect((await NFT.findById(nft._id)).toPublic()).toMatchObject({ owner: market.address.buyer, listing: null });

  // Cabang pengganti lebih panjang dan tidak berisi penjualan.
  await revertTo(id);
  await mine(4);
  await indexer.tick();
  expect(await Activity.countDocuments({ type: 'sale' })).toBe(0);
  expect((await Order.findById(order._id)).status).toBe('active');
  expect((await NFT.findById(nft._id)).toPublic()).toMatchObject({
    owner: market.address.bidder, listing: { orderHash: order.orderHash, priceWei: String(ETH) },
  });
});

it('nomor token yang sama setelah reorg pindah ke NFT yang benar', async () => {
  const x = await createNft('u://x');
  const y = await createNft('u://y');
  const id = await snapshot();
  await market.mint('seller', 'u://x');
  await indexer.tick();
  expect((await NFT.findById(x._id)).tokenId).toBe('4');

  await revertTo(id);
  await market.mint('seller', 'u://y');
  await indexer.tick();
  expect((await NFT.findById(x._id)).toPublic()).toMatchObject({
    minted: false, tokenId: null, owner: null, royaltyBps: null, mintTxHash: null,
  });
  expect((await NFT.findById(y._id)).tokenId).toBe('4');
});

describe('RPC gagal di tengah putaran', () => {
  const realFetch = global.fetch;
  afterEach(() => {
    global.fetch = realFetch;
  });

  // Hanya pembacaan state kontrak yang gagal; log dan blok tetap terbaca.
  const failCalls = (respond) => {
    global.fetch = async (url, init) => {
      const { id, method } = JSON.parse(init.body);
      return method === 'eth_call' ? respond(id) : realFetch(url, init);
    };
  };
  const rpcError = (error) => (id) =>
    new Response(JSON.stringify({ jsonrpc: '2.0', id, error }), { headers: { 'Content-Type': 'application/json' } });

  it.each([
    ['HTTP 503', () => new Response('unavailable', { status: 503 })],
    ['koneksi putus', () => { throw new TypeError('fetch failed'); }],
    ['error internal node', rpcError({ code: -32603, message: 'Internal error' })],
    ['state belum tersedia', rpcError({ code: -32000, message: 'header not found' })],
  ])('%s: data dan checkpoint tidak berubah, lalu pulih', async (_, respond) => {
    const from = (await NFT.findOne({ tokenId: '2' })).owner === market.address.bidder ? 'bidder' : 'seller';
    const to = from === 'bidder' ? 'seller' : 'bidder';
    await market.transfer(from, to, 2);
    const nfts = await NFT.find().lean();
    const checkpoint = (await IndexerState.findOne()).checkpoints.at(-1).number;

    failCalls(respond);
    await expect(seaport.readOwner('2')).rejects.toThrow();
    await expect(indexer.tick()).rejects.toThrow();
    expect(await NFT.find().lean()).toEqual(nfts);
    expect((await IndexerState.findOne()).checkpoints.at(-1).number).toBe(checkpoint);

    global.fetch = realFetch;
    await indexer.tick();
    expect((await NFT.findOne({ tokenId: '2' })).owner).toBe(market.address[to]);
  });
});

it('chain lebih pendek dari checkpoint', async () => {
  const state = await IndexerState.findOne();
  const { number } = state.checkpoints.at(-1);
  state.checkpoints.push({ number: number + 500, hash: '0xdead' });
  await state.save();
  await indexer.tick();
  expect((await IndexerState.findOne()).checkpoints.at(-1).number).toBe(number);
});

it('seluruh chain diganti: ulang dari awal dan buang order lokal', async () => {
  const nft = await mintLinked('u://z');
  await market.approve('seller', nft.tokenId);
  await createListing('seller', nft);
  const rows = () => Activity.find().sort({ blockNumber: 1, logIndex: 1 }).distinct('txHash');
  const before = await rows();

  const state = await IndexerState.findOne();
  state.checkpoints = state.checkpoints.map(({ number }) => ({ number, hash: '0xbeef' }));
  await state.save();
  await indexer.tick();

  expect(await rows()).toEqual(before);
  expect((await NFT.findOne({ name: 'u://a' })).tokenId).toBe('2');
  expect(await Order.countDocuments()).toBe(0);
  expect((await NFT.findById(nft._id)).toPublic()).toMatchObject({ tokenId: nft.tokenId, listing: null });
});
