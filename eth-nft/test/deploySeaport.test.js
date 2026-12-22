import { expect } from 'chai';
import { network } from 'hardhat';
import { deploySeaport, SEAPORT } from '../lib/seaport.js';

const { ethers } = await network.create('hardhat');

it('Seaport 1.6 terpasang di alamat kanonik dan aman dipanggil dua kali', async () => {
  expect(await deploySeaport(ethers)).to.equal(SEAPORT);
  const block = await ethers.provider.getBlockNumber();
  await deploySeaport(ethers);
  expect(await ethers.provider.getBlockNumber()).to.equal(block);

  const seaport = new ethers.Contract(SEAPORT, [
    'function information() view returns (string version, bytes32 domainSeparator, address conduitController)',
  ], ethers.provider);
  const { version, conduitController } = await seaport.information();
  expect(version).to.equal('1.6');
  expect(conduitController).to.equal('0x00000000F9490004C11Cef243f5400493c00Ad63');
  expect(ethers.dataLength(await ethers.provider.getCode(SEAPORT))).to.equal(23981);
});
