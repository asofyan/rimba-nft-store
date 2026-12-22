const { createWalletClient, http } = require('viem');
const { privateKeyToAccount } = require('viem/accounts');
const { toBasicOrder } = require('./basicOrder');

/** Transaksi dari sisi user. Panggil setelah startChain(). */
function createMarket(keys) {
  const { config, publicClient, collectionAbi, seaportAbi, wethAbi } = require('../../config/chain');
  const wallets = {};
  const address = {};
  for (const [name, key] of Object.entries(keys)) {
    const account = privateKeyToAccount(key);
    wallets[name] = createWalletClient({ account, chain: publicClient.chain, transport: http(config.rpcUrl) });
    address[name] = account.address;
  }

  // Simulasi dulu supaya kegagalan membawa nama error kontraknya.
  async function send(who, call) {
    const { request, result } = await publicClient.simulateContract({ ...call, account: wallets[who].account });
    const hash = await wallets[who].writeContract(request);
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== 'success') throw new Error(`Transaction reverted: ${hash}`);
    return { receipt, result };
  }
  const contract = (to, abi) => (who, functionName, args = [], value) =>
    send(who, { address: to, abi, functionName, args, value });
  const collection = contract(config.collection, collectionAbi);
  const weth = contract(config.weth, wethAbi);
  const seaport = contract(config.seaport, seaportAbi);

  return {
    wallets,
    address,
    collection,
    weth,
    seaport,
    mint: async (who, uri, royaltyBps = 500n) => (await collection(who, 'mint', [uri, royaltyBps])).result,
    approve: (who, tokenId, spender = config.seaport) => collection(who, 'approve', [spender, BigInt(tokenId)]),
    transfer: (from, to, tokenId) =>
      collection(from, 'transferFrom', [address[from], address[to], BigInt(tokenId)]),
    async fundWeth(who, amount) {
      await weth(who, 'deposit', [], BigInt(amount));
      await weth(who, 'approve', [config.seaport, BigInt(amount)]);
    },
    /** Beli listing atau terima offer. `order` = { components, signature }. */
    fulfill: (who, { components, signature }) => {
      const isListing = Number(components.offer[0].itemType) === 2;
      const value = isListing ? components.consideration.reduce((sum, c) => sum + BigInt(c.startAmount), 0n) : 0n;
      return seaport(who, 'fulfillBasicOrder', [toBasicOrder(components, signature)], value);
    },
  };
}

module.exports = { createMarket };
