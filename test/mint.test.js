jest.mock('../ethereum', () => ({
  getBalance: jest.fn(),
  getNftCount: jest.fn(),
  mintNFT: jest.fn(),
}));

const request = require('supertest');
const mongoose = require('mongoose');
const app = require('../app');
const ethereum = require('../ethereum');
const User = require('../models/User');
const NFT = require('../models/NFT');
const { TEST_MONGO_URI } = require('./helpers/db');

const SELLER_ADDRESS = '0x90F8bf6A479f320ead074411a4B0e7944Ea8c9C1';
const ADMIN_ADDRESS = '0x48320dcDDf05474BDEF8bDA9Cb848a1333d94a98';
const CONTRACT = '0xe78A0F7E598Cc8b0Bb87894B0F60dD2a88d6a8Ab';
const URI = 'http://localhost:3000/metadata/test.json';
const MINTED = {
  receipt: { transactionHash: '0xabc', gasUsed: 21000n },
  tokenId: '0',
  contractAddress: CONTRACT,
  owner: SELLER_ADDRESS,
};

async function login(role, username = `mint-${role}`, ethAddress = SELLER_ADDRESS) {
  const user = await User.create({ username, password: 'secret123', ethAddress, role });
  const res = await request(app).post('/login').send({ username, password: 'secret123' });
  return { id: user._id, auth: `Bearer ${res.body.token}` };
}

const mint = (nft, auth) => request(app).post(`/api/nfts/${nft._id}/mint`).set('Authorization', auth);

beforeAll(async () => {
  await mongoose.connect(TEST_MONGO_URI);
  await NFT.init(); // index unik harus siap
});
beforeEach(() => jest.resetAllMocks());
afterEach(async () => {
  await User.deleteMany({});
  await NFT.deleteMany({});
});
afterAll(() => mongoose.disconnect());

it('menyimpan data token dan mengirim BigInt sebagai string', async () => {
  const seller = await login('Subscriber');
  const nft = await NFT.create({ name: 'A', metadataURL: URI, uploadedBy: seller.id });
  ethereum.mintNFT.mockResolvedValue(MINTED);

  const res = await mint(nft, seller.auth);

  expect(res.status).toBe(201);
  expect(res.body.receipt).toEqual({ transactionHash: '0xabc', gasUsed: '21000' });
  expect(res.body.nftRecord).toMatchObject({
    minted: true,
    tokenId: '0',
    contractAddress: CONTRACT,
    owner: SELLER_ADDRESS,
    mintTxHash: '0xabc',
  });
  expect(ethereum.mintNFT).toHaveBeenCalledWith(SELLER_ADDRESS, URI, expect.any(Function));
  expect((await NFT.findById(nft._id)).mintingAt).toBeUndefined();
});

it('dua request bersamaan hanya menghasilkan satu mint', async () => {
  const seller = await login('Subscriber');
  const nft = await NFT.create({ name: 'A', metadataURL: URI, uploadedBy: seller.id });
  ethereum.mintNFT.mockImplementation(async () => {
    await new Promise((resolve) => setTimeout(resolve, 100));
    return MINTED;
  });

  const results = await Promise.all([mint(nft, seller.auth), mint(nft, seller.auth)]);

  expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
  expect(ethereum.mintNFT).toHaveBeenCalledTimes(1);
  expect((await mint(nft, seller.auth)).status).toBe(409); // sudah minted
});

it('gagal sebelum transaksi dikirim: boleh dicoba lagi', async () => {
  const seller = await login('Subscriber');
  const nft = await NFT.create({ name: 'A', metadataURL: URI, uploadedBy: seller.id });
  ethereum.mintNFT.mockRejectedValueOnce(new Error('reverted')).mockResolvedValueOnce(MINTED);

  expect((await mint(nft, seller.auth)).status).toBe(500);
  expect((await NFT.findById(nft._id)).minted).toBe(false);
  expect((await mint(nft, seller.auth)).status).toBe(201);
});

it('gagal setelah transaksi ditandatangani: tetap terkunci', async () => {
  const seller = await login('Subscriber');
  const nft = await NFT.create({ name: 'A', metadataURL: URI, uploadedBy: seller.id });
  ethereum.mintNFT.mockImplementation(async (to, uri, onHash) => {
    await onHash('0xabc');
    throw new Error('timeout');
  });

  expect((await mint(nft, seller.auth)).status).toBe(500);
  expect((await mint(nft, seller.auth)).status).toBe(409);
  expect(ethereum.mintNFT).toHaveBeenCalledTimes(1);
  expect((await NFT.findById(nft._id)).mintTxHash).toBe('0xabc');
});

it('token lama dengan ID yang sama (chain di-reset) dilepas', async () => {
  const seller = await login('Subscriber');
  const { receipt, ...token } = MINTED;
  const stale = await NFT.create({ name: 'Lama', uploadedBy: seller.id, minted: true, ...token });
  const nft = await NFT.create({ name: 'Baru', metadataURL: URI, uploadedBy: seller.id });
  ethereum.mintNFT.mockResolvedValue(MINTED);

  expect((await mint(nft, seller.auth)).status).toBe(201);
  expect((await NFT.findById(stale._id)).toPublic()).toMatchObject({ minted: false, tokenId: null, owner: null });
});

it('hanya uploader atau SuperAdmin; token selalu ke alamat uploader', async () => {
  const seller = await login('Subscriber');
  const other = await login('Subscriber', 'mint-other');
  const client = await login('Client');
  const admin = await login('SuperAdmin', 'mint-admin', ADMIN_ADDRESS);
  const nft = await NFT.create({ name: 'A', metadataURL: URI, uploadedBy: seller.id });
  const legacy = await NFT.create({ name: 'Tanpa uploader', metadataURL: URI });
  ethereum.mintNFT.mockResolvedValue(MINTED);

  expect((await mint(nft, other.auth)).status).toBe(403);
  expect((await mint(nft, client.auth)).status).toBe(403);
  expect((await mint(legacy, seller.auth)).status).toBe(403);
  expect(ethereum.mintNFT).not.toHaveBeenCalled();

  expect((await mint(nft, admin.auth)).status).toBe(201);
  expect(ethereum.mintNFT.mock.calls[0][0]).toBe(SELLER_ADDRESS);
});

it('404 bila NFT tidak ada', async () => {
  const seller = await login('Subscriber');
  expect((await mint({ _id: new mongoose.Types.ObjectId() }, seller.auth)).status).toBe(404);
});

it('PUT tanpa body tidak menyebabkan error server', async () => {
  const seller = await login('Subscriber');
  const nft = await NFT.create({ name: 'A', uploadedBy: seller.id });
  expect((await request(app).put(`/api/nfts/${nft._id}`).set('Authorization', seller.auth)).status).toBe(200);
  expect((await request(app).put('/api/users').set('Authorization', seller.auth)).status).toBe(200);
});
