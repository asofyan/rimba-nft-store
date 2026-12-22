// Regresi dari audit keamanan: reorg, order yang dipakai ulang, dan batas kerja indexer.
const mongoose = require('mongoose');
const request = require('supertest');
const { encodeFunctionData, getAddress, parseEther, zeroAddress, zeroHash } = require('viem');
const { startChain } = require('./helpers/chain');
const { createMarket } = require('./helpers/market');
const { connectDatabase, disconnectDatabase } = require('./helpers/db');
const { signIn } = require('./helpers/login');

jest.setTimeout(120000);

const ETH = (n) => String(parseEther(String(n)));
const HOUR = 3600;

let chain, market, app, config, indexer, orderStore, seaport;
let User, NFT, Order, Activity, IndexerState;
const tokens = {};

const realFetch = global.fetch;
let rpcCalls = 0;
global.fetch = (...args) => {
  rpcCalls++;
  return realFetch(...args);
};

beforeAll(async () => {
  chain = await startChain();
  app = require('../app');
  ({ config } = require('../config/chain'));
  indexer = require('../services/indexer');
  orderStore = require('../services/orderStore');
  seaport = require('../services/seaport');
  ({ User, NFT, Order, Activity, IndexerState } = mongoose.models);
  await connectDatabase();
  market = createMarket(chain.keys);
  for (const [name, wallet] of Object.entries(market.wallets)) tokens[name] = await signIn(app, wallet.account);
});
afterEach(() => {
  config.confirmations = 0n;
});
afterAll(async () => {
  global.fetch = realFetch;
  await disconnectDatabase();
  chain?.stop();
});

const mine = (blocks) => chain.rpc('hardhat_mine', [`0x${blocks.toString(16)}`]);
const snapshot = () => chain.rpc('evm_snapshot');
/** Ganti blok sejak snapshot dengan cabang lain yang lebih panjang. */
async function reorg(id, replay = async () => {}) {
  expect(await chain.rpc('evm_revert', [id])).toBe(true);
  await replay();
  await mine(6);
}

let count = 0;
async function createNft(name = `u://${++count}`) {
  const uploader = await User.findOne({ walletAddress: market.address.seller });
  return NFT.create({ name, metadataURL: name, uploadedBy: uploader._id });
}
async function mintNft() {
  const nft = await createNft();
  await market.mint('seller', nft.metadataURL);
  await indexer.tick();
  return NFT.findById(nft._id);
}

const post = (who, url, body) =>
  request(app).post(url).set('Authorization', `Bearer ${tokens[who]}`).send(body);
const prepare = (who, nft, kind, priceWei) =>
  post(who, '/api/orders/prepare', { kind, nftId: String(nft._id), priceWei, durationSeconds: 24 * HOUR });
async function place(who, nft, kind, priceWei) {
  const res = await prepare(who, nft, kind, priceWei);
  if (res.status !== 200) return res;
  const signature = await market.wallets[who].signTypedData(res.body.typedData);
  return post(who, '/api/orders', { ...res.body.order, signature });
}
async function placed(...args) {
  const res = await place(...args);
  expect(res.body).toMatchObject({ order: { status: 'active' } });
  return res.body.order;
}
/** Status lewat API publik, dengan jeda penyegaran 2 detik dilewati. */
async function readOrder({ orderHash }) {
  await Order.updateOne({ orderHash }, { checkedAt: new Date(0) });
  return (await request(app).get(`/api/orders/${orderHash}`)).body.order;
}

