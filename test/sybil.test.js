// Banyak akun baru dari satu IP tidak boleh melewati batas per user.
process.env.NODE_ENV = 'development'; // app.js mematikan batas request saat NODE_ENV=test
const mongoose = require('mongoose');
const request = require('supertest');
const { generatePrivateKey, privateKeyToAccount } = require('viem/accounts');
const app = require('../app');
const User = require('../models/User');
const { issueToken } = require('../services/session');
const { connectDatabase, disconnectDatabase } = require('./helpers/db');
const { signIn } = require('./helpers/login');

beforeAll(connectDatabase);
afterAll(disconnectDatabase);

it('akun wallet baru dibatasi 10 per jam per IP; akun lama tetap bisa masuk', async () => {
  const accounts = Array.from({ length: 11 }, () => privateKeyToAccount(generatePrivateKey()));
  for (const account of accounts.slice(0, 10)) await signIn(app, account);
  await expect(signIn(app, accounts[10])).rejects.toThrow('429');
  expect(await User.exists({ walletAddress: accounts[10].address })).toBeNull();
  await signIn(app, accounts[0]);
});

it('upload dibatasi 60 per IP walau akunnya berganti', async () => {
  const upload = () => {
    const token = issueToken({ _id: new mongoose.Types.ObjectId(), role: 'Subscriber' });
    return request(app).post('/api/nfts').set('Authorization', `Bearer ${token}`).field('name', '');
  };
  for (let i = 0; i < 60; i++) expect((await upload()).status).toBe(400);
  expect((await upload()).status).toBe(429);
});
