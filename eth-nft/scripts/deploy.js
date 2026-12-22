// Deploy kontrak marketplace. Pakai: npx hardhat run scripts/deploy.js --network local
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { network } from 'hardhat';
import { deploySeaport, SEAPORT } from '../lib/seaport.js';

const PUBLIC_WETH = { 84532n: '0x4200000000000000000000000000000000000006' };

const { ethers } = await network.create();
const { chainId } = await ethers.provider.getNetwork();

let weth = PUBLIC_WETH[chainId];
if (chainId === 1337n) {
  await deploySeaport(ethers);
  const contract = await ethers.deployContract('LocalWETH');
  await contract.waitForDeployment();
  weth = await contract.getAddress();
}
for (const address of [SEAPORT, weth]) {
  if (!address || (await ethers.provider.getCode(address)) === '0x') {
    throw new Error(`Required contract missing on chain ${chainId}: ${address}`);
  }
}

const collection = await ethers.deployContract('RimbaCollection');
await collection.waitForDeployment();
const { blockNumber } = await collection.deploymentTransaction().wait();

const values = {
  CHAIN_ID: chainId,
  COLLECTION_ADDRESS: await collection.getAddress(),
  WETH_ADDRESS: weth,
  INDEXER_START_BLOCK: blockNumber,
};
const envFile = process.env.ENV_FILE || fileURLToPath(new URL('../../.env', import.meta.url));
let env = fs.existsSync(envFile) ? fs.readFileSync(envFile, 'utf8') : '';
if (chainId === 1337n && !/^MARKETPLACE_FEE_RECIPIENT=0x/m.test(env)) {
  values.MARKETPLACE_FEE_RECIPIENT = (await ethers.getSigners())[0].address;
}
for (const [key, value] of Object.entries(values)) {
  const line = `${key}=${value}`;
  const pattern = new RegExp(`^${key}=.*$`, 'm');
  env = pattern.test(env) ? env.replace(pattern, line) : `${env.replace(/\n?$/, '\n')}${line}\n`;
  console.log(line);
}
fs.writeFileSync(envFile, env);
