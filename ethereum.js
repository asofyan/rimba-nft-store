const { formatEther, getAddress, isAddress } = require('viem');
const { config, publicClient, collectionAbi } = require('./config/chain');

function requireAddress(address) {
  if (!isAddress(address, { strict: false })) throw new Error(`Invalid Ethereum address: ${address}`);
  return getAddress(address.toLowerCase());
}

async function getBalance(address) {
  return formatEther(await publicClient.getBalance({ address: requireAddress(address) }));
}

// Return null jika kontrak belum dideploy / address tidak valid.
async function getNftCount(address) {
  try {
    const count = await publicClient.readContract({
      address: config.collection,
      abi: collectionAbi,
      functionName: 'balanceOf',
      args: [requireAddress(address)],
    });
    return Number(count);
  } catch {
    return null;
  }
}

module.exports = { getBalance, getNftCount };
