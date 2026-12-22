const TREASURY = '0x48320dcDDf05474BDEF8bDA9Cb848a1333d94a98';
const GANACHE = '0x90F8bf6A479f320ead074411a4B0e7944Ea8c9C1';
const HARDHAT = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';

function load(env) {
  const saved = { ...process.env };
  Object.assign(process.env, env);
  try {
    let loaded;
    jest.isolateModules(() => {
      loaded = require('../config/chain');
    });
    return loaded;
  } finally {
    Object.assign(process.env, saved);
  }
}
const check = (env) => () => load(env).assertChainConfig();

it('menyebut semua alamat yang belum diisi', () => {
  expect(check({})).not.toThrow();
  expect(check({ COLLECTION_ADDRESS: '', WETH_ADDRESS: '', MARKETPLACE_FEE_RECIPIENT: '' })).toThrow(
    'Missing COLLECTION_ADDRESS, WETH_ADDRESS, MARKETPLACE_FEE_RECIPIENT'
  );
  expect(check({ MARKETPLACE_FEE_RECIPIENT: '', MARKETPLACE_FEE_BPS: '0' })).not.toThrow();
});

it('akun pengembang hanya boleh menerima fee di chain lokal', () => {
  expect(check({ MARKETPLACE_FEE_RECIPIENT: GANACHE })).not.toThrow();
  for (const account of [GANACHE, HARDHAT]) {
    expect(check({ CHAIN_ID: '84532', MARKETPLACE_FEE_RECIPIENT: account })).toThrow('public development account');
  }
  expect(check({ CHAIN_ID: '84532', MARKETPLACE_FEE_RECIPIENT: TREASURY })).not.toThrow();
});

it.each(['-1', '1001', '2.5', 'x'])('MARKETPLACE_FEE_BPS=%s ditolak', (value) => {
  expect(() => load({ MARKETPLACE_FEE_BPS: value })).toThrow('MARKETPLACE_FEE_BPS');
});

it('penerima fee alamat nol ditolak', () => {
  const ZERO = '0x0000000000000000000000000000000000000000';
  expect(check({ MARKETPLACE_FEE_RECIPIENT: ZERO })).toThrow('MARKETPLACE_FEE_RECIPIENT must not be the zero address');
});

it('alamat kosong: pesan menyebut perintah untuk memperbaikinya', () => {
  expect(check({ COLLECTION_ADDRESS: '' })).toThrow('npx hardhat run scripts/deploy.js --network local');
});
