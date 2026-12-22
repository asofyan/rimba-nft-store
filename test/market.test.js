const request = require('supertest');
const app = require('../app');
const Activity = require('../models/Activity');
const NFT = require('../models/NFT');
const Order = require('../models/Order');
const { connectDatabase, disconnectDatabase } = require('./helpers/db');

const COLLECTION = process.env.COLLECTION_ADDRESS;
const ALICE = '0xFFcf8FDEE72ac11b5c542428B35EEF5769C409f0';
const BOB = '0x22d491Bde2303f2f43325b2108D26f1eAbA1e32b';
const ETH = 10n ** 18n;
const soon = new Date(Date.now() + 60 * 60 * 1000);
const get = (path) => request(app).get(path);

let meranti;
beforeAll(async () => {
  await connectDatabase();
  const token = (tokenId, owner) => ({ contractAddress: COLLECTION, tokenId, owner, minted: true });
  const traits = (species, age) => [
    { trait_type: 'Species', value: species },
    { trait_type: 'Umur', value: age },
  ];
  [meranti] = await NFT.create([
    { name: 'Meranti 1', attributes: traits('Meranti', 10), ...token('1', ALICE) },
    { name: 'Meranti 2', attributes: traits('Meranti', 5), ...token('2', BOB) },
    { name: 'Jati', attributes: traits('Jati', 5), ...token('3', BOB) },
    { name: 'Bentuk bebas', attributes: 'rusak', ...token('4', BOB) },
    { name: 'Draft', attributes: traits('Ulin', 1) }, // belum di-mint: tidak dihitung
  ]);

  const activity = (logIndex, extra) => ({
    contractAddress: COLLECTION, tokenId: '1', nft: meranti._id, txHash: '0xabc', logIndex, blockNumber: 1,
    timestamp: new Date(), ...extra,
  });
  await Activity.create([
    activity(0, { type: 'sale', from: ALICE, to: BOB, priceWei: '9999999999999999999999999999', currency: 'ETH' }),
    activity(1, { type: 'sale', from: BOB, to: ALICE, priceWei: '1', currency: 'WETH' }),
    activity(2, { type: 'transfer', from: ALICE, to: BOB, hidden: true }),
    activity(3, { type: 'mint', tokenId: '9', nft: null, from: BOB, to: BOB }),
  ]);
});
afterAll(disconnectDatabase);

const order = (n, extra) => ({
  orderHash: `0x${String(n).padStart(64, '0')}`, kind: 'listing', status: 'active', nft: meranti._id,
  contractAddress: COLLECTION, tokenId: '1', offerer: ALICE, priceWei: '1', feeWei: '0', royaltyWei: '0',
  startTime: new Date(), endTime: soon, components: {}, signature: '0x', checkedAt: new Date(), ...extra,
});

it('GET /api/config', async () => {
  expect((await get('/api/config')).body).toEqual({
    chainId: 1337,
    rpcUrl: 'http://127.0.0.1:8545', // PUBLIC_RPC_URL, bukan RPC_URL milik server
    seaport: '0x0000000000000068F116a894984e2DB1123eB395',
    collection: COLLECTION,
    weth: process.env.WETH_ADDRESS,
    feeBps: 250,
    feeRecipient: process.env.MARKETPLACE_FEE_RECIPIENT,
  });
});

it('GET /api/config: feeRecipient null bila fee 0', async () => {
  const { config } = require('../config/chain');
  config.feeBps = 0;
  try {
    expect((await get('/api/config')).body).toMatchObject({ feeBps: 0, feeRecipient: null });
  } finally {
    config.feeBps = 250;
  }
});

describe('GET /api/collections/:address', () => {
  it('volume menjumlahkan ETH dan WETH dengan tepat; floor null tanpa listing', async () => {
    const res = await get(`/api/collections/${COLLECTION.toLowerCase()}`);
    expect(res.body).toEqual({
      address: COLLECTION, name: 'Rimba Collection', symbol: 'RIMBA', items: 4, owners: 2,
      floorWei: null, volumeWei: '10000000000000000000000000000', sales: 2,
    });
  });

  it('floor adalah listing aktif termurah yang belum kedaluwarsa', async () => {
    await Order.create([
      order(1, { priceWei: String(10n * ETH) }),
      order(2, { priceWei: String(2n * ETH) }),
      order(3, { endTime: new Date(1) }),
      order(4, { status: 'inactive' }),
      order(5, { kind: 'offer' }),
      order(6, { contractAddress: BOB }),
    ]);
    expect((await get(`/api/collections/${COLLECTION}`)).body.floorWei).toBe(String(2n * ETH));
    await Order.deleteMany({});
  });

  it('404 untuk koleksi lain', async () => {
    expect((await get(`/api/collections/${BOB}`)).status).toBe(404);
    expect((await get('/api/collections/0x1')).status).toBe(404);
  });
});