describe('status akhir dibatalkan reorg', () => {
  it.each([0n, 5n])('pembatalan yang hilang (confirmations=%s): order hidup lagi dan listing baru ditolak', async (confirmations) => {
    const nft = await mintNft();
    await market.approve('seller', nft.tokenId);
    const old = await placed('seller', nft, 'listing', ETH(1));
    config.confirmations = confirmations;
    await mine(6);
    await indexer.tick();

    const id = await snapshot();
    await market.seaport('seller', 'cancel', [[old.components]]);
    expect((await readOrder(old)).status).toBe('cancelled'); // dibaca dan disimpan sebelum final
    await reorg(id);
    await indexer.tick();

    const res = await place('seller', nft, 'listing', ETH(5));
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: 'ORDER_EXISTS', orderHash: old.orderHash });
    expect((await readOrder(old)).status).toBe('active');
  });

  it('kenaikan counter yang sudah diindeks lalu hilang: order aktif lagi tanpa permintaan user', async () => {
    const nft = await mintNft();
    await market.approve('seller', nft.tokenId);
    const old = await placed('seller', nft, 'listing', ETH(1));
    await indexer.tick();
    const id = await snapshot();
    await market.seaport('seller', 'incrementCounter');
    await indexer.tick();
    expect(await Order.findOne({ orderHash: old.orderHash })).toMatchObject({
      status: 'cancelled', reason: 'COUNTER_CHANGED',
    });
    expect((await NFT.findById(nft._id)).toPublic().listing).toBeNull();

    await reorg(id);
    await indexer.tick();
    expect((await Order.findOne({ orderHash: old.orderHash })).status).toBe('active');
    expect((await NFT.findById(nft._id)).toPublic().listing).toMatchObject({ orderHash: old.orderHash });
  });

  it('listing baru menunggu pembatalan lama mencapai INDEXER_CONFIRMATIONS', async () => {
    const nft = await mintNft();
    await market.approve('seller', nft.tokenId);
    const old = await placed('seller', nft, 'listing', ETH(1));
    config.confirmations = 5n;
    await mine(5);
    await market.seaport('seller', 'cancel', [[old.components]]);
    const early = await place('seller', nft, 'listing', ETH(5));
    expect(early.status).toBe(409);
    expect(early.body).toMatchObject({ code: 'ORDER_EXISTS', orderHash: old.orderHash });
    expect(early.body.error).toMatch(/not final/);
    await mine(5);
    expect((await place('seller', nft, 'listing', ETH(5))).status).toBe(201);
  });

  it('status akhir berhenti diperiksa setelah final', async () => {
    const nft = await mintNft();
    await market.approve('seller', nft.tokenId);
    const order = await placed('seller', nft, 'listing', ETH(1));
    await market.fulfill('buyer', order);
    await indexer.tick();
    expect(await Order.findOne({ orderHash: order.orderHash })).toMatchObject({ status: 'filled', final: false });
    await mine(70);
    await readOrder(order);
    expect(await Order.findOne({ orderHash: order.orderHash })).toMatchObject({ status: 'filled', final: true });
    rpcCalls = 0;
    expect((await readOrder(order)).status).toBe('filled');
    expect(rpcCalls).toBe(0);
  });
});

it('pemilik dibaca pada blok yang sudah dikonfirmasi, bukan pada head', async () => {
  const nft = await mintNft();
  await market.transfer('seller', 'buyer', nft.tokenId);
  await mine(3);
  const id = await snapshot();
  await market.transfer('buyer', 'bidder', nft.tokenId);
  config.confirmations = 3n;
  await indexer.tick();
  expect((await NFT.findById(nft._id)).owner).toBe(market.address.buyer);

  await reorg(id);
  await indexer.tick();
  expect((await NFT.findById(nft._id)).owner).toBe(market.address.buyer);
});

