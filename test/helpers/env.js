// Dimuat Jest sebelum tiap suite. Nilai di sini mengalahkan .env, supaya hasil tes tidak
// bergantung pada konfigurasi lokal dan tidak pernah mengunggah ke Pinata.
Object.assign(process.env, {
  JWT_SECRET: 'test-secret',
  PROJECT_URL: 'http://localhost:3000',
  APP_URL: 'http://localhost:3001',
  PINATA_JWT: '',
  PINATA_GATEWAY: '',
  CHAIN_ID: '1337',
  RPC_URL: 'http://127.0.0.1:1', // tidak ada chain; suite *.chain.test.js menggantinya
  PUBLIC_RPC_URL: 'http://127.0.0.1:8545',
  COLLECTION_ADDRESS: '0xe78A0F7E598Cc8b0Bb87894B0F60dD2a88d6a8Ab',
  WETH_ADDRESS: '0x5b1869D9A4C187F2EAa108f3062412ecf0526b24',
  MARKETPLACE_FEE_RECIPIENT: '0x48320dcDDf05474BDEF8bDA9Cb848a1333d94a98',
  MARKETPLACE_FEE_BPS: '250',
  INDEXER_START_BLOCK: '0',
  INDEXER_CONFIRMATIONS: '0',
});