it('GET /api/traits: jumlah per nilai, hanya NFT yang sudah di-mint', async () => {
  expect((await get('/api/traits')).body).toEqual({
    items: [
      { trait_type: 'Species', values: [{ value: 'Meranti', count: 2 }, { value: 'Jati', count: 1 }] },
      { trait_type: 'Umur', values: [{ value: 5, count: 2 }, { value: 10, count: 1 }] },
    ],
  });
});

describe('GET /api/activities', () => {
  it('terbaru dulu, harga string, transfer hidden tidak tampil', async () => {
    const res = await get('/api/activities');
    expect(res.body).toMatchObject({ page: 1, limit: 20, total: 3, totalPages: 1 });
    expect(res.body.items.map((a) => a.type)).toEqual(['mint', 'sale', 'sale']);
    expect(res.body.items[2]).toEqual({
      _id: expect.any(String), type: 'sale', nftId: String(meranti._id), tokenId: '1', from: ALICE, to: BOB,
      priceWei: '9999999999999999999999999999', currency: 'ETH', orderHash: null, txHash: '0xabc',
      blockNumber: 1, timestamp: expect.any(String),
    });
    expect(res.body.items[0]).toMatchObject({ nftId: null, priceWei: null, currency: null });
  });

  it.each([
    ['address huruf kecil', () => `address=${ALICE.toLowerCase()}`, 2],
    ['nftId', () => `nftId=${meranti._id}`, 2],
    ['type', () => 'type=mint', 1],
    ['transfer hidden', () => 'type=transfer', 0],
  ])('filter %s', async (_, query, total) => {
    expect((await get(`/api/activities?${query()}`)).body.total).toBe(total);
  });
});

describe('GET /api/orders', () => {
  afterEach(() => Order.deleteMany({}));

  it('daftar kosong', async () => {
    expect((await get('/api/orders')).body).toEqual({ items: [], page: 1, limit: 20, total: 0, totalPages: 0 });
  });

  it('nftName diambil dengan satu query; null bila NFT sudah tidak ada', async () => {
    const gone = '0'.repeat(24);
    await Order.create([order(1, { priceWei: '3' }), order(2, { priceWei: '2' }), order(3, { nft: gone })]);
    const find = jest.spyOn(NFT, 'find');
    const findOne = jest.spyOn(NFT, 'findOne');
    try {
      const { items } = (await get('/api/orders')).body;
      expect(items.map((o) => o.nftName)).toEqual(['Meranti 1', 'Meranti 1', null]);
      expect(find.mock.calls.length + findOne.mock.calls.length).toBe(1);
    } finally {
      find.mockRestore();
      findOne.mockRestore();
    }
  });

  it('harga tertinggi dulu; status=active tanpa yang kedaluwarsa', async () => {
    await Order.create([
      order(1, { priceWei: String(2n * ETH) }),
      order(2, { priceWei: String(10n * ETH), offerer: BOB, kind: 'offer' }),
      order(3, { endTime: new Date(1) }),
    ]);
    const prices = async (query) => (await get(`/api/orders?${query}`)).body.items.map((o) => o.priceWei);
    expect(await prices('')).toEqual([String(10n * ETH), String(2n * ETH), '1']);
    expect(await prices('status=active')).toEqual([String(10n * ETH), String(2n * ETH)]);
    expect(await prices(`offerer=${BOB.toLowerCase()}&kind=offer`)).toEqual([String(10n * ETH)]);
  });
});

it.each([
  'activities?nftId=1', 'activities?type=x', 'activities?address=0x1', 'activities?type=sale&type=mint',
  'activities?page=1&page=2', 'activities?limit=51',
  'orders?status=x', 'orders?kind=x', 'orders?offerer=x', 'orders?nftId=1', 'orders?page=0', 'orders?limit=1&limit=2',
])('400 untuk %s', async (path) => {
  expect((await get(`/api/${path}`)).status).toBe(400);
});

it('Swagger memuat semua route marketplace', () => {
  const { paths } = require('swagger-jsdoc')({ failOnErrors: true, ...require('../swaggerConfig') });
  for (const path of [
    '/api/config', '/api/auth/siwe/challenge', '/api/auth/siwe/verify', '/api/auth/siwe/link/challenge',
    '/api/auth/siwe/link', '/api/me', '/api/nfts/{id}/mint', '/api/activities', '/api/collections/{address}',
    '/api/orders/prepare', '/api/orders', '/api/orders/{orderHash}', '/api/traits',
  ]) {
    expect(paths).toHaveProperty([path]);
  }
  expect(Object.keys(paths['/api/orders']).sort()).toEqual(['get', 'post']);
});