describe('pihak sale diambil dari log Transfer', () => {
  const advanced = ({ components, signature }) => ({
    parameters: seaport.toParameters(components), numerator: 1n, denominator: 1n, signature, extraData: '0x',
  });
  const saleOf = ({ orderHash }) => Activity.findOne({ type: 'sale', orderHash });

  it('matchAdvancedOrders: pembeli adalah penerima token, bukan recipient Seaport', async () => {
    const nft = await mintNft();
    await market.approve('seller', nft.tokenId);
    const listing = await placed('seller', nft, 'listing', ETH(1));
    const { components } = listing;
    const mirror = {
      parameters: {
        offerer: market.address.buyer, zone: zeroAddress, orderType: 0, startTime: 0n, endTime: 2n ** 40n,
        zoneHash: zeroHash, salt: 1n, conduitKey: zeroHash, totalOriginalConsiderationItems: 1n,
        offer: [{
          itemType: 0, token: zeroAddress, identifierOrCriteria: 0n,
          startAmount: BigInt(listing.priceWei), endAmount: BigInt(listing.priceWei),
        }],
        consideration: [{ ...components.offer[0], recipient: market.address.buyer }],
      },
      numerator: 1n, denominator: 1n, signature: '0x', extraData: '0x',
    };
    const item = (orderIndex, itemIndex) => [{ orderIndex: BigInt(orderIndex), itemIndex: BigInt(itemIndex) }];
    const fulfillments = [
      { offerComponents: item(0, 0), considerationComponents: item(1, 0) },
      ...components.consideration.map((_, i) => ({
        offerComponents: item(1, 0), considerationComponents: item(0, i),
      })),
    ];
    await market.seaport(
      'buyer', 'matchAdvancedOrders',
      [[advanced(listing), mirror], [], fulfillments, market.address.deployer], BigInt(listing.priceWei)
    );
    await indexer.tick();
    expect(await saleOf(listing)).toMatchObject({ from: market.address.seller, to: market.address.buyer });
  });

  it('offer diterima dengan recipient pihak ketiga: penjual tetap pemilik token sebelumnya', async () => {
    const nft = await mintNft();
    await market.transfer('seller', 'buyer', nft.tokenId);
    await indexer.tick();
    await market.fundWeth('bidder', ETH(2));
    const offer = await placed('bidder', nft, 'offer', ETH(2));
    await market.approve('buyer', nft.tokenId);
    // fulfillAdvancedOrder menarik fee dan royalti dari WETH penjual.
    await market.fundWeth('buyer', ETH(1));
    await market.seaport('buyer', 'fulfillAdvancedOrder', [advanced(offer), [], zeroHash, market.address.deployer]);
    await indexer.tick();
    expect(await saleOf(offer)).toMatchObject({ from: market.address.buyer, to: market.address.bidder });
  });

  it('dua sale dalam satu transaksi: tiap order mendapat pihaknya sendiri', async () => {
    const nfts = [await mintNft(), await mintNft()];
    const listings = [];
    for (const [i, nft] of nfts.entries()) {
      await market.approve('seller', nft.tokenId);
      listings.push(await placed('seller', nft, 'listing', ETH(i + 1)));
    }
    const fulfillments = listings.map((_, i) => [{ orderIndex: BigInt(i), itemIndex: 0n }]);
    const considerations = listings.flatMap((l, orderIndex) =>
      l.components.consideration.map((_, itemIndex) => [
        { orderIndex: BigInt(orderIndex), itemIndex: BigInt(itemIndex) },
      ])
    );
    await market.seaport(
      'buyer', 'fulfillAvailableAdvancedOrders',
      [listings.map(advanced), [], fulfillments, considerations, zeroHash, market.address.bidder, 2n], BigInt(ETH(3))
    );
    await indexer.tick();
    for (const [i, listing] of listings.entries()) {
      const sale = await saleOf(listing);
      expect(sale).toMatchObject({
        tokenId: nfts[i].tokenId, from: market.address.seller, to: market.address.bidder,
      });
      expect(sale.priceWei.toString()).toBe(ETH(i + 1));
      expect(await Activity.countDocuments({ txHash: sale.txHash, type: 'transfer', hidden: false })).toBe(0);
    }
  });
});

