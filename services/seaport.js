const { randomBytes } = require('crypto');
const {
  BaseError, ContractFunctionRevertedError, HttpRequestError, LimitExceededRpcError, TimeoutError, hashStruct,
  hashTypedData, isAddressEqual, recoverAddress, zeroAddress, zeroHash,
} = require('viem');
const { config, publicClient, seaportAbi, collectionAbi, wethAbi } = require('../config/chain');

const ITEM = { NATIVE: 0, ERC20: 1, ERC721: 2 };
const MIN_DURATION = 60 * 60;
const MAX_DURATION = 180 * 24 * 60 * 60;
const MAX_PRICE = 10n ** 27n; // 1 miliar ETH; juga aman di Decimal128 (34 digit)
const VALIDATOR = '0x000000000000000000000000000000000000dEaD'; // pemanggil simulasi, bukan offerer
const SIGNATURE_GAS = 5_000_000n; // wallet kontrak tidak boleh membuat node bekerja tanpa batas

const EIP712_TYPES = {
  OrderComponents: [
    { name: 'offerer', type: 'address' },
    { name: 'zone', type: 'address' },
    { name: 'offer', type: 'OfferItem[]' },
    { name: 'consideration', type: 'ConsiderationItem[]' },
    { name: 'orderType', type: 'uint8' },
    { name: 'startTime', type: 'uint256' },
    { name: 'endTime', type: 'uint256' },
    { name: 'zoneHash', type: 'bytes32' },
    { name: 'salt', type: 'uint256' },
    { name: 'conduitKey', type: 'bytes32' },
    { name: 'counter', type: 'uint256' },
  ],
  OfferItem: [
    { name: 'itemType', type: 'uint8' },
    { name: 'token', type: 'address' },
    { name: 'identifierOrCriteria', type: 'uint256' },
    { name: 'startAmount', type: 'uint256' },
    { name: 'endAmount', type: 'uint256' },
  ],
  ConsiderationItem: [
    { name: 'itemType', type: 'uint8' },
    { name: 'token', type: 'address' },
    { name: 'identifierOrCriteria', type: 'uint256' },
    { name: 'startAmount', type: 'uint256' },
    { name: 'endAmount', type: 'uint256' },
    { name: 'recipient', type: 'address' },
  ],
};

class OrderError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = 'OrderError';
    this.code = code;
    this.status = status;
  }
}

// Tanpa blockNumber = blok terbaru.
const read = (address, abi, functionName, args, blockNumber) =>
  publicClient.readContract({ address, abi, functionName, args, blockNumber });

/** Blok terakhir yang sudah mendapat INDEXER_CONFIRMATIONS. */
async function confirmedBlock() {
  const head = await publicClient.getBlockNumber();
  return head > config.confirmations ? head - config.confirmations : 0n;
}

const isRevert = (err) =>
  err instanceof BaseError && Boolean(err.walk((e) => e instanceof ContractFunctionRevertedError));

// viem juga membungkus error internal node (-32603) sebagai revert, jadi cocokkan nama error kontraknya.
const isMissingToken = (err) =>
  err instanceof BaseError &&
  err.walk((e) => e instanceof ContractFunctionRevertedError)?.data?.errorName === 'ERC721NonexistentToken';

// null = token tidak ada. Error RPC tetap dilempar agar tidak disangka token hilang.
async function readToken(functionName, tokenId, blockNumber) {
  try {
    return await read(config.collection, collectionAbi, functionName, [BigInt(tokenId)], blockNumber);
  } catch (err) {
    if (isMissingToken(err)) return null;
    throw err;
  }
}
const readOwner = (tokenId, blockNumber) => readToken('ownerOf', tokenId, blockNumber);
const readTokenURI = (tokenId, blockNumber) => readToken('tokenURI', tokenId, blockNumber);

const item = (itemType, token, id, amount) => ({
  itemType,
  token,
  identifierOrCriteria: BigInt(id),
  startAmount: amount,
  endAmount: amount,
});

/** Satu-satunya tempat order dibentuk. Klien tidak pernah menentukan fee, royalti, atau penerima. */
async function buildOrder({ kind, offerer, tokenId, priceWei, startTime, endTime, salt }) {
  const price = BigInt(priceWei);
  const [royaltyReceiver, royalty] = await read(config.collection, collectionAbi, 'royaltyInfo', [BigInt(tokenId), price]);
  const counter = await read(config.seaport, seaportAbi, 'getCounter', [offerer]);
  const fee = (price * BigInt(config.feeBps)) / 10000n;
  if (fee > 0n && !config.feeRecipient) throw new Error('MARKETPLACE_FEE_RECIPIENT is not set');
  if (fee + royalty >= price) throw new OrderError('PRICE_TOO_LOW', 'Price does not cover fees');

  const payType = kind === 'listing' ? ITEM.NATIVE : ITEM.ERC20;
  const payToken = kind === 'listing' ? zeroAddress : config.weth;
  const pay = (amount, recipient) => ({ ...item(payType, payToken, 0, amount), recipient });
  const cuts = [
    ...(fee > 0n ? [pay(fee, config.feeRecipient)] : []),
    ...(royalty > 0n && royaltyReceiver !== zeroAddress ? [pay(royalty, royaltyReceiver)] : []),
  ];
  const cutTotal = cuts.reduce((sum, c) => sum + c.startAmount, 0n);
  const nft = item(ITEM.ERC721, config.collection, tokenId, 1n);

  const components = {
    offerer,
    zone: zeroAddress,
    offer: kind === 'listing' ? [nft] : [item(payType, payToken, 0, price)],
    consideration:
      kind === 'listing' ? [pay(price - cutTotal, offerer), ...cuts] : [{ ...nft, recipient: offerer }, ...cuts],
    orderType: 0, // FULL_OPEN
    startTime: BigInt(startTime),
    endTime: BigInt(endTime),
    zoneHash: zeroHash,
    salt: BigInt(salt),
    conduitKey: zeroHash,
    counter,
  };
  return { components, feeWei: fee, royaltyWei: cutTotal - fee, royaltyReceiver };
}

