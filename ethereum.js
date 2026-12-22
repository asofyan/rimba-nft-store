require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { createPublicClient, createWalletClient, formatEther, http, isAddress } = require('viem');
const { privateKeyToAccount } = require('viem/accounts');

// Nama GANACHE_RPC_URL lama tetap didukung agar .env yang ada tidak rusak.
const RPC_URL = process.env.RPC_URL || process.env.GANACHE_RPC_URL || 'http://127.0.0.1:8545';
const ARTIFACT = path.resolve(__dirname, 'eth-nft/artifacts/contracts/NFT.sol/RimbaNFT.json');

const transport = http(RPC_URL);
const publicClient = createPublicClient({ transport });

// Dibaca saat pertama dipakai agar server tetap bisa start sebelum deploy.
let _contract = null;
function getContract() {
  if (_contract) return _contract;
  if (!fs.existsSync(ARTIFACT)) {
    throw new Error('Contract build not found. Run "npx hardhat compile" in eth-nft/ first.');
  }
  const address = process.env.CONTRACT_ADDRESS;
  if (!address) {
    throw new Error('CONTRACT_ADDRESS is not set in .env — deploy the contract first.');
  }
  _contract = { address, abi: JSON.parse(fs.readFileSync(ARTIFACT, 'utf8')).abi };
  return _contract;
}

function getAccount() {
  const key = process.env.PRIVATE_KEY;
  if (!key) throw new Error('PRIVATE_KEY is not set in .env');
  return privateKeyToAccount(key.startsWith('0x') ? key : `0x${key}`);
}

// Alamat yang seluruhnya huruf besar tidak membawa checksum dan sah, tapi ditolak viem.
// Return null jika alamat tidak valid.
function normalizeAddress(address) {
  const value = /^0x[0-9A-F]{40}$/.test(address) ? address.toLowerCase() : address;
  return isAddress(value) ? value : null;
}

function requireAddress(address) {
  const normalized = normalizeAddress(address);
  if (!normalized) throw new Error(`Invalid Ethereum address: ${address}`);
  return normalized;
}

async function getBalance(address) {
  return formatEther(await publicClient.getBalance({ address: requireAddress(address) }));
}

// Return null jika kontrak belum dideploy / address tidak valid.
async function getNftCount(address) {
  const owner = normalizeAddress(address);
  if (!owner) return null;
  try {
    const count = await publicClient.readContract({
      ...getContract(),
      functionName: 'balanceOf',
      args: [owner],
    });
    return Number(count);
  } catch {
    return null;
  }
}

async function mintNFT(toAddress, metadataURI) {
  try {
    const recipient = requireAddress(toAddress);
    const account = getAccount();
    const contract = getContract();
    // Tanpa ini, transaksi ke alamat kosong (chain baru di-restart) tetap "sukses".
    if (!(await publicClient.getCode({ address: contract.address }))) {
      throw new Error(`No contract deployed at ${contract.address} — run the deploy script.`);
    }
    const { request } = await publicClient.simulateContract({
      ...contract,
      functionName: 'mint',
      args: [recipient, metadataURI],
      account,
    });
    const wallet = createWalletClient({ account, transport });
    const hash = await wallet.writeContract({ ...request, chain: null });
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== 'success') throw new Error(`Mint transaction reverted: ${hash}`);
    return receipt;
  } catch (error) {
    console.error('Minting NFT failed:', error);
    throw error;
  }
}

module.exports = { getBalance, getNftCount, mintNFT };