describe('kerja indexer dibatasi', () => {
  const filler = (nft, n, extra) =>
    Array.from({ length: n }, (_, i) => ({
      orderHash: `0x${(i + 1).toString(16).padStart(64, '0')}`, kind: 'offer', status: 'expired', nft: nft._id,
      contractAddress: config.collection, tokenId: nft.tokenId, offerer: market.address.bidder,
      priceWei: '1', feeWei: '0', royaltyWei: '0', startTime: new Date(0), endTime: new Date(1),
      components: { counter: '0' }, signature: '0xfiller', checkedAt: new Date(), ...extra,
    }));
  afterEach(() => Order.deleteMany({ signature: '0xfiller' }));

  it('transfer tidak membaca ulang order yang sudah kedaluwarsa', async () => {
    const nft = await mintNft();
    await Order.insertMany(filler(nft, 1000));
    await indexer.tick();
    await market.transfer('seller', 'buyer', nft.tokenId);
    rpcCalls = 0;
    await indexer.tick();
    expect(rpcCalls).toBeLessThan(30);
    expect((await NFT.findById(nft._id)).owner).toBe(market.address.buyer);
  });

  it('ribuan offer hidup dicicil antar putaran', async () => {
    const nft = await mintNft();
    const endTime = new Date(Date.now() + HOUR * 1000);
    await Order.insertMany(filler(nft, 120, { status: 'active', endTime }));
    await market.transfer('seller', 'buyer', nft.tokenId);
    const active = () => Order.countDocuments({ signature: '0xfiller', status: 'active' });
    await indexer.tick();
    expect(await active()).toBe(70); // 50 order per putaran
    await indexer.tick();
    await indexer.tick();
    expect(await active()).toBe(0);
  });

  it('order yang lewat waktu ditandai kedaluwarsa tanpa RPC per order, dan listing-nya hilang', async () => {
    const nft = await mintNft();
    await market.approve('seller', nft.tokenId);
    const order = await placed('seller', nft, 'listing', ETH(1));
    await Order.updateOne({ orderHash: order.orderHash }, { endTime: new Date(Date.now() - 1) });
    await indexer.tick();
    expect((await Order.findOne({ orderHash: order.orderHash })).status).toBe('expired');
    expect((await NFT.findById(nft._id)).toPublic().listing).toBeNull();
  });
});

it('POST /api/orders menegakkan durasi minimum walau prepare dilewati', async () => {
  const nft = await mintNft();
  await market.approve('seller', nft.tokenId);
  const now = Math.floor(Date.now() / 1000);
  const send = async (startTime, endTime) => {
    const terms = { kind: 'listing', priceWei: '1000', startTime, endTime, salt: '9' };
    const built = await seaport.buildOrder({ ...terms, offerer: market.address.seller, tokenId: nft.tokenId });
    const signature = await market.wallets.seller.signTypedData(seaport.typedData(built.components));
    return post('seller', '/api/orders', { ...terms, nftId: String(nft._id), signature });
  };
  for (const [start, end] of [[now - 60, now + 2], [now - 3590, now + 60], [now - 60, now + 45 * 60]]) {
    expect((await send(start, end)).body.code).toBe('BAD_TIME');
  }
  // Durasi 1 jam yang baru ditandatangani 9 menit setelah prepare masih diterima.
  expect((await send(now - 600, now + HOUR - 9 * 60)).status).toBe(201);
});

describe('nomor token dipakai ulang setelah reorg', () => {
  it('offer tidak pindah ke NFT lain, tidak aktif, dan tetap menghalangi offer baru sampai dibatalkan', async () => {
    const worthless = await createNft();
    await market.fundWeth('bidder', ETH(2));
    const id = await snapshot();
    const good = await mintNft();
    const offer = await placed('bidder', good, 'offer', ETH(2));

    expect(await chain.rpc('evm_revert', [id])).toBe(true);
    await market.mint('seller', worthless.metadataURL);
    await mine(4);
    // Indexer belum jalan: API tetap menolak menyajikannya sebagai aktif.
    expect(await readOrder(offer)).toMatchObject({ status: 'cancelled', reason: 'TOKEN_REUSED' });

    await indexer.tick();
    const reused = await NFT.findById(worthless._id);
    expect(reused.tokenId).toBe(good.tokenId);
    expect(await readOrder(offer)).toMatchObject({
      status: 'cancelled', reason: 'TOKEN_REUSED', nftId: String(good._id),
    });

    // Tanda tangannya masih sah di chain, jadi harus dibatalkan dulu.
    expect((await prepare('bidder', reused, 'offer', ETH(1))).body).toMatchObject({
      code: 'ORDER_EXISTS', orderHash: offer.orderHash,
    });
    await market.seaport('bidder', 'cancel', [[offer.components]]);
    expect(await readOrder(offer)).toMatchObject({ status: 'cancelled', reason: null });
    expect((await prepare('bidder', reused, 'offer', ETH(1))).status).toBe(200);
  });

  it('URI yang sama di-mint orang lain: NFT dilepas dan offer tidak aktif', async () => {
    const id = await snapshot();
    const nft = await mintNft();
    const offer = await placed('bidder', nft, 'offer', ETH(1));
    await reorg(id, () => market.mint('buyer', nft.metadataURL));
    await indexer.tick();
    expect((await NFT.findById(nft._id)).toPublic()).toMatchObject({ minted: false, tokenId: null });
    expect(await readOrder(offer)).toMatchObject({ status: 'cancelled', reason: 'TOKEN_REUSED' });
  });

  it('mint harus mencapai INDEXER_CONFIRMATIONS sebelum bisa diperdagangkan', async () => {
    const nft = await mintNft();
    config.confirmations = 5n;
    expect((await prepare('seller', nft, 'listing', ETH(1))).body.code).toBe('NOT_TRADEABLE');
    await mine(5);
    expect((await prepare('seller', nft, 'listing', ETH(1))).status).toBe(200);
  });
});

