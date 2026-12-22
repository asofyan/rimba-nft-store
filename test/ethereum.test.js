const ethereum = require('../ethereum');

it('menolak alamat tidak valid sebelum menghubungi chain', async () => {
  await expect(ethereum.getBalance('bukan-address')).rejects.toThrow('Invalid Ethereum address');
  await expect(ethereum.mintNFT('bukan-address', 'ipfs://a')).rejects.toThrow('Invalid Ethereum address');
  expect(await ethereum.getNftCount('bukan-address')).toBeNull();
});

it('tidak lagi bergantung pada web3', () => {
  expect(require('../package.json').dependencies.web3).toBeUndefined();
});
