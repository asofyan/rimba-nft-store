import { expect } from 'chai';
import { network } from 'hardhat';
import { resolveFeeRecipient } from '../lib/deployConfig.js';
import { deploySeaport } from '../lib/seaport.js';

const GANACHE = '0x90F8bf6A479f320ead074411a4B0e7944Ea8c9C1';
const HARDHAT = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';
const DEPLOYER = '0x1111111111111111111111111111111111111111';
const TREASURY = '0x2222222222222222222222222222222222222222';

describe('resolveFeeRecipient', () => {
  it('chain lokal: deployer menjadi penerima bila belum diisi', () => {
    expect(resolveFeeRecipient({ chainId: 1337n, deployer: GANACHE })).to.equal(GANACHE);
    expect(resolveFeeRecipient({ chainId: 1337n, deployer: GANACHE, configured: TREASURY })).to.equal(TREASURY);
  });

  it('jaringan publik: penerima wajib diisi dan tidak ditebak', () => {
    const base = { chainId: 84532n, deployer: DEPLOYER };
    expect(() => resolveFeeRecipient(base)).to.throw('MARKETPLACE_FEE_RECIPIENT');
    expect(() => resolveFeeRecipient({ ...base, configured: '0x1' })).to.throw('MARKETPLACE_FEE_RECIPIENT');
    expect(resolveFeeRecipient({ ...base, configured: TREASURY })).to.equal(TREASURY);
  });

  it('jaringan publik: DEPLOYER_PRIVATE_KEY wajib, dan akun pengembang ditolak', () => {
    const base = { chainId: 84532n, deployer: DEPLOYER, configured: TREASURY };
    expect(() => resolveFeeRecipient({ ...base, deployer: undefined })).to.throw('DEPLOYER_PRIVATE_KEY');
    for (const account of [GANACHE, HARDHAT, HARDHAT.toLowerCase()]) {
      expect(() => resolveFeeRecipient({ ...base, deployer: account })).to.throw('public development account');
      expect(() => resolveFeeRecipient({ ...base, configured: account })).to.throw('public development account');
    }
  });

  it('alamat nol ditolak di semua jaringan', () => {
    const configured = '0x0000000000000000000000000000000000000000';
    for (const chainId of [1337n, 84532n]) {
      expect(() => resolveFeeRecipient({ chainId, deployer: DEPLOYER, configured })).to.throw('zero address');
    }
  });
});

it('deploySeaport menolak chain selain 1337', async () => {
  const { ethers } = await network.create({ network: 'hardhat', override: { chainId: 84532 } });
  let error;
  await deploySeaport(ethers).catch((err) => (error = err));
  expect(error?.message).to.include('local-only');
});
