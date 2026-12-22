require('dotenv').config();
const fs = require('fs');
const path = require('path');
const {
  createPublicClient,
  createWalletClient,
  encodeFunctionData,
  erc721Abi,
  formatEther,
  getAddress,
  http,
  isAddress,
  isAddressEqual,
  keccak256,
  parseEventLogs,
  zeroAddress,
} = require('viem');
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

// Data token diambil dari event Transfer 0x0 -> pemilik, bukan ditebak dari nextTokenId.
function parseMint(receipt, contractAddress) {
  const log = parseEventLogs({ abi: erc721Abi, eventName: 'Transfer', logs: receipt.logs }).find(
    (l) => isAddressEqual(l.address, contractAddress) && l.args.from === zeroAddress
  );
  if (!log) throw new Error(`No mint Transfer event in transaction ${receipt.transactionHash}`);
  return {
    tokenId: log.args.tokenId.toString(),
    contractAddress: getAddress(contractAddress),
    owner: getAddress(log.args.to),
  };
}

// Semua mint memakai satu akun. Kirim bergantian supaya nonce tidak bentrok.
let lastSend = Promise.resolve();
function sendInOrder(send) {
  const result = lastSend.then(send);
  lastSend = result.catch(() => {});
  return result;
}

// onHash(hash) dipanggil setelah transaksi ditandatangani dan SEBELUM dikirim. Jadi bila
// fungsi ini gagal tanpa pernah memanggil onHash, transaksi pasti belum terkirim.
async function mintNFT(toAddress, metadataURI, onHash) {
  try {
    const recipient = requireAddress(toAddress);
    const account = getAccount();
    const { address, abi } = getContract();
    // Tanpa ini, transaksi ke alamat kosong (chain baru di-restart) tetap "sukses".
    if (!(await publicClient.getCode({ address }))) {
      throw new Error(`No contract deployed at ${address} — run the deploy script.`);
    }
    const wallet = createWalletClient({ account, transport });
    const call = { address, abi, functionName: 'mint', args: [recipient, metadataURI] };

    const hash = await sendInOrder(async () => {
      await publicClient.simulateContract({ ...call, account });
      const tx = await wallet.prepareTransactionRequest({
        to: address,
        data: encodeFunctionData(call),
        chain: null,
      });
      const serializedTransaction = await wallet.signTransaction({ ...tx, chain: null });
      const signedHash = keccak256(serializedTransaction);
      await onHash(signedHash);
      await publicClient.sendRawTransaction({ serializedTransaction });
      return signedHash;
    });

    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== 'success') throw new Error(`Mint transaction reverted: ${hash}`);
    return { receipt, ...parseMint(receipt, address) };
  } catch (error) {
    console.error('Minting NFT failed:', error);
    throw error;
  }
}

// Semua token di sebuah kontrak RimbaNFT, atau null bila tidak ada kontrak di alamat itu.
// Hanya untuk script: satu putaran RPC per token. RimbaNFT tidak punya burn, jadi setiap
// ID di bawah nextTokenId pasti ada.
async function listTokens(contractAddress = getContract().address) {
  const address = getAddress(contractAddress);
  if (!(await publicClient.getCode({ address }))) return null;
  const read = (functionName, args = []) =>
    publicClient.readContract({ address, abi: getContract().abi, functionName, args });

  const tokens = [];
  const count = await read('nextTokenId');
  for (let id = 0n; id < count; id++) {
    const [uri, owner] = await Promise.all([read('tokenURI', [id]), read('ownerOf', [id])]);
    tokens.push({ tokenId: id.toString(), contractAddress: address, uri, owner: getAddress(owner) });
  }
  return tokens;
}

// true bila transaksi masih menunggu di node.
async function isPending(hash) {
  try {
    return (await publicClient.getTransaction({ hash })).blockNumber === null;
  } catch (error) {
    if (error.name === 'TransactionNotFoundError') return false;
    throw error;
  }
}

module.exports = { getBalance, getNftCount, mintNFT, parseMint, listTokens, isPending };
