const request = require('supertest');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const { generatePrivateKey, privateKeyToAccount } = require('viem/accounts');
const { parseSiweMessage } = require('viem/siwe');
const app = require('../app');
const { createChallenge, verifyChallenge } = require('../services/siwe');
const { issueToken } = require('../services/session');
const SiweChallenge = require('../models/SiweChallenge');
const User = require('../models/User');
const { clearDatabase, connectDatabase, disconnectDatabase } = require('./helpers/db');

// RPC_URL di helpers/env.js tidak menuju chain mana pun: login wallet biasa tidak boleh butuh RPC.
const newWallet = () => privateKeyToAccount(generatePrivateKey());
const wallet = newWallet();

beforeAll(connectDatabase);
afterEach(clearDatabase);
afterAll(disconnectDatabase);

describe('challenge', () => {
  it('pesan dibuat server: domain, chain, dan masa berlaku 5 menit', async () => {
    const { message } = await createChallenge(wallet.address.toLowerCase());
    const parsed = parseSiweMessage(message);
    expect(parsed).toMatchObject({
      domain: 'localhost:3001', uri: 'http://localhost:3001', address: wallet.address, chainId: 1337,
    });
    expect(parsed.expirationTime - parsed.issuedAt).toBe(5 * 60 * 1000);
  });

  it('nonce hanya bisa dipakai sekali', async () => {
    const { nonce, message } = await createChallenge(wallet.address.toLowerCase());
    const signature = await wallet.signMessage({ message });
    expect(await verifyChallenge(nonce, signature)).toBe(wallet.address);
    expect(await verifyChallenge(nonce, signature)).toBeNull();
  });

  it('empat verifikasi bersamaan: hanya satu yang berhasil', async () => {
    const { nonce, message } = await createChallenge(wallet.address);
    const signature = await wallet.signMessage({ message });
    const results = await Promise.all([1, 2, 3, 4].map(() => verifyChallenge(nonce, signature)));
    expect(results.filter(Boolean)).toEqual([wallet.address]);
  });

  it('challenge kedaluwarsa ditolak', async () => {
    const { nonce, message } = await createChallenge(wallet.address);
    await SiweChallenge.updateOne({ nonce }, { expiresAt: new Date(0) });
    expect(await verifyChallenge(nonce, await wallet.signMessage({ message }))).toBeNull();
  });

  it('penanda tangan lain ditolak, dan nonce ikut hangus', async () => {
    const { nonce, message } = await createChallenge(wallet.address);
    expect(await verifyChallenge(nonce, await newWallet().signMessage({ message }))).toBeNull();
    expect(await verifyChallenge(nonce, await wallet.signMessage({ message }))).toBeNull();
  });

  it('challenge login dan link tidak bisa ditukar', async () => {
    const userId = new mongoose.Types.ObjectId();
    const login = await createChallenge(wallet.address);
    const link = await createChallenge(wallet.address, userId);
    const loginSignature = await wallet.signMessage(login);
    const linkSignature = await wallet.signMessage(link);

    expect(await verifyChallenge(login.nonce, loginSignature, userId)).toBeNull();
    expect(await verifyChallenge(link.nonce, linkSignature)).toBeNull();
    expect(await verifyChallenge(link.nonce, linkSignature, new mongoose.Types.ObjectId())).toBeNull();
    expect(await verifyChallenge(link.nonce, linkSignature, userId)).toBe(wallet.address);
  });
});

const post = (url, body, token) => {
  const req = request(app).post(url).send(body);
  return token ? req.set('Authorization', `Bearer ${token}`) : req;
};

async function signIn(account) {
  const { nonce, message } = (await post('/api/auth/siwe/challenge', { address: account.address })).body;
  return post('/api/auth/siwe/verify', { nonce, signature: await account.signMessage({ message }) });
}

const linkBody = async (account, token) => {
  const { nonce, message } = (await post('/api/auth/siwe/link/challenge', { address: account.address }, token)).body;
  return { nonce, signature: await account.signMessage({ message }) };
};
const link = async (account, token) => post('/api/auth/siwe/link', await linkBody(account, token), token);

async function register(username, ethAddress = wallet.address) {
  await post('/register', { username, password: 'secret123', ethAddress });
  return (await post('/login', { username, password: 'secret123' })).body.token;
}

