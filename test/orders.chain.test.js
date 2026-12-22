const mongoose = require('mongoose');
const request = require('supertest');
const { parseEther } = require('viem');
const { startChain } = require('./helpers/chain');
const { createMarket } = require('./helpers/market');
const { connectDatabase, disconnectDatabase } = require('./helpers/db');
const { signIn } = require('./helpers/login');

jest.setTimeout(90000);

const PRICE = String(parseEther('1'));
const HOUR = 3600;
const DAY = 24 * HOUR;

let chain, market, app, config, indexer, nft;
let User, NFT, Order, Activity;
const tokens = {};

beforeAll(async () => {
  chain = await startChain();
  app = require('../app');
  ({ config } = require('../config/chain'));
  indexer = require('../services/indexer');
  ({ User, NFT, Order, Activity } = mongoose.models);
  await connectDatabase();
  market = createMarket(chain.keys);
  for (const [name, wallet] of Object.entries(market.wallets)) tokens[name] = await signIn(app, wallet.account);

  const uploader = await User.findOne({ walletAddress: market.address.seller });
  const { _id } = await NFT.create({ name: 'A', metadataURL: 'u://a', uploadedBy: uploader._id });
  await market.mint('seller', 'u://a', 500n);
  await indexer.tick();
  nft = await NFT.findById(_id);
});
afterAll(async () => {
  await disconnectDatabase();
  chain?.stop();
});

const post = (who, url, body) =>
  request(app).post(url).set('Authorization', `Bearer ${tokens[who]}`).send(body);
const prepare = (who, kind, extra) =>
  post(who, '/api/orders/prepare', {
    kind, nftId: String(nft._id), priceWei: PRICE, durationSeconds: DAY, ...extra,
  });
const sign = (who, typedData) => market.wallets[who].signTypedData(typedData);

/** Return isi POST /api/orders yang sah, ditambah typedData dan breakdown untuk diperiksa. */
async function prepareSigned(who, kind, extra) {
  const res = await prepare(who, kind, extra);
  expect(res.status).toBe(200);
  const { order, typedData, breakdown } = res.body;
  return { body: { ...order, signature: await sign(who, typedData) }, order, typedData, breakdown };
}
const submit = (who, body) => post(who, '/api/orders', body);
const getOrder = async (orderHash) => (await request(app).get(`/api/orders/${orderHash}`)).body.order;

describe('prepare', () => {
  it('rincian fee, royalti, dan penjual; waktu berakhir dihitung dari sekarang', async () => {
    const now = Math.floor(Date.now() / 1000);
    const res = await prepare('seller', 'listing', { durationSeconds: HOUR });
    expect(res.status).toBe(200);
    expect(res.body.breakdown).toEqual({
      feeWei: String(parseEther('0.025')),
      royaltyWei: String(parseEther('0.05')),
      sellerWei: String(parseEther('0.925')),
    });
    const { startTime, endTime } = res.body.order;
    expect(endTime - startTime).toBe(HOUR + 60);
    expect(endTime - now - HOUR).toBeLessThanOrEqual(2);
    expect(res.body.typedData).toMatchObject({
      domain: { name: 'Seaport', version: '1.6', chainId: 1337, verifyingContract: config.seaport },
      primaryType: 'OrderComponents',
      message: { orderType: 0, startTime: String(startTime), endTime: String(endTime) },
    });
  });

  it.each([
    [{ kind: 'x' }, 400, 'BAD_KIND'],
    [{ priceWei: '0' }, 400, 'BAD_PRICE'],
    [{ priceWei: 5 }, 400, 'BAD_PRICE'],
    [{ priceWei: String(10n ** 27n + 1n) }, 400, 'BAD_PRICE'],
    [{ nftId: 'x' }, 400, 'BAD_NFT'],
    [{ nftId: '0'.repeat(24) }, 404, 'NFT_NOT_FOUND'],
    [{ durationSeconds: HOUR - 1 }, 400, 'BAD_DURATION'],
    [{ durationSeconds: 180 * DAY + 1 }, 400, 'BAD_DURATION'],
    [{ durationSeconds: '3600' }, 400, 'BAD_DURATION'],
  ])('%j: %i %s', async (extra, status, code) => {
    const res = await prepare('seller', 'listing', extra);
    expect(res.status).toBe(status);
    expect(res.body.code).toBe(code);
  });

  it('NFT yang belum di-mint tidak bisa dijual', async () => {
    const draft = await NFT.create({ name: 'Draft' });
    expect((await prepare('seller', 'listing', { nftId: String(draft._id) })).body.code).toBe('NOT_TRADEABLE');
  });

  it('401 tanpa token, 403 WALLET_REQUIRED tanpa wallet tertaut', async () => {
    expect((await request(app).post('/api/orders/prepare').send({})).status).toBe(401);
    expect((await request(app).post('/api/orders').send({})).status).toBe(401);

    const account = { username: 'no-wallet', password: 'secret123' };
    await request(app).post('/register').send({ ...account, ethAddress: market.address.seller });
    tokens.noWallet = (await request(app).post('/login').send(account)).body.token;
    const res = await post('noWallet', '/api/orders/prepare', {});
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('WALLET_REQUIRED');
  });
});

