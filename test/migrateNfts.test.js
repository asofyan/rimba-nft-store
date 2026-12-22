jest.mock('../ethereum', () => ({ listTokens: jest.fn(), isPending: jest.fn() }));

const mongoose = require('mongoose');
const ethereum = require('../ethereum');
const User = require('../models/User');
const NFT = require('../models/NFT');
const { migrate } = require('../scripts/migrateNfts');
const { TEST_MONGO_URI } = require('./helpers/db');

const CONTRACT = '0xe78A0F7E598Cc8b0Bb87894B0F60dD2a88d6a8Ab';
const OWNER = '0x90F8bf6A479f320ead074411a4B0e7944Ea8c9C1';
const token = (tokenId, uri) => ({ tokenId, contractAddress: CONTRACT, owner: OWNER, uri });
const run = (options) => migrate({ log: () => {}, ...options });
const reload = async (nft) => (await NFT.findById(nft._id)).toPublic();
const OLD = new Date(Date.now() - 60 * 60 * 1000);

let admin;
beforeAll(async () => {
  await mongoose.connect(TEST_MONGO_URI);
  await NFT.init();
});
beforeEach(async () => {
  jest.resetAllMocks();
  ethereum.listTokens.mockResolvedValue([]);
  ethereum.isPending.mockResolvedValue(false);
  admin = await User.create({ username: 'admin', password: 'secret123', ethAddress: OWNER, role: 'SuperAdmin' });
});
afterEach(async () => {
  await User.deleteMany({});
  await NFT.deleteMany({});
});
afterAll(() => mongoose.disconnect());

it('data lama: isi uploader dan reset flag minted basi; aman diulang', async () => {
  const nft = await NFT.create({ name: 'Lama', metadataURL: 'u1', minted: true });

  expect(await run({ dryRun: true })).toMatchObject({ total: 1, uploader: 1, reset: 1 });
  expect(await reload(nft)).toMatchObject({ minted: true, uploadedBy: null });

  expect(await run()).toMatchObject({ uploader: 1, reset: 1 });
  expect(await reload(nft)).toMatchObject({ minted: false, uploadedBy: admin._id });

  expect(await run()).toEqual({ total: 1, uploader: 0, synced: 0, reset: 0, skipped: 0 });
});

it('token yang masih ada dilengkapi dari chain', async () => {
  const nft = await NFT.create({ name: 'Ada', metadataURL: 'u1', minted: true, uploadedBy: admin._id });
  ethereum.listTokens.mockResolvedValue([token('0', 'x'), token('1', 'u1')]);

  expect(await run()).toMatchObject({ synced: 1, reset: 0 });
  expect(await reload(nft)).toMatchObject({ minted: true, tokenId: '1', contractAddress: CONTRACT, owner: OWNER });
  expect(await run()).toMatchObject({ synced: 0, reset: 0 });
});

it('tokenId sama tetapi URI beda (chain baru) di-reset sebelum dipakai record lain', async () => {
  const base = { uploadedBy: admin._id, minted: true };
  const fresh = await NFT.create({ ...base, name: 'Baru', metadataURL: 'u2' });
  const { uri, ...oldToken } = token('0', 'u1');
  const stale = await NFT.create({ ...base, name: 'Lama', metadataURL: 'u1', ...oldToken });
  ethereum.listTokens.mockResolvedValue([token('0', 'u2')]);

  expect(await run()).toMatchObject({ synced: 1, reset: 1 });
  expect(await reload(stale)).toMatchObject({ minted: false, tokenId: null });
  expect(await reload(fresh)).toMatchObject({ minted: true, tokenId: '0' });
});

it('mint macet: yang baru atau pending dilewati, sisanya dilepas', async () => {
  const base = { uploadedBy: admin._id };
  const recent = await NFT.create({ ...base, name: 'Baru', metadataURL: 'a', mintingAt: new Date() });
  const pending = await NFT.create({ ...base, name: 'Pending', metadataURL: 'b', mintingAt: OLD, mintTxHash: '0x1' });
  const lost = await NFT.create({ ...base, name: 'Hilang', metadataURL: 'c', mintingAt: OLD, mintTxHash: '0x2' });
  ethereum.isPending.mockImplementation(async (hash) => hash === '0x1');

  expect(await run()).toMatchObject({ skipped: 2, reset: 1 });
  expect((await NFT.findById(recent._id)).mintingAt).toBeDefined();
  expect((await NFT.findById(pending._id)).mintingAt).toBeDefined();
  expect((await NFT.findById(lost._id)).mintingAt).toBeUndefined();
});

it('tanpa kontrak atau tanpa admin: berhenti tanpa mengubah data', async () => {
  const nft = await NFT.create({ name: 'Lama', metadataURL: 'u1', minted: true });
  ethereum.listTokens.mockResolvedValueOnce(null);
  await expect(run()).rejects.toThrow('Tidak ada kontrak');
  await User.deleteMany({});
  await expect(run()).rejects.toThrow('tidak ditemukan');
  expect((await reload(nft)).minted).toBe(true);
});

it('URI yang sama: satu token hanya dipakai satu record', async () => {
  const base = { metadataURL: 'sama', uploadedBy: admin._id };
  const { uri, ...first } = token('0', 'sama');
  const belum = await NFT.create({ ...base, name: 'Belum' });
  const tanpaId = await NFT.create({ ...base, name: 'Tanpa ID', minted: true });
  const punyaId = await NFT.create({ ...base, name: 'Punya ID', minted: true, ...first });
  ethereum.listTokens.mockResolvedValue([token('0', 'sama'), token('1', 'sama')]);

  expect(await run()).toMatchObject({ synced: 1, reset: 0 });
  expect(await reload(belum)).toMatchObject({ minted: false, tokenId: null });
  expect(await reload(tanpaId)).toMatchObject({ minted: true, tokenId: '1' });
  expect(await reload(punyaId)).toMatchObject({ minted: true, tokenId: '0' });
});