describe('NFT.listing', () => {
  it('penulisan yang terlambat tidak menghidupkan listing yang sudah terjual', async () => {
    const nft = await mintNft();
    await market.approve('seller', nft.tokenId);
    const listing = await placed('seller', nft, 'listing', ETH(1));

    // Tahan satu penulisan listing sampai penjualan selesai diindeks.
    const updateOne = NFT.updateOne.bind(NFT);
    let release, reached;
    const gate = new Promise((resolve) => (release = resolve));
    const waiting = new Promise((resolve) => (reached = resolve));
    const spy = jest.spyOn(NFT, 'updateOne').mockImplementation((filter, update) => {
      if (!update.$set?.listing || !reached) return updateOne(filter, update);
      reached();
      reached = null;
      return gate.then(() => updateOne(filter, update));
    });
    try {
      const slow = orderStore.refreshOrder(await Order.findOne({ orderHash: listing.orderHash }));
      await waiting;
      await market.fulfill('buyer', listing);
      await indexer.tick();
      release();
      await slow;
    } finally {
      spy.mockRestore();
    }
    expect((await NFT.findById(nft._id)).toPublic().listing).toBeNull();
  });

  it('dicocokkan ulang secara berkala dengan tabel order', async () => {
    const [stale, missing] = [await mintNft(), await mintNft()];
    await market.approve('seller', missing.tokenId);
    const listing = await placed('seller', missing, 'listing', ETH(1));
    await NFT.updateOne({ _id: missing._id }, { $unset: { listing: 1 } });
    await NFT.updateOne({ _id: stale._id }, {
      listing: { orderHash: listing.orderHash, priceWei: '1', endTime: new Date(Date.now() + HOUR * 1000) },
    });
    const now = Date.now();
    const clock = jest.spyOn(Date, 'now').mockReturnValue(now + 31_000);
    try {
      await indexer.tick();
    } finally {
      clock.mockRestore();
    }
    expect((await NFT.findById(stale._id)).toPublic().listing).toBeNull();
    expect((await NFT.findById(missing._id)).toPublic().listing).toMatchObject({ orderHash: listing.orderHash });
  });
});

// ---- Audit kedua ----

const offerFiller = (nft, n, extra) =>
  Array.from({ length: n }, (_, i) => ({
    orderHash: `0xaa${(i + 1).toString(16).padStart(62, '0')}`, kind: 'offer', status: 'active', nft: nft._id,
    contractAddress: config.collection, tokenId: nft.tokenId, offerer: market.address.deployer,
    priceWei: '1', feeWei: '0', royaltyWei: '0', startTime: new Date(0), endTime: new Date(Date.now() + HOUR * 1000),
    components: { counter: '0' }, signature: '0xfiller', checkedAt: new Date(), ...extra,
  }));

// hardhat_mine tidak menyimpan state lama dengan benar setelah evm_revert sedalam ini.
const mineEach = async (blocks) => {
  for (let i = 0; i < blocks; i++) await chain.rpc('evm_mine');
};

describe('reorg lebih dalam dari batas final', () => {
  it.each([0n, 5n])('pembatalan yang sudah final diperiksa ulang (confirmations=%s)', async (confirmations) => {
    const nft = await mintNft();
    await market.approve('seller', nft.tokenId);
    const old = await placed('seller', nft, 'listing', ETH(1));
    await mine(6);
    config.confirmations = confirmations;
    await indexer.tick();
    const id = await snapshot();
    await market.seaport('seller', 'cancel', [[old.components]]);
    await readOrder(old);
    await mineEach(70);
    await indexer.tick();
    await readOrder(old);
    expect(await Order.findOne({ orderHash: old.orderHash })).toMatchObject({ status: 'cancelled', final: true });

    expect(await chain.rpc('evm_revert', [id])).toBe(true);
    await mineEach(80);
    await indexer.tick();
    expect((await readOrder(old)).status).toBe('active');
    expect((await place('seller', nft, 'listing', ETH(5))).body).toMatchObject({
      code: 'ORDER_EXISTS', orderHash: old.orderHash,
    });
  });
});

