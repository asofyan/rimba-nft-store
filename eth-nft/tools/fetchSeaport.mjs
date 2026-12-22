// Sekali jalan: ambil transaksi deploy kanonik Seaport 1.6 dari dokumen resmi OpenSea, periksa, simpan.
// Hasilnya di-commit, jadi deploy lokal tidak butuh internet. Pakai: node eth-nft/tools/fetchSeaport.mjs
import fs from 'node:fs';
import { decodeAbiParameters, getCreate2Address, keccak256 } from 'viem';

const COMMIT = '14fbd434cc61c78e3c8843962cfa021c212f12cd';
const URL_ = `https://raw.githubusercontent.com/ProjectOpenSea/seaport/${COMMIT}/docs/Deploying.md`;
const FACTORY = '0x0000000000FFe8B47B3e2130213B802212439497';
const TARGETS = [
  { name: 'InefficientImmutableCreate2Factory', address: '0xcfA3A7637547094fF06246817a35B8333C315196' },
  { name: 'ImmutableCreate2Factory', address: FACTORY },
  { name: 'ConduitController', address: '0x00000000F9490004C11Cef243f5400493c00Ad63' },
  { name: 'Seaport', address: '0x0000000000000068F116a894984e2DB1123eB395' },
];

const text = await (await fetch(URL_)).text();
const keylessRawTx = text.match(/cast publish [^\n]*?(0x[0-9a-f]{100,})/)[1];
const sends = [...text.matchAll(/cast send [^\n]*? (0x[0-9a-fA-F]{40}) (0x[0-9a-fA-F]+)/g)];
if (sends.length !== TARGETS.length) throw new Error(`Expected 4 transactions, found ${sends.length}`);
const transactions = TARGETS.map((target, i) => ({ ...target, to: sends[i][1], data: sends[i][2] }));

// Alamat CREATE2 adalah hash dari init code, jadi alamat yang cocok membuktikan bytecode-nya asli.
for (const { name, address, data } of transactions.slice(2)) {
  const [salt, initCode] = decodeAbiParameters([{ type: 'bytes32' }, { type: 'bytes' }], `0x${data.slice(10)}`);
  const derived = getCreate2Address({ from: FACTORY, salt, bytecodeHash: keccak256(initCode) });
  if (derived !== address) throw new Error(`${name}: init code gives ${derived}, expected ${address}`);
  console.log(`ok ${name} ${derived}`);
}
const out = new URL('../seaport/canonical-deployment.json', import.meta.url);
fs.mkdirSync(new URL('.', out), { recursive: true });
const keylessDeployer = '0x4c8D290a1B368ac4728d83a9e8321fC3af2b39b1';
fs.writeFileSync(out, `${JSON.stringify({ source: URL_, keylessDeployer, keylessRawTx, transactions }, null, 2)}\n`);
