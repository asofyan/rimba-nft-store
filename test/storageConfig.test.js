const { spawnSync } = require('child_process');
const path = require('path');
const { assertStorageConfig } = require('../services/ipfs');
const { TEST_MONGO_URI } = require('./helpers/db');

const LOCAL = { PROJECT_URL: 'http://localhost:3000', RPC_URL: 'http://127.0.0.1:8545' };

it('disk lokal boleh hanya bila API dan chain sama-sama lokal', () => {
  expect(() => assertStorageConfig(LOCAL)).not.toThrow();
  expect(() => assertStorageConfig({ PROJECT_URL: LOCAL.PROJECT_URL })).not.toThrow();
});

it.each([
  ['PROJECT_URL publik', { ...LOCAL, PROJECT_URL: 'https://nft.example.com' }],
  ['PROJECT_URL kosong', { RPC_URL: LOCAL.RPC_URL }],
  ['chain publik', { ...LOCAL, RPC_URL: 'https://sepolia.base.org' }],
  ['production', { ...LOCAL, NODE_ENV: 'production' }],
])('%s wajib PINATA_JWT', (_, env) => {
  expect(() => assertStorageConfig(env)).toThrow('PINATA_JWT is required');
  expect(() => assertStorageConfig({ ...env, PINATA_JWT: 'jwt' })).not.toThrow();
});

it('server berhenti dengan pesan jelas', () => {
  const result = spawnSync(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env,
      PROJECT_URL: 'https://nft.example.com',
      PINATA_JWT: '',
      // Bila pengaman gagal, jangan sentuh port dan database dev.
      PORT: '0',
      MONGO_URI: TEST_MONGO_URI,
    },
    encoding: 'utf8',
    timeout: 20000,
  });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('Configuration error: PINATA_JWT is required');
}, 25000);
