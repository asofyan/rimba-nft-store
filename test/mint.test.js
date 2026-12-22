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

const ADDRESS = '0x90F8bf6A479f320ead074411a4B0e7944Ea8c9C1';
const URI = 'http://localhost:3000/metadata/test.json';

async function login(role) {
  const user = { username: `mint-${role}`, password: 'secret123', ethAddress: ADDRESS, role };
  await User.create(user);
  const res = await request(app).post('/login').send({ username: user.username, password: user.password });
  return `Bearer ${res.body.token}`;
}

beforeAll(() => mongoose.connect('mongodb://localhost:27017/rimba-nft-store-test'));
beforeEach(() => jest.clearAllMocks());
afterEach(async () => {
  await User.deleteMany({});
  await NFT.deleteMany({});
});
afterAll(() => mongoose.disconnect());

it('mint ke alamat user, menandai record, dan mengirim BigInt sebagai string', async () => {
  const auth = await login('Subscriber');
  const nft = await NFT.create({ name: 'A', metadataURL: URI });
  ethereum.mintNFT.mockResolvedValue({ transactionHash: '0xabc', gasUsed: 21000n });

  const res = await request(app).post('/api/nfts/mint').set('Authorization', auth).send({ metadataURI: URI });

  expect(res.status).toBe(201);
  expect(res.body.receipt).toEqual({ transactionHash: '0xabc', gasUsed: '21000' });
  expect(ethereum.mintNFT).toHaveBeenCalledWith(ADDRESS, URI);
  expect((await NFT.findById(nft._id)).minted).toBe(true);
});

it('mint gagal tidak menandai record', async () => {
  const auth = await login('Subscriber');
  const nft = await NFT.create({ name: 'A', metadataURL: URI });
  ethereum.mintNFT.mockRejectedValue(new Error('reverted'));

  const res = await request(app).post('/api/nfts/mint').set('Authorization', auth).send({ metadataURI: URI });

  expect(res.status).toBe(500);
  expect((await NFT.findById(nft._id)).minted).toBe(false);
});

it('Client tidak boleh mint', async () => {
  const auth = await login('Client');
  const res = await request(app).post('/api/nfts/mint').set('Authorization', auth).send({ metadataURI: URI });
  expect(res.status).toBe(403);
  expect(ethereum.mintNFT).not.toHaveBeenCalled();
});

it('PUT tanpa body tidak menyebabkan error server', async () => {
  const auth = await login('Subscriber');
  const nft = await NFT.create({ name: 'A' });
  expect((await request(app).put(`/api/nfts/${nft._id}`).set('Authorization', auth)).status).toBe(200);
  expect((await request(app).put('/api/users').set('Authorization', auth)).status).toBe(200);
});