describe('login', () => {
  it('login pertama membuat akun Subscriber; berikutnya memakai akun yang sama', async () => {
    const first = await signIn(wallet);
    expect(first.status).toBe(200);
    const payload = jwt.decode(first.body.token);
    expect(payload).toMatchObject({ role: 'Subscriber', walletAddress: wallet.address });
    expect(jwt.decode((await signIn(wallet)).body.token).id).toBe(payload.id);
    expect(await User.countDocuments()).toBe(1);
  });

  it('dua login pertama bersamaan memakai satu akun', async () => {
    const results = await Promise.all([signIn(wallet), signIn(wallet)]);
    expect(results.map((r) => r.status)).toEqual([200, 200]);
    expect(await User.countDocuments()).toBe(1);
  });

  it('ethAddress milik korban tidak memberi akses ke akun wallet-nya', async () => {
    await register('attacker', wallet.address);
    const { id } = jwt.decode((await signIn(wallet)).body.token);
    expect((await User.findById(id)).username).not.toBe('attacker');
  });

  it('login password ke akun wallet: 401, bukan 500', async () => {
    const { username } = jwt.decode((await signIn(wallet)).body.token);
    expect((await post('/login', { username, password: 'secret123' })).status).toBe(401);
  });

  it('akun nonaktif 401', async () => {
    await signIn(wallet);
    await User.updateOne({}, { isActive: false });
    expect((await signIn(wallet)).status).toBe(401);
  });

  it.each([
    [undefined], [{}], [{ nonce: { $ne: null }, signature: '0x00' }], [{ nonce: 'x', signature: ['0x00'] }],
  ])('verify dengan body %j: 401', async (body) => {
    await createChallenge(wallet.address);
    expect((await post('/api/auth/siwe/verify', body)).status).toBe(401);
    expect(await SiweChallenge.countDocuments()).toBe(1);
  });

  it.each([[undefined], [{ address: '0x1' }], [{ address: { $ne: null } }]])(
    'challenge dengan body %j: 400',
    async (body) => expect((await post('/api/auth/siwe/challenge', body)).status).toBe(400)
  );
});

describe('menautkan wallet', () => {
  it('wallet baru tertaut, dan token serta /api/me memuatnya', async () => {
    const token = await register('linker', wallet.address.toLowerCase());
    const me = (t) => request(app).get('/api/me').set('Authorization', `Bearer ${t}`);
    // Alamat selalu berformat checksum, walau diketik huruf kecil.
    expect((await me(token)).body).toMatchObject({ ethAddress: wallet.address, walletAddress: null });

    const other = newWallet();
    const res = await link(other, token);
    expect(res.status).toBe(200);
    expect(jwt.decode(res.body.token).walletAddress).toBe(other.address);
    expect((await me(res.body.token)).body).toEqual({
      id: jwt.decode(token).id, username: 'linker', role: 'Client',
      ethAddress: other.address, walletAddress: other.address,
    });
  });

  it('409 untuk wallet milik akun lain', async () => {
    await signIn(wallet);
    expect((await link(wallet, await register('linker'))).status).toBe(409);
  });

  it('409 untuk wallet kedua', async () => {
    const token = await register('linker');
    expect((await link(newWallet(), token)).status).toBe(200);
    expect((await link(newWallet(), token)).status).toBe(409);
  });

  it('dua akun menautkan wallet yang sama bersamaan: satu 200, satu 409', async () => {
    const tokens = [await register('one'), await register('two')];
    const bodies = [await linkBody(wallet, tokens[0]), await linkBody(wallet, tokens[1])];
    // Paksa keduanya lolos pemeriksaan awal, sehingga index unik yang menentukan.
    const exists = User.exists.bind(User);
    const spy = jest.spyOn(User, 'exists').mockImplementation((filter) =>
      filter.walletAddress ? Promise.resolve(null) : exists(filter)
    );
    try {
      const results = await Promise.all(tokens.map((t, i) => post('/api/auth/siwe/link', bodies[i], t)));
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    } finally {
      spy.mockRestore();
    }
    expect(await User.countDocuments({ walletAddress: wallet.address })).toBe(1);
  });

  it('401 tanpa token dan untuk akun nonaktif', async () => {
    expect((await post('/api/auth/siwe/link/challenge', { address: wallet.address })).status).toBe(401);
    expect((await post('/api/auth/siwe/link', {})).status).toBe(401);
    expect((await request(app).get('/api/me')).status).toBe(401);

    const user = await User.create({
      username: 'inactive', password: 'secret123', ethAddress: wallet.address, isActive: false,
    });
    const token = issueToken(user);
    expect((await link(wallet, token)).status).toBe(401);
    expect((await request(app).get('/api/me').set('Authorization', `Bearer ${token}`)).status).toBe(401);
  });
});
