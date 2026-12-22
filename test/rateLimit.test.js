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

it('route lain tidak ikut terbatas', async () => {
  expect((await request(app).get('/api/nfts/bukan-id')).status).toBe(400);
});