it('reorg menukar nomor token dua mint: kedua NFT tetap tertaut', async () => {
  const { publicClient, collectionAbi } = require('../config/chain');
  const nfts = {};
  const raw = {};
  for (const who of ['seller', 'buyer']) {
    const uploader = await User.findOne({ walletAddress: market.address[who] });
    const name = `u://swap-${who}`;
    nfts[who] = await NFT.create({ name, metadataURL: name, uploadedBy: uploader._id });
    const data = encodeFunctionData({ abi: collectionAbi, functionName: 'mint', args: [name, 0n] });
    const tx = await market.wallets[who].prepareTransactionRequest({ to: config.collection, data, gas: 500000n });
    raw[who] = await market.wallets[who].signTransaction(tx);
  }
  const mintAll = async (...order) => {
    for (const who of order) {
      const hash = await chain.rpc('eth_sendRawTransaction', [raw[who]]);
      await publicClient.waitForTransactionReceipt({ hash });
    }
  };
  const tokenIds = async () => {
    const [seller, buyer] = await Promise.all([NFT.findById(nfts.seller._id), NFT.findById(nfts.buyer._id)]);
    expect([seller.minted, buyer.minted]).toEqual([true, true]);
    return [seller.tokenId, buyer.tokenId];
  };

  const id = await snapshot();
  await mintAll('seller', 'buyer');
  await indexer.tick();
  const before = await tokenIds();
  await reorg(id, () => mintAll('buyer', 'seller'));
  await indexer.tick();
  expect(await tokenIds()).toEqual([before[1], before[0]]);
});

