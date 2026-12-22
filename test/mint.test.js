jest.mock('../services/metadata', () => ({ publishMetadata: jest.fn() }));

const request = require('supertest');
const mongoose = require('mongoose');
const app = require('../app');
const { publishMetadata } = require('../services/metadata');
const { issueToken } = require('../services/session');
const User = require('../models/User');
const NFT = require('../models/NFT');
const { clearDatabase, connectDatabase, disconnectDatabase } = require('./helpers/db');

const SELLER_ADDRESS = '0xFFcf8FDEE72ac11b5c542428B35EEF5769C409f0';
const ADMIN_ADDRESS = '0x22d491Bde2303f2f43325b2108D26f1eAbA1e32b';
const URI = 'ipfs://meta';

async function login(role, username, walletAddress) {
  const user = await User.create({ username, password: 'secret123', ethAddress: SELLER_ADDRESS, walletAddress, role });
  return { id: user._id, user, auth: `Bearer ${issueToken(user)}` };
}

const mint = (nft, auth) => request(app).post(`/api/nfts/${nft._id}/mint`).set('Authorization', auth);
const put = (nft, auth, body) => request(app).put(`/api/nfts/${nft._id}`).set('Authorization', auth).send(body);

let seller;
const createNft = (extra) =>
  NFT.create({
    name: 'A', description: 'D', image: 'ipfs://img', attributes: [], metadataURL: URI, uploadedBy: seller.id, ...extra,
  });

beforeAll(connectDatabase);
beforeEach(async () => {
  publishMetadata.mockReset().mockResolvedValue('ipfs://new');
  seller = await login('Subscriber', 'mint-seller', SELLER_ADDRESS);
});
afterEach(clearDatabase);
afterAll(disconnectDatabase);

it('uploader mendapat URI ipfs:// asli, dan klaim boleh diulang', async () => {
  const nft = await createNft();
  const res = await mint(nft, seller.auth);
  expect(res.status).toBe(200);
  expect(res.body).toEqual({ collection: process.env.COLLECTION_ADDRESS, tokenURI: URI });
  expect((await mint(nft, seller.auth)).status).toBe(200);

  // Bentuk ipfs:// hanya keluar lewat tokenURI; selain itu selalu http.
  expect((await request(app).get(`/api/nfts/${nft._id}`)).body).toMatchObject({
    minted: false,
    image: 'https://gateway.pinata.cloud/ipfs/img',
    metadataURL: 'https://gateway.pinata.cloud/ipfs/meta',
  });
});

it('403 WALLET_REQUIRED tanpa wallet tertaut', async () => {
  const other = await login('Subscriber', 'mint-no-wallet');
  const res = await mint(await createNft({ uploadedBy: other.id }), other.auth);
  expect(res.status).toBe(403);
  expect(res.body.code).toBe('WALLET_REQUIRED');
});

it('403 selain uploader, termasuk SuperAdmin, Client, dan NFT tanpa uploader', async () => {
  const admin = await login('SuperAdmin', 'mint-admin', ADMIN_ADDRESS);
  const client = await login('Client', 'mint-client', '0x90F8bf6A479f320ead074411a4B0e7944Ea8c9C1');
  const nft = await createNft();
  expect((await mint(nft, admin.auth)).status).toBe(403);
  expect((await mint(nft, client.auth)).status).toBe(403);
  expect((await mint(await createNft({ uploadedBy: undefined }), seller.auth)).status).toBe(403);
  expect((await NFT.findById(nft._id)).mintingAt).toBeUndefined();
});

it('metadata terkunci selama klaim dan terbuka lagi setelah 10 menit', async () => {
  const nft = await createNft();
  await mint(nft, seller.auth);
  expect((await put(nft, seller.auth, { name: 'B' })).status).toBe(409);
  expect((await put(nft, seller.auth, { bidPrice: 1 })).status).toBe(200);
  expect((await put(nft, seller.auth, { bidPrice: null })).body.nftRecord.bidPrice).toBeNull();

  const minutesAgo = (n) => new Date(Date.now() - n * 60_000);
  await NFT.updateOne({ _id: nft._id }, { mintingAt: minutesAgo(9) });
  expect((await put(nft, seller.auth, { name: 'B' })).status).toBe(409);
  await NFT.updateOne({ _id: nft._id }, { mintingAt: minutesAgo(11) });
  expect((await put(nft, seller.auth, { name: 'B' })).status).toBe(200);
  expect((await mint(nft, seller.auth)).body.tokenURI).toBe('ipfs://new');
});

it('409 bila sudah di-mint', async () => {
  expect((await mint(await createNft({ minted: true }), seller.auth)).status).toBe(409);
});

it('401 tanpa token atau bila akun dinonaktifkan', async () => {
  const nft = await createNft();
  expect((await request(app).post(`/api/nfts/${nft._id}/mint`)).status).toBe(401);
  await User.updateOne({ _id: seller.id }, { isActive: false });
  expect((await mint(nft, seller.auth)).status).toBe(401);
});

it('404 bila NFT tidak ada', async () => {
  expect((await mint({ _id: new mongoose.Types.ObjectId() }, seller.auth)).status).toBe(404);
});

it('PUT tanpa body tidak menyebabkan error server', async () => {
  const nft = await createNft();
  expect((await request(app).put(`/api/nfts/${nft._id}`).set('Authorization', seller.auth)).status).toBe(200);
  expect((await request(app).put('/api/users').set('Authorization', seller.auth)).status).toBe(200);
});