describe('order yang diubah klien', () => {
  let listing;
  beforeAll(async () => {
    listing = await prepareSigned('seller', 'listing');
    const res = await submit('seller', listing.body);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('NOT_APPROVED');
    await market.approve('seller', nft.tokenId);
  });
  afterAll(async () => expect(await Order.countDocuments()).toBe(0));

  it('fee dibuang: BAD_SIGNATURE', async () => {
    const typedData = structuredClone(listing.typedData);
    const [seller] = typedData.message.consideration;
    typedData.message.consideration = [{ ...seller, startAmount: PRICE, endAmount: PRICE }];
    const res = await submit('seller', { ...listing.order, signature: await sign('seller', typedData) });
    expect(res.body.code).toBe('BAD_SIGNATURE');
  });

  it('penerima royalti diganti: BAD_SIGNATURE', async () => {
    const typedData = structuredClone(listing.typedData);
    const royalty = typedData.message.consideration[2];
    expect(royalty.recipient).toBe(market.address.seller);
    royalty.recipient = market.address.buyer;
    const res = await submit('seller', { ...listing.order, signature: await sign('seller', typedData) });
    expect(res.body.code).toBe('BAD_SIGNATURE');
  });

  it('harga diganti: BAD_SIGNATURE', async () => {
    const res = await submit('seller', { ...listing.body, priceWei: String(parseEther('0.5')) });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('BAD_SIGNATURE');
  });

  it('ditandatangani wallet lain: BAD_SIGNATURE', async () => {
    expect((await submit('buyer', listing.body)).body.code).toBe('BAD_SIGNATURE');
  });

  it('bukan pemilik: NOT_OWNER', async () => {
    const { body } = await prepareSigned('buyer', 'listing');
    expect((await submit('buyer', body)).body.code).toBe('NOT_OWNER');
  });

  it.each([
    ['BAD_KIND', () => ({ kind: 'x' })],
    ['BAD_NFT', () => ({ nftId: { $ne: null } })],
    ['BAD_PRICE', () => ({ priceWei: '0' })],
    ['BAD_PRICE', () => ({ priceWei: { $gt: 0 } })],
    ['BAD_PRICE', () => ({ priceWei: '1'.repeat(40) })],
    ['BAD_TIME', () => ({ endTime: 1 })],
    ['BAD_TIME', ({ startTime }) => ({ endTime: startTime + 400 * DAY })],
    ['BAD_TIME', ({ startTime }) => ({ startTime: startTime + 9999 })],
    ['BAD_SALT', () => ({ salt: '-1' })],
    ['BAD_SALT', () => ({ salt: '9'.repeat(78) })],
    ['BAD_SIGNATURE', () => ({ signature: '0x' })],
  ])('input rusak: %s', async (code, change) => {
    const res = await submit('seller', { ...listing.body, ...change(listing.order) });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe(code);
  });
});

it('durasi maksimum 180 hari diterima saat dikirim', async () => {
  const { body } = await prepareSigned('seller', 'listing', { durationSeconds: 180 * DAY });
  const res = await submit('seller', body);
  expect(res.status).toBe(201);
  await market.seaport('seller', 'cancel', [[res.body.order.components]]);
  await indexer.tick();
  expect((await getOrder(res.body.order.orderHash)).status).toBe('cancelled');
  await Order.deleteMany({});
});

