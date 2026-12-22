process.env.NODE_ENV = 'development'; // app.js mematikan batas request saat NODE_ENV=test
const request = require('supertest');
const app = require('../app');

// Input sengaja tidak valid: ditolak sebelum menyentuh database atau chain.
const hitUntilLimited = async (send, limit) => {
  for (let i = 0; i < limit; i++) expect((await send()).status).not.toBe(429);
  return send();
};

it('/api/auth dibatasi 60 request, dihitung bersama untuk semua route login wallet', async () => {
  const challenge = () => request(app).post('/api/auth/siwe/challenge').send({ address: 'x' });
  const res = await hitUntilLimited(challenge, 60);
  expect(res.status).toBe(429);
  expect(res.body).toEqual({ error: 'Too many attempts, please try again later' });
  expect((await request(app).post('/api/auth/siwe/verify').send({})).status).toBe(429);
});

it('/api/orders dibatasi 300 request', async () => {
  const res = await hitUntilLimited(() => request(app).get('/api/orders/bukan-hash'), 300);
  expect(res.status).toBe(429);
});

it('daftar order punya batas sendiri yang longgar', async () => {
  // Jatah 300 di atas sudah habis; daftar tetap terlayani (400 karena filter sengaja rusak).
  const res = await request(app).get('/api/orders?kind=x');
  expect(res.status).toBe(400);
  expect(res.headers['ratelimit-limit']).toBe('3000');
});

it('route lain tidak ikut terbatas', async () => {
  expect((await request(app).get('/api/nfts/bukan-id')).status).toBe(400);
});

describe('batas per user', () => {
  const mongoose = require('mongoose');
  const { issueToken } = require('../services/session');
  const newUser = () => `Bearer ${issueToken({ _id: new mongoose.Types.ObjectId(), role: 'Subscriber' })}`;

  it('upload dibatasi 30 request per user, bukan per IP', async () => {
    const upload = (auth) => request(app).post('/api/nfts').set('Authorization', auth).field('name', '');
    const alice = newUser();
    expect((await hitUntilLimited(() => upload(alice), 30)).status).toBe(429);
    expect((await upload(newUser())).status).toBe(400);
  });

  it('ganti password dibatasi 20 percobaan per user; ubah profil lain tidak', async () => {
    const put = (auth, body) => request(app).put('/api/users').set('Authorization', auth).send(body);
    const alice = newUser();
    expect((await hitUntilLimited(() => put(alice, { password: 'x' }), 20)).status).toBe(429);
    expect((await put(alice, { username: 'x' })).status).toBe(400);
  });
});
