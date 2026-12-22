const { getBalance, getNftCount } = require('../ethereum');

const ADDRESS = '0x90F8bf6A479f320ead074411a4B0e7944Ea8c9C1';
const UPPERCASE = '0x90F8BF6A479F320EAD074411A4B0E7944EA8C9C1';

const realFetch = global.fetch;
let calls;
beforeEach(() => {
  calls = [];
});
afterEach(() => {
  global.fetch = realFetch;
});

function mockRpc(results) {
  global.fetch = jest.fn(async (url, init) => {
    const { id, method, params } = JSON.parse(init.body);
    calls.push({ method, params });
    return new Response(JSON.stringify({ jsonrpc: '2.0', id, result: results[method] }), {
      headers: { 'Content-Type': 'application/json' },
    });
  });
}

it('menerima alamat yang seluruhnya huruf besar', async () => {
  mockRpc({ eth_getBalance: '0xde0b6b3a7640000', eth_call: `0x${'3'.padStart(64, '0')}` });
  expect(await getBalance(UPPERCASE)).toBe('1');
  expect(calls[0].params[0].toLowerCase()).toBe(ADDRESS.toLowerCase());

  expect(await getNftCount(UPPERCASE)).toBe(3);
  expect(calls[1].params[0].to.toLowerCase()).toBe(process.env.COLLECTION_ADDRESS.toLowerCase());
});

it('menolak alamat tidak valid sebelum menghubungi chain', async () => {
  mockRpc({});
  await expect(getBalance('bukan-address')).rejects.toThrow('Invalid Ethereum address');
  expect(await getNftCount('bukan-address')).toBeNull();
  expect(calls).toEqual([]);
});

it('getNftCount null bila kontrak tidak ada', async () => {
  mockRpc({ eth_call: '0x' });
  expect(await getNftCount(ADDRESS)).toBeNull();
});

it('tidak lagi bergantung pada web3', () => {
  expect(require('../package.json').dependencies.web3).toBeUndefined();
});
