const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const requireWallet = require('../middleware/requireWallet');
const { toHttpUrl } = require('../services/ipfs');
const User = require('../models/User');
const NFT = require('../models/NFT');
const { clearDatabase, connectDatabase, disconnectDatabase } = require('./helpers/db');

const ADDRESS = '0x90F8bf6A479f320ead074411a4B0e7944Ea8c9C1';
const OTHER = '0xFFcf8FDEE72ac11b5c542428B35EEF5769C409f0';

beforeAll(connectDatabase);
afterEach(clearDatabase);
afterAll(disconnectDatabase);

describe('requireWallet', () => {
  const get = (user) => {
    const app = express();
    app.use((req, res, next) => {
      req.user = { id: user._id };
      next();
    });
    app.get('/', requireWallet, (req, res) => res.json({ wallet: req.account.walletAddress }));
    return request(app).get('/');
  };

  it('401 untuk akun nonaktif atau yang sudah tidak ada', async () => {
    const user = await User.create({
      username: 'inactive', ethAddress: ADDRESS, walletAddress: ADDRESS, isActive: false,
    });
    expect((await get(user)).status).toBe(401);
    expect((await get({ _id: new mongoose.Types.ObjectId() })).status).toBe(401);
  });

  it('403 WALLET_REQUIRED tanpa wallet, walau ethAddress terisi', async () => {
    const user = await User.create({ username: 'no-wallet', password: 'secret123', ethAddress: ADDRESS });
    const res = await get(user);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('WALLET_REQUIRED');
  });

  it('wallet dibaca dari database', async () => {
    const user = await User.create({ username: 'wallet', ethAddress: OTHER, walletAddress: ADDRESS });
    expect((await get(user)).body).toEqual({ wallet: ADDRESS });
  });
});

describe('User', () => {
  it('dua user tanpa walletAddress boleh ada bersamaan', async () => {
    await User.create({ username: 'one', password: 'secret123', ethAddress: ADDRESS });
    await User.create({ username: 'two', password: 'secret123', ethAddress: ADDRESS });
    expect(await User.countDocuments()).toBe(2);
  });

  it('walletAddress yang sama ditolak', async () => {
    await User.create({ username: 'one', ethAddress: ADDRESS, walletAddress: ADDRESS });
    await expect(
      User.create({ username: 'two', ethAddress: ADDRESS, walletAddress: ADDRESS })
    ).rejects.toMatchObject({ code: 11000 });
  });

  it('tanpa password dan tanpa wallet ditolak', async () => {
    await expect(User.create({ username: 'nobody', ethAddress: ADDRESS })).rejects.toThrow('Password is required');
  });
});

describe('NFT', () => {
  it('toHttpUrl mengubah ipfs:// dan membiarkan http', () => {
    expect(toHttpUrl('ipfs://cid/1.json')).toBe('https://gateway.pinata.cloud/ipfs/cid/1.json');
    expect(toHttpUrl('http://localhost:3000/uploads/a.png')).toBe('http://localhost:3000/uploads/a.png');
    expect(toHttpUrl(undefined)).toBeUndefined();
  });

  it('toPublic mengirim harga listing sebagai string desimal', async () => {
    const endTime = new Date(Date.now() + 60_000);
    const listing = { orderHash: '0x1', priceWei: '1000000000000000000000000000', endTime };
    const { _id } = await NFT.create({ name: 'A', image: 'ipfs://img', royaltyBps: 500, listing });
    expect((await NFT.findById(_id)).toPublic()).toMatchObject({
      image: 'https://gateway.pinata.cloud/ipfs/img', royaltyBps: 500, listing,
    });
  });

  it('CLEAR_MINT menghapus listing dan royalti', async () => {
    const { _id } = await NFT.create({
      name: 'A', minted: true, tokenId: '1', contractAddress: OTHER, owner: ADDRESS, royaltyBps: 500,
      listing: { orderHash: '0x1', priceWei: '1', endTime: new Date() },
    });
    await NFT.updateOne({ _id }, NFT.CLEAR_MINT);
    expect((await NFT.findById(_id)).toPublic()).toMatchObject({
      minted: false, tokenId: null, owner: null, royaltyBps: null, listing: null,
    });
  });
});
