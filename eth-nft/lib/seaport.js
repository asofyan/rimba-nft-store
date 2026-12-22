import fs from 'node:fs';

const deployment = JSON.parse(
  fs.readFileSync(new URL('../seaport/canonical-deployment.json', import.meta.url), 'utf8')
);
const KEYLESS_FACTORY = '0x7A0D94F55792C434d74a40883C6ed8545E406D12';
export const SEAPORT = '0x0000000000000068F116a894984e2DB1123eB395';

/** Pasang Seaport 1.6 di alamat kanoniknya. Idempoten. Hanya untuk chain lokal. */
export async function deploySeaport(ethers) {
  const { chainId } = await ethers.provider.getNetwork();
  if (chainId !== 1337n) throw new Error(`deploySeaport is local-only, got chainId ${chainId}`);
  const hasCode = async (address) => (await ethers.provider.getCode(address)) !== '0x';
  const [signer] = await ethers.getSigners();

  if (!(await hasCode(KEYLESS_FACTORY))) {
    await (await signer.sendTransaction({
      to: deployment.keylessDeployer,
      value: ethers.parseEther('0.01'),
    })).wait();
    await ethers.provider.send('eth_sendRawTransaction', [deployment.keylessRawTx]);
  }
  for (const { name, address, to, data } of deployment.transactions) {
    if (await hasCode(address)) continue;
    await (await signer.sendTransaction({ to, data })).wait();
    if (!(await hasCode(address))) throw new Error(`${name} missing at ${address}`);
  }
  return SEAPORT;
}
