const { spawnSync } = require('child_process');
const path = require('path');
const request = require('supertest');

/** Muat app baru dengan batas request menyala dan TRUST_PROXY tertentu. */
function loadApp(trustProxy) {
  let app;
  const saved = { ...process.env };
  Object.assign(process.env, { NODE_ENV: 'development', TRUST_PROXY: trustProxy });
  jest.isolateModules(() => {
    app = require('../app');
  });
  Object.assign(process.env, { NODE_ENV: saved.NODE_ENV, TRUST_PROXY: '' });
  return app;
}
const hit = (app, forwardedFor) =>
  request(app).post('/api/auth/siwe/challenge').set('X-Forwarded-For', forwardedFor).send({ address: 'x' });

it('default: X-Forwarded-For diabaikan, jadi tidak bisa dipakai menghindari batas', async () => {
  const log = jest.spyOn(console, 'error').mockImplementation(() => {}); // peringatan express-rate-limit
  const app = loadApp('');
  for (let i = 0; i < 60; i++) expect((await hit(app, `10.0.0.${i}`)).status).toBe(400);
  expect((await hit(app, '10.0.1.1')).status).toBe(429);
  log.mockRestore();
});

it('TRUST_PROXY=1: tiap klien di belakang satu proxy punya batas sendiri, dan IP palsu tidak dipercaya', async () => {
  const app = loadApp('1');
  // Proxy menambahkan IP asli di paling kanan; bagian kiri ditulis klien.
  for (let i = 0; i < 60; i++) expect((await hit(app, `1.2.3.${i}, 10.0.0.1`)).status).toBe(400);
  expect((await hit(app, '9.9.9.9, 10.0.0.1')).status).toBe(429);
  expect((await hit(app, '10.0.0.2')).status).toBe(400);
});

it.each(['true', '-1', '1.5', '11', '10.0.0.0/8'])('TRUST_PROXY=%s: server menolak start', (value) => {
  const result = spawnSync(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, TRUST_PROXY: value, PORT: '0', MONGO_URI: require('./helpers/db').TEST_MONGO_URI },
    encoding: 'utf8',
    timeout: 20000,
  });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('Configuration error: TRUST_PROXY must be');
}, 25000);