describe('offer lama yang bisa hidup lagi', () => {
  const list = async (query) => (await request(app).get(`/api/orders?${query}`)).body.items;
  beforeEach(() => Order.deleteMany({}));

  it('listing ditolak selama penjual punya offer sendiri untuk token itu', async () => {
    const nft = await mintNft();
    await market.fundWeth('bidder', ETH(2));
    const offer = await placed('bidder', nft, 'offer', ETH(2));
    await market.approve('seller', nft.tokenId);
    await market.fulfill('bidder', await placed('seller', nft, 'listing', ETH(1)));
    await indexer.tick();
    expect(await readOrder(offer)).toMatchObject({
      status: 'inactive', reason: 'ALREADY_OWNER', stillExecutable: true,
    });

    await market.approve('bidder', nft.tokenId);
    const refused = { code: 'OFFER_MUST_BE_CANCELLED', orderHash: offer.orderHash, orderHashes: [offer.orderHash] };
    const res = await prepare('bidder', nft, 'listing', ETH('1.2'));
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject(refused);
    // Melewati prepare tidak membantu.
    const now = Math.floor(Date.now() / 1000);
    const terms = { kind: 'listing', priceWei: ETH('1.2'), startTime: now - 60, endTime: now + 24 * HOUR, salt: '1' };
    const built = await seaport.buildOrder({ ...terms, offerer: market.address.bidder, tokenId: nft.tokenId });
    const signature = await market.wallets.bidder.signTypedData(seaport.typedData(built.components));
    const direct = await post('bidder', '/api/orders', { ...terms, nftId: String(nft._id), signature });
    expect(direct.status).toBe(409);
    expect(direct.body).toMatchObject(refused);

    await market.seaport('bidder', 'cancel', [[offer.components]]);
    expect((await place('bidder', nft, 'listing', ETH('1.2'))).status).toBe(201);
  });

  it('offer baru ditolak selama ada offer sendiri yang mati karena WETH atau approval', async () => {
    const [x, y] = [await mintNft(), await mintNft()];
    await market.fundWeth('bidder', ETH(1));
    const old = await placed('bidder', x, 'offer', ETH(1));
    expect((await prepare('bidder', y, 'offer', ETH(1))).status).toBe(200); // offer lama masih aktif: boleh

    await market.weth('bidder', 'approve', [config.seaport, 0n]);
    const res = await prepare('bidder', y, 'offer', ETH(1));
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: 'OFFER_MUST_BE_CANCELLED', orderHashes: [old.orderHash] });

    const items = await list(`offerer=${market.address.bidder}&kind=offer&stillExecutable=true`);
    expect(items.map((o) => [o.orderHash, o.reason])).toEqual([[old.orderHash, 'NOT_APPROVED']]);

    await market.seaport('bidder', 'cancel', [[old.components]]);
    expect((await prepare('bidder', y, 'offer', ETH(1))).status).toBe(200);
  });

  it('offer yang kedaluwarsa atau milik orang lain tidak menghalangi', async () => {
    const [x, y] = [await mintNft(), await mintNft()];
    await market.weth('bidder', 'approve', [config.seaport, 0n]);
    await Order.insertMany([
      ...offerFiller(x, 1, { priceWei: ETH(1), offerer: market.address.bidder, endTime: new Date(Date.now() - 1) }),
      ...offerFiller(x, 2, { priceWei: ETH(1) }).slice(1),
    ]);
    expect((await prepare('bidder', y, 'offer', ETH(1))).status).toBe(200);
  });

  it('TOKEN_REUSED ditandai masih bisa dieksekusi sampai dibatalkan di chain', async () => {
    await market.fundWeth('bidder', ETH(1));
    const id = await snapshot();
    const first = await mintNft();
    const offer = await placed('bidder', first, 'offer', ETH(1));
    const other = await createNft();
    await reorg(id, () => market.mint('seller', other.metadataURL));
    await indexer.tick();
    expect(await readOrder(offer)).toMatchObject({
      status: 'cancelled', reason: 'TOKEN_REUSED', stillExecutable: true,
    });
    const mine_ = () => list(`offerer=${market.address.bidder}&stillExecutable=true`);
    expect((await mine_()).map((o) => o.orderHash)).toEqual([offer.orderHash]);

    await market.seaport('bidder', 'cancel', [[offer.components]]);
    await indexer.tick(); // tanpa GET per order: log pembatalan saja sudah cukup
    expect(await mine_()).toEqual([]);
    const [saved] = await list(`offerer=${market.address.bidder}`);
    expect(saved).toMatchObject({ status: 'cancelled', reason: null, stillExecutable: false });
    const reused = await NFT.findById(other._id);
    expect((await prepare('bidder', reused, 'offer', ETH(1))).status).toBe(200);
  });

  it('TOKEN_REUSED yang lewat waktu menjadi expired dan tidak lagi bisa dieksekusi', async () => {
    const nft = await mintNft();
    await Order.insertMany(
      offerFiller(nft, 1, { status: 'cancelled', reason: 'TOKEN_REUSED', endTime: new Date(Date.now() - 1) })
    );
    expect(await list('stillExecutable=true')).toEqual([]);
    await indexer.tick();
    expect((await list('status=expired')).length).toBe(1);
  });

  it('400 untuk nilai stillExecutable lain', async () => {
    expect((await request(app).get('/api/orders?stillExecutable=ya')).status).toBe(400);
  });
});

