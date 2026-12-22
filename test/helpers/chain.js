// Node Hardhat sekali pakai untuk tes integrasi. Port tidak boleh 8545: itu chain dev.
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORT = Number(process.env.TEST_CHAIN_PORT || 18602);
const RPC_URL = `http://127.0.0.1:${PORT}`;
const ROOT = path.resolve(__dirname, '../../eth-nft');
const HARDHAT = path.resolve(__dirname, '../../node_modules/.bin/hardhat');
// Akun uji publik (ganache -d #0..#3); sama dengan jaringan `node` di hardhat.config.js.
const KEYS = {
  deployer: '0x4f3edf983ac636a65a842ce7c78d9aa706d3b113bce9c46f30d7d21715b23b1d',
  seller: '0x6cbed15c793ce57650b9877cf6fa156fbef513c4e6134f022a85b1ffdd59b2a1',
  buyer: '0x6370fd033278c143179d81c5526140625662b8daa446c22ee2d73db3707e620c',
  bidder: '0x646f1ce2fdad0e6deeeb5c7e8e5543bdde65e86029e2fd9fc169899c440a7913',
};

async function rpc(method, params = []) {
  const res = await fetch(RPC_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const body = await res.json();
  if (body.error) throw new Error(body.error.message);
  return body.result;
}

/** Panggil SEBELUM me-require modul backend mana pun: config/chain.js membaca process.env saat dimuat. */
async function startChain() {
  if (await rpc('eth_chainId').catch(() => null)) throw new Error(`Port ${PORT} is already in use`);
  const node = spawn(HARDHAT, ['node', '--port', String(PORT)], { cwd: ROOT, stdio: 'ignore' });
  process.once('exit', () => node.kill()); // jangan tinggalkan node yatim bila beforeAll gagal
  for (let i = 0; !(await rpc('eth_chainId').catch(() => null)); i++) {
    if (i > 150 || node.exitCode !== null) throw new Error('Hardhat node did not start');
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  const envDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rimba-chain-'));
  const envFile = path.join(envDir, 'env');
  execFileSync(HARDHAT, ['run', 'scripts/deploy.js', '--network', 'local'], {
    cwd: ROOT,
    env: { ...process.env, RPC_URL, ENV_FILE: envFile },
    stdio: 'pipe',
  });
  Object.assign(process.env, require('dotenv').parse(fs.readFileSync(envFile)), {
    RPC_URL,
    MARKETPLACE_FEE_BPS: '250',
    MARKETPLACE_FEE_RECIPIENT: '0x48320dcDDf05474BDEF8bDA9Cb848a1333d94a98',
  });
  fs.rmSync(envDir, { recursive: true });
  return { rpc, keys: KEYS, stop: () => node.kill() };
}

module.exports = { startChain, KEYS, RPC_URL };
