jest.mock('../services/metadata', () => ({ publishMetadata: jest.fn() }));

const request = require('supertest');
const mongoose = require('mongoose');
const app = require('../app');
const { publishMetadata } = require('../services/metadata');
const User = require('../models/User');
const NFT = require('../models/NFT');
const { TEST_MONGO_URI } = require('./helpers/db');

const ADDRESS = '0x90F8bf6A479f320ead074411a4B0e7944Ea8c9C1';
const TRAITS = [{ trait_type: 'Jenis', value: 'Meranti' }];

async function login(role, username) {
  const user = await User.create({ username, password: 'secret123', ethAddress: ADDRESS, role });
  const res = await request(app).post('/login').send({ username, password: 'secret123' });
  return { id: user._id, auth: `Bearer ${res.body.token}` };
}

const put = (nft, auth, body) =>
  request(app).put(`/api/nfts/${nft._id}`).set('Authorization', auth).send(body);

let seller;
const createNft = (extra) =>
  NFT.create({
    name: 'A', description: 'D', image: 'img', attributes: TRAITS,
    metadataURL: 'old', uploadedBy: seller.id, ...extra,
  });

beforeAll(() => mongoose.connect(TEST_MONGO_URI));
beforeEach(async () => {
  jest.resetAllMocks();
  publishMetadata.mockResolvedValue('new');
  seller = await login('Subscriber', 'edit-seller');
});
afterEach(async () => {
  await User.deleteMany({});
  await NFT.deleteMany({});
});
afterAll(() => mongoose.disconnect());

it('403 untuk Subscriber lain, 200 untuk SuperAdmin', async () => {
  const nft = await createNft();
  const other = await login('Subscriber', 'edit-other');
  const admin = await login('SuperAdmin', 'edit-admin');
  expect((await put(nft, other.auth, { bidPrice: 1 })).status).toBe(403);
  expect((await put(nft, admin.auth, { bidPrice: 1 })).status).toBe(200);
});

it('sebelum mint: ubah metadata menerbitkan URI baru', async () => {
  const nft = await createNft();
  const res = await put(nft, seller.auth, { name: 'B' });
  expect(res.status).toBe(200);
  expect(res.body.nftRecord).toMatchObject({ name: 'B', description: 'D', metadataURL: 'new' });
  expect(publishMetadata).toHaveBeenCalledWith({ name: 'B', description: 'D', image: 'img', attributes: TRAITS });
});

it('nilai yang sama atau hanya bidPrice tidak menerbitkan metadata', async () => {
  const nft = await createNft();
  const body = { name: 'A', description: 'D', attributes: JSON.stringify(TRAITS), bidPrice: 2 };
  const res = await put(nft, seller.auth, body);
  expect(res.body.nftRecord).toMatchObject({ bidPrice: 2, metadataURL: 'old' });
  expect(publishMetadata).not.toHaveBeenCalled();
});

it.each([{ minted: true }, { mintingAt: new Date() }])('409 ubah metadata bila %o, bidPrice tetap boleh', async (state) => {
  const nft = await createNft(state);
  expect((await put(nft, seller.auth, { name: 'B' })).status).toBe(409);
  expect((await put(nft, seller.auth, { bidPrice: 3 })).status).toBe(200);
  expect((await NFT.findById(nft._id)).name).toBe('A');
});

it('409 bila mint dimulai saat metadata sedang diterbitkan', async () => {
  const nft = await createNft();
  publishMetadata.mockImplementation(async () => {
    await NFT.updateOne({ _id: nft._id }, { mintingAt: new Date() });
    return 'new';
  });
  expect((await put(nft, seller.auth, { name: 'B' })).status).toBe(409);
  expect((await NFT.findById(nft._id)).metadataURL).toBe('old');
});

it('400 bila name kosong', async () => {
  expect((await put(await createNft(), seller.auth, { name: ' ' })).status).toBe(400);
});

it('bidPrice null mengosongkan harga', async () => {
  const nft = await createNft({ bidPrice: 1 });
  const res = await put(nft, seller.auth, { bidPrice: null });
  expect(res.status).toBe(200);
  expect(res.body.nftRecord.bidPrice).toBeNull();
});
