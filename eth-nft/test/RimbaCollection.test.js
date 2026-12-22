import { expect } from 'chai';
import { network } from 'hardhat';

const { ethers } = await network.create('hardhat');
const URI = 'ipfs://bafy-test';

describe('RimbaCollection', () => {
  let collection, creator, other;
  beforeEach(async () => {
    [creator, other] = await ethers.getSigners();
    collection = await ethers.deployContract('RimbaCollection');
  });

  it('siapa pun mint untuk dirinya sendiri, ID mulai dari 1', async () => {
    await expect(collection.connect(other).mint(URI, 500))
      .to.emit(collection, 'Minted').withArgs(1n, other.address, URI, 500n)
      .and.to.emit(collection, 'Transfer').withArgs(ethers.ZeroAddress, other.address, 1n);
    await collection.mint(URI, 0);
    expect(await collection.ownerOf(1)).to.equal(other.address);
    expect(await collection.ownerOf(2)).to.equal(creator.address);
    expect(await collection.tokenURI(1)).to.equal(URI);
  });

  it('royalti tetap milik kreator setelah token berpindah', async () => {
    await collection.mint(URI, 500);
    await collection.transferFrom(creator.address, other.address, 1);
    expect(await collection.royaltyInfo(1, 10000)).to.deep.equal([creator.address, 500n]);
  });

  it('batas royalti 10% dan URI wajib', async () => {
    await collection.mint(URI, 1000);
    await expect(collection.mint(URI, 1001)).to.be.revertedWithCustomError(collection, 'RoyaltyTooHigh').withArgs(1001n);
    await expect(collection.mint('', 0)).to.be.revertedWithCustomError(collection, 'EmptyURI');
    await collection.mint(URI, 0);
    expect(await collection.royaltyInfo(2, 10000)).to.deep.equal([ethers.ZeroAddress, 0n]);
  });

  it('mendukung ERC-165, ERC-721, metadata, dan EIP-2981', async () => {
    for (const id of ['0x01ffc9a7', '0x80ac58cd', '0x5b5e139f', '0x2a55205a']) {
      expect(await collection.supportsInterface(id)).to.equal(true);
    }
    expect(await collection.supportsInterface('0xffffffff')).to.equal(false);
  });

  it('mint berulang dari onERC721Received tetap menghasilkan ID, URI, dan royalti yang benar', async () => {
    const minter = await ethers.deployContract('ReentrantMinter', [await collection.getAddress()]);
    const address = await minter.getAddress();
    await expect(minter.start())
      .to.emit(collection, 'Minted').withArgs(1n, address, 'ipfs://outer', 500n)
      .and.to.emit(collection, 'Minted').withArgs(2n, address, 'ipfs://inner', 100n);

    expect(await collection.nextTokenId()).to.equal(3n);
    expect(await collection.balanceOf(address)).to.equal(2n);
    for (const [id, uri, royalty] of [[1, 'ipfs://outer', 500n], [2, 'ipfs://inner', 100n]]) {
      expect(await collection.ownerOf(id)).to.equal(address);
      expect(await collection.tokenURI(id)).to.equal(uri);
      expect(await collection.royaltyInfo(id, 10000)).to.deep.equal([address, royalty]);
    }
  });

  it('tidak punya fungsi admin', () => {
    const writes = collection.interface.fragments
      .filter((f) => f.type === 'function' && !['view', 'pure'].includes(f.stateMutability))
      .map((f) => f.name);
    expect(new Set(writes)).to.deep.equal(
      new Set(['approve', 'mint', 'safeTransferFrom', 'setApprovalForAll', 'transferFrom'])
    );
  });
});
