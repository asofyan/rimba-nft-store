const request = require('supertest');
const mongoose = require('mongoose');
const app = require('../app');
const NFT = require('../models/NFT');
const { TEST_MONGO_URI } = require('./helpers/db');

const alice = new mongoose.Types.ObjectId();
const bob = new mongoose.Types.ObjectId();

beforeAll(() => mongoose.connect(TEST_MONGO_URI));
afterEach(() => NFT.deleteMany({}));
afterAll(() => mongoose.disconnect());

// _id dengan detik berbeda supaya urutannya pasti.
const at = (seconds) => mongoose.Types.ObjectId.createFromTime(seconds);
const seed = () =>
  NFT.create([
    { _id: at(1), name: 'A', uploadedBy: alice },
    { _id: at(2), name: 'B', uploadedBy: bob },
    { _id: at(3), name: 'C', uploadedBy: alice },
  ]);
const names = (res) => res.body.items.map((nft) => nft.name).join('');

describe('GET /api/nfts (publik)', () => {
  beforeEach(seed);

  it('tanpa token: halaman pertama, terbaru dulu', async () => {
    const res = await request(app).get('/api/nfts');
    expect(res.status).toBe(200);
    expect(names(res)).toBe('CBA');
    expect(res.body).toMatchObject({ page: 1, limit: 12, total: 3, totalPages: 1 });
  });

  it('page, limit, dan sort', async () => {
    const res = await request(app).get('/api/nfts?page=2&limit=2&sort=oldest');
    expect(names(res)).toBe('C');
    expect(res.body).toMatchObject({ page: 2, limit: 2, total: 3, totalPages: 2 });
  });

  it('filter uploadedBy', async () => {
    const res = await request(app).get(`/api/nfts?uploadedBy=${alice}`);
    expect(names(res)).toBe('CA');
    expect(res.body.total).toBe(2);
  });

  it.each(['page=0', 'page=x', 'limit=51', 'sort=harga', 'uploadedBy=x', 'page=1&page=2'])(
    '400 untuk query %s',
    async (query) => {
      expect((await request(app).get(`/api/nfts?${query}`)).status).toBe(400);
    }
  );
});

describe('GET /api/nfts/:id (publik)', () => {
  it('hanya mengirim field publik', async () => {
    const nft = await NFT.create({ name: 'A', uploadedBy: alice, mintingAt: new Date() });
    const res = await request(app).get(`/api/nfts/${nft._id}`);
    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual([
      '_id', 'attributes', 'bidPrice', 'contractAddress', 'createdAt', 'listing', 'mintTxHash',
      'minted', 'name', 'owner', 'royaltyBps', 'tokenId', 'uploadedBy',
    ]);
    expect(res.body.uploadedBy).toBe(String(alice)); // ID saja, tanpa username
  });

  it('404 bila tidak ada, 400 bila ID tidak valid', async () => {
    expect((await request(app).get(`/api/nfts/${new mongoose.Types.ObjectId()}`)).status).toBe(404);
    expect((await request(app).get('/api/nfts/bukan-id')).status).toBe(400);
  });
});