describe('kerja RPC dibagi antar putaran', () => {
  beforeEach(() => Order.deleteMany({}));
  afterEach(() => Order.deleteMany({}));

  it('reorg dengan 300 offer: dicicil, dan yang belum diperiksa tidak tersaji sebagai aktif', async () => {
    const nft = await mintNft();
    await market.approve('seller', nft.tokenId);
    const listing = await placed('seller', nft, 'listing', ETH(1));
    await indexer.tick();
    const id = await snapshot();
    await market.transfer('seller', 'buyer', nft.tokenId);
    await indexer.tick();
    await Order.insertMany(offerFiller(nft, 300));
    await reorg(id);

    rpcCalls = 0;
    await indexer.tick();
    expect(rpcCalls).toBeLessThan(600);
    const count_ = (filter) => Order.countDocuments({ signature: '0xfiller', ...filter });
    const waiting = await count_({ reason: 'RECHECKING' });
    expect(waiting).toBeGreaterThanOrEqual(250);
    expect(await count_({ status: 'active' })).toBe(0);
    expect((await NFT.findById(nft._id)).owner).toBe(market.address.seller);

    for (let i = 0; i < 6; i++) await indexer.tick();
    expect(await count_({ reason: 'RECHECKING' })).toBe(0);
    expect((await Order.findOne({ orderHash: listing.orderHash })).status).toBe('active');
    expect((await NFT.findById(nft._id)).toPublic().listing).toMatchObject({ orderHash: listing.orderHash });
  });

  it('transfer terus-menerus tidak menunda pemeriksaan order lain', async () => {
    const [noisy, victim] = [await mintNft(), await mintNft()];
    await market.approve('seller', victim.tokenId);
    const listing = await placed('seller', victim, 'listing', ETH(1));
    await market.approve('seller', victim.tokenId, zeroAddress);
    await Order.insertMany(offerFiller(noisy, 60));
    await indexer.tick();
    await Order.updateOne({ orderHash: listing.orderHash }, { checkedAt: new Date(Date.now() - 60_000), status: 'active' });
    const pair = ['seller', 'buyer'];
    for (let i = 0; i < 2; i++) {
      await market.transfer(pair[i % 2], pair[(i + 1) % 2], noisy.tokenId);
      await indexer.tick();
    }
    expect(await Order.findOne({ orderHash: listing.orderHash })).toMatchObject({
      status: 'inactive', reason: 'NOT_APPROVED',
    });
  });
});

describe('wallet kontrak (EIP-1271)', () => {
  const VALID = 0, INVALID = 1, BURN_GAS = 2;

  it('tanda tangan yang dicabut wallet membuat order inactive, dan pulih bila disahkan lagi', async () => {
    const { publicClient, collectionAbi } = require('../config/chain');
    // Dikompilasi oleh startChain(), jadi baru ada setelah beforeAll.
    const { abi, bytecode } = require('../eth-nft/artifacts/contracts/mocks/ContractWallet.sol/ContractWallet.json');
    const owner = market.wallets.deployer;
    const mined = (hash) => publicClient.waitForTransactionReceipt({ hash });
    const { contractAddress } = await mined(await owner.deployContract({ abi, bytecode }));
    const address = getAddress(contractAddress);
    const send = async (functionName, args) => mined(await owner.writeContract({ address, abi, functionName, args }));
    const run = (functionName, args) =>
      send('run', [config.collection, encodeFunctionData({ abi: collectionAbi, functionName, args })]);

    tokens.contract = await signIn(app, { address, signMessage: (m) => owner.account.signMessage(m) });
    market.wallets.contract = owner;
    const uploader = await User.findOne({ walletAddress: address });
    const { _id } = await NFT.create({ name: 'cw', metadataURL: 'u://cw', uploadedBy: uploader._id });
    await run('mint', ['u://cw', 0n]);
    await indexer.tick();
    const nft = await NFT.findById(_id);
    await run('approve', [config.seaport, BigInt(nft.tokenId)]);
    const order = await placed('contract', nft, 'listing', '1000');

    const afterSweep = async () => {
      await Order.updateOne({ orderHash: order.orderHash }, { checkedAt: new Date(0) });
      await indexer.tick();
      return Order.findOne({ orderHash: order.orderHash });
    };
    for (const mode of [INVALID, BURN_GAS]) {
      await send('setMode', [mode]);
      expect(await afterSweep()).toMatchObject({ status: 'inactive', reason: 'SIGNATURE_INVALID' });
      expect((await NFT.findById(_id)).toPublic().listing).toBeNull();
    }
    await send('setMode', [VALID]);
    expect((await afterSweep()).status).toBe('active');
  });

  it('order wallet biasa tidak menambah RPC untuk tanda tangan', async () => {
    const nft = await mintNft();
    await market.approve('seller', nft.tokenId);
    const order = await Order.findOne({ orderHash: (await placed('seller', nft, 'listing', '1000')).orderHash });
    const simulate = jest.spyOn(require('../config/chain').publicClient, 'simulateContract');
    await orderStore.refreshOrder(order);
    expect(simulate).not.toHaveBeenCalled();
    simulate.mockRestore();
  });
});