it('dua listing bersamaan: paling banyak satu tersimpan, dan yang kedua 409', async () => {
  const listings = [await prepareSigned('seller', 'listing'), await prepareSigned('seller', 'listing')];
  const results = await Promise.all(listings.map(({ body }) => submit('seller', body)));
  const statuses = results.map((r) => r.status);
  expect(statuses.filter((s) => s === 201).length).toBeLessThanOrEqual(1);
  expect(statuses.every((s) => s === 201 || s === 409)).toBe(true);
  // Keduanya boleh sama-sama ditolak; user tinggal mengulang.
  if (!statuses.includes(201)) {
    expect((await submit('seller', (await prepareSigned('seller', 'listing')).body)).status).toBe(201);
  }
  expect(await Order.countDocuments()).toBe(1);

  const { orderHash } = await Order.findOne();
  const again = await prepare('seller', 'listing', { priceWei: '5' });
  expect(again.status).toBe(409);
  expect(again.body).toMatchObject({ code: 'ORDER_EXISTS', orderHash });
  const loser = listings[results.findIndex((r) => r.status === 409)];
  expect((await submit('seller', loser.body)).status).toBe(409);
});

it('order yang sama dikirim dua kali: 409 DUPLICATE', async () => {
  const { orderHash, signature, components, nft: nftId } = await Order.findOne();
  const res = await submit('seller', {
    kind: 'listing', nftId: String(nftId), priceWei: PRICE, signature,
    startTime: Number(components.startTime), endTime: Number(components.endTime), salt: components.salt,
  });
  expect(res.status).toBe(409);
  expect(res.body.code).toBe('DUPLICATE');
  expect(await Order.countDocuments({ orderHash })).toBe(1);
});

it('beli: pemilik berubah, listing hilang, dan sale tercatat', async () => {
  const { orderHash } = await Order.findOne();
  expect((await NFT.findById(nft._id)).toPublic().listing).toMatchObject({ orderHash, priceWei: PRICE });
  const order = await getOrder(orderHash);
  expect(order).toMatchObject({
    status: 'active', reason: null, currency: 'ETH', nftId: String(nft._id), nftName: 'A', offerer: market.address.seller,
  });

  await market.fulfill('buyer', order);
  await indexer.tick();
  expect((await NFT.findById(nft._id)).toPublic()).toMatchObject({ owner: market.address.buyer, listing: null });
  expect((await getOrder(orderHash)).status).toBe('filled');
  const [volume] = await Activity.aggregate([
    { $match: { type: 'sale' } },
    { $group: { _id: null, wei: { $sum: '$priceWei' } } },
  ]);
  expect(volume.wei.toString()).toBe(PRICE);
});

it('offer: ditolak tanpa WETH, lalu tersimpan dan diterima', async () => {
  const { body } = await prepareSigned('bidder', 'offer');
  expect((await submit('bidder', body)).body.code).toBe('INSUFFICIENT_WETH');
  await market.fundWeth('bidder', PRICE);
  const res = await submit('bidder', body);
  expect(res.status).toBe(201);
  expect(res.body.order).toMatchObject({ kind: 'offer', status: 'active', currency: 'WETH', priceWei: PRICE, nftName: 'A' });

  await market.approve('buyer', nft.tokenId);
  await market.fulfill('buyer', res.body.order);
  await indexer.tick();
  expect((await NFT.findById(nft._id)).owner).toBe(market.address.bidder);
  expect(await Activity.findOne({ type: 'sale', currency: 'WETH' })).toMatchObject({
    from: market.address.buyer, to: market.address.bidder,
  });
});

it('GET /api/orders/:orderHash: 400 BAD_HASH dan 404', async () => {
  const bad = await request(app).get('/api/orders/0x1');
  expect(bad.status).toBe(400);
  expect(bad.body.code).toBe('BAD_HASH');
  expect((await request(app).get(`/api/orders/0x${'0'.repeat(64)}`)).status).toBe(404);
});
