require('dotenv').config();
const { createPublicClient, defineChain, getAddress, http, parseAbi, zeroAddress } = require('viem');
const { seaportAbi } = require('seaport-core/abi');
const { assertNotDevAccount } = require('./devAccounts');

const RPC_URL = process.env.RPC_URL || process.env.GANACHE_RPC_URL || 'http://127.0.0.1:8545';
const optionalAddress = (name) => (process.env[name] ? getAddress(process.env[name]) : null);

const config = {
  chainId: Number(process.env.CHAIN_ID || 1337),
  rpcUrl: RPC_URL,
  publicRpcUrl: process.env.PUBLIC_RPC_URL || 'http://127.0.0.1:8545',
  seaport: getAddress('0x0000000000000068F116a894984e2DB1123eB395'),
  collection: optionalAddress('COLLECTION_ADDRESS'),
  weth: optionalAddress('WETH_ADDRESS'),
  feeRecipient: optionalAddress('MARKETPLACE_FEE_RECIPIENT'),
  feeBps: Number(process.env.MARKETPLACE_FEE_BPS || 250),
  // Baca head dikurangi N blok; menghindari reorg pendek dan node RPC yang tertinggal.
  confirmations: BigInt(process.env.INDEXER_CONFIRMATIONS || 0),
  startBlock: BigInt(process.env.INDEXER_START_BLOCK || 0),
};
if (!Number.isInteger(config.feeBps) || config.feeBps < 0 || config.feeBps > 1000) {
  throw new Error('MARKETPLACE_FEE_BPS must be an integer between 0 and 1000');
}

/** Dipanggil server.js sebelum listen. Tes unit boleh memuat modul ini tanpa alamat kontrak. */
function assertChainConfig() {
  const missing = [];
  if (!config.collection) missing.push('COLLECTION_ADDRESS');
  if (!config.weth) missing.push('WETH_ADDRESS');
  if (config.feeBps > 0 && !config.feeRecipient) missing.push('MARKETPLACE_FEE_RECIPIENT');
  if (missing.length) {
    throw new Error(
      `Missing ${missing.join(', ')}. Start the chain, then write the addresses to .env with: ` +
        'cd eth-nft && npx hardhat run scripts/deploy.js --network local'
    );
  }
  if (config.feeBps > 0 && config.feeRecipient === zeroAddress) {
    throw new Error('MARKETPLACE_FEE_RECIPIENT must not be the zero address');
  }
  if (config.feeBps > 0) assertNotDevAccount(config.chainId, 'MARKETPLACE_FEE_RECIPIENT', config.feeRecipient);
}

const collectionAbi = parseAbi([
  'function balanceOf(address owner) view returns (uint256)',
  'function mint(string uri, uint96 royaltyBps) returns (uint256)',
  'function ownerOf(uint256 tokenId) view returns (address)',
  'function tokenURI(uint256 tokenId) view returns (string)',
  'function getApproved(uint256 tokenId) view returns (address)',
  'function isApprovedForAll(address owner, address operator) view returns (bool)',
  'function approve(address to, uint256 tokenId)',
  'function transferFrom(address from, address to, uint256 tokenId)',
  'function royaltyInfo(uint256 tokenId, uint256 salePrice) view returns (address, uint256)',
  'event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)',
  'event Minted(uint256 indexed tokenId, address indexed creator, string uri, uint96 royaltyBps)',
  'error ERC721NonexistentToken(uint256 tokenId)',
]);
const wethAbi = parseAbi([
  'function deposit() payable',
  'function approve(address spender, uint256 value) returns (bool)',
  'function balanceOf(address account) view returns (uint256)',
  'function allowance(address owner, address spender) view returns (uint256)',
]);

const chain = defineChain({
  id: config.chainId,
  name: config.chainId === 84532 ? 'Base Sepolia' : 'Rimba Local',
  nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: { default: { http: [RPC_URL] } },
});
// cacheTime 0: nomor blok yang di-cache viem membuat indexer dan validasi membaca state lama.
const publicClient = createPublicClient({ chain, transport: http(RPC_URL), cacheTime: 0 });

module.exports = { config, assertChainConfig, publicClient, seaportAbi, collectionAbi, wethAbi };
