const ethereum = require('../ethereum');
const { encodeEventTopics, erc721Abi, zeroAddress } = require('viem');

it('menolak alamat tidak valid sebelum menghubungi chain', async () => {
  await expect(ethereum.getBalance('bukan-address')).rejects.toThrow('Invalid Ethereum address');
  await expect(ethereum.mintNFT('bukan-address', 'ipfs://a')).rejects.toThrow('Invalid Ethereum address');
  expect(await ethereum.getNftCount('bukan-address')).toBeNull();
});

it('tidak lagi bergantung pada web3', () => {
  expect(require('../package.json').dependencies.web3).toBeUndefined();
});

describe('dengan RPC tiruan', () => {
  const realFetch = global.fetch;
  const calls = [];

  function mockRpc(results) {
    calls.length = 0;
    global.fetch = jest.fn(async (url, init) => {
      const { id, method, params } = JSON.parse(init.body);
      calls.push({ method, params });
      return new Response(JSON.stringify({ jsonrpc: '2.0', id, result: results[method] }), {
        headers: { 'Content-Type': 'application/json' },
      });
    });
  }

  afterEach(() => {
    global.fetch = realFetch;
    jest.restoreAllMocks();
  });

  it('menerima alamat yang seluruhnya huruf besar', async () => {
    mockRpc({ eth_getBalance: '0xde0b6b3a7640000' });
    expect(await ethereum.getBalance('0x90F8BF6A479F320EAD074411A4B0E7944EA8C9C1')).toBe('1');
    expect(calls[0].params[0].toLowerCase()).toBe('0x90f8bf6a479f320ead074411a4b0e7944ea8c9c1');
  });

  it('menolak mint jika tidak ada kontrak di CONTRACT_ADDRESS', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const saved = { ...process.env };
    process.env.CONTRACT_ADDRESS = '0xe78A0F7E598Cc8b0Bb87894B0F60dD2a88d6a8Ab';
    process.env.PRIVATE_KEY = `0x${'11'.repeat(32)}`;
    mockRpc({ eth_getCode: '0x' });
    try {
      await expect(
        ethereum.mintNFT('0x90F8bf6A479f320ead074411a4B0e7944Ea8c9C1', 'ipfs://a')
      ).rejects.toThrow('No contract deployed');
      expect(calls.some((c) => c.method === 'eth_sendRawTransaction')).toBe(false);
    } finally {
      process.env = saved;
    }
  });
});

describe('parseMint', () => {
  const CONTRACT = '0xe78A0F7E598Cc8b0Bb87894B0F60dD2a88d6a8Ab';
  const OWNER = '0x90F8bf6A479f320ead074411a4B0e7944Ea8c9C1';
  const BIG_ID = 2n ** 200n;
  const transfer = (from, address = CONTRACT) => ({
    address: address.toLowerCase(),
    data: '0x',
    topics: encodeEventTopics({
      abi: erc721Abi,
      eventName: 'Transfer',
      args: { from, to: OWNER, tokenId: BIG_ID },
    }),
  });
  const receipt = (...logs) => ({ transactionHash: '0xabc', logs });

  it('membaca token dari event Transfer milik kontrak', () => {
    const logs = [transfer(zeroAddress, OWNER), transfer(zeroAddress)];
    expect(ethereum.parseMint(receipt(...logs), CONTRACT)).toEqual({
      tokenId: BIG_ID.toString(),
      contractAddress: CONTRACT,
      owner: OWNER,
    });
  });

  it('gagal bila tidak ada event mint', () => {
    expect(() => ethereum.parseMint(receipt(), CONTRACT)).toThrow('No mint Transfer event');
    expect(() => ethereum.parseMint(receipt(transfer(OWNER)), CONTRACT)).toThrow('No mint Transfer event');
  });
});