const newSalt = () => BigInt(`0x${randomBytes(32).toString('hex')}`).toString();

const typedData = (components) => ({
  domain: { name: 'Seaport', version: '1.6', chainId: config.chainId, verifyingContract: config.seaport },
  types: EIP712_TYPES,
  primaryType: 'OrderComponents',
  message: components,
});

const orderHash = (components) =>
  hashStruct({ types: EIP712_TYPES, primaryType: 'OrderComponents', data: components });

const toParameters = ({ counter, ...rest }) => ({
  ...rest,
  totalOriginalConsiderationItems: BigInt(rest.consideration.length),
});

const isRpcFailure = (err) =>
  !(err instanceof BaseError) ||
  Boolean(err.walk((e) => [HttpRequestError, TimeoutError, LimitExceededRpcError].some((type) => e instanceof type)));

/** Tanyakan langsung ke Seaport: aturan tanda tangannya sama persis dengan saat order dieksekusi. */
async function isSignatureValid(components, signature) {
  try {
    const { result } = await publicClient.simulateContract({
      address: config.seaport,
      abi: seaportAbi,
      functionName: 'validate',
      args: [[{ parameters: toParameters(components), signature }]],
      account: VALIDATOR,
      gas: SIGNATURE_GAS,
    });
    return result === true;
  } catch (err) {
    // Selain gangguan RPC, semua kegagalan berasal dari wallet itu sendiri, termasuk kehabisan gas. Kalau
    // dilempar, satu wallet kontrak yang jahat bisa menghentikan indexer.
    if (isRpcFailure(err)) throw err;
    return false;
  }
}

/**
 * Order yang sudah tersimpan: tanda tangan ECDSA milik offerer berlaku selamanya, jadi cukup dihitung
 * lokal. Wallet kontrak (EIP-1271) bisa berubah pikiran, jadi ditanyakan lagi ke chain.
 */
async function isSignatureStillValid({ offerer, components, signature }) {
  const signer = await recoverAddress({ hash: hashTypedData(typedData(components)), signature }).catch(() => null);
  return (signer !== null && isAddressEqual(signer, offerer)) || isSignatureValid(components, signature);
}

/** WETH yang saat ini bisa diambil Seaport dari wallet ini. */
async function readWethLimit(owner) {
  const [balance, allowance] = await Promise.all([
    read(config.weth, wethAbi, 'balanceOf', [owner]),
    read(config.weth, wethAbi, 'allowance', [owner, config.seaport]),
  ]);
  return balance < allowance ? balance : allowance;
}

/**
 * State order menurut chain, sekarang atau pada blok tertentu.
 * Return { status: 'active' | 'inactive' | 'filled' | 'cancelled', reason }.
 */
async function readOrderState({ kind, orderHash: hash, offerer, tokenId, priceWei, counter, blockNumber }) {
  const readAt = (...args) => read(...args, blockNumber);
  const [, isCancelled, totalFilled] = await readAt(config.seaport, seaportAbi, 'getOrderStatus', [hash]);
  if (isCancelled) return { status: 'cancelled', reason: null };
  if (totalFilled > 0n) return { status: 'filled', reason: null };

  const currentCounter = await readAt(config.seaport, seaportAbi, 'getCounter', [offerer]);
  if (currentCounter !== BigInt(counter)) return { status: 'cancelled', reason: 'COUNTER_CHANGED' };

  const inactive = (reason) => ({ status: 'inactive', reason });
  const owner = await readOwner(tokenId, blockNumber);
  if (!owner) return inactive('TOKEN_MISSING');

  if (kind === 'listing') {
    if (!isAddressEqual(owner, offerer)) return inactive('NOT_OWNER');
    const [approved, approvedForAll] = await Promise.all([
      readAt(config.collection, collectionAbi, 'getApproved', [BigInt(tokenId)]),
      readAt(config.collection, collectionAbi, 'isApprovedForAll', [offerer, config.seaport]),
    ]);
    if (!approvedForAll && !isAddressEqual(approved, config.seaport)) return inactive('NOT_APPROVED');
  } else {
    if (isAddressEqual(owner, offerer)) return inactive('ALREADY_OWNER');
    const [balance, allowance] = await Promise.all([
      readAt(config.weth, wethAbi, 'balanceOf', [offerer]),
      readAt(config.weth, wethAbi, 'allowance', [offerer, config.seaport]),
    ]);
    if (balance < BigInt(priceWei)) return inactive('INSUFFICIENT_WETH');
    if (allowance < BigInt(priceWei)) return inactive('NOT_APPROVED');
  }
  return { status: 'active', reason: null };
}

module.exports = {
  ITEM, EIP712_TYPES, MIN_DURATION, MAX_DURATION, MAX_PRICE, OrderError,
  buildOrder, newSalt, typedData, orderHash, toParameters, isSignatureValid, isSignatureStillValid, readOrderState, readWethLimit, readOwner, readTokenURI, confirmedBlock,
  isRevert,
};
