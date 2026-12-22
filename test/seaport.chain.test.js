const { parseEther, zeroHash } = require('viem');
const { startChain } = require('./helpers/chain');
const { createMarket } = require('./helpers/market');

jest.setTimeout(90000);

let chain, market, seaport, config, publicClient, seaportAbi, wethAbi;
beforeAll(async () => {
  chain = await startChain();
  seaport = require('../services/seaport');
  ({ config, publicClient, seaportAbi, wethAbi } = require('../config/chain'));
  market = createMarket(chain.keys);
});
afterAll(() => chain?.stop());

const ETH = parseEther('1');
const now = () => Math.floor(Date.now() / 1000);

async function signOrder(who, kind, tokenId, priceWei, extra) {
  const built = await seaport.buildOrder({
    kind, offerer: market.address[who], tokenId, priceWei,
    startTime: now() - 60, endTime: now() + 3600, salt: seaport.newSalt(), ...extra,
  });
  const signature = await market.wallets[who].signTypedData(seaport.typedData(built.components));
  return { ...built, kind, tokenId, priceWei, signature, hash: seaport.orderHash(built.components) };
}

const readState = ({ kind, hash, tokenId, priceWei, components }) =>
  seaport.readOrderState({
    kind, orderHash: hash, tokenId, priceWei, offerer: components.offerer, counter: components.counter,
  });

const ethBalances = (...names) =>
  Promise.all(names.map((name) => publicClient.getBalance({ address: market.address[name] ?? name })));
const wethBalance = (address) =>
  publicClient.readContract({ address: config.weth, abi: wethAbi, functionName: 'balanceOf', args: [address] });

it('listing: fee, royalti, dan penjual dibayar tepat; NFT pindah; order terisi', async () => {
  const tokenId = await market.mint('seller', 'ipfs://a', 500n);
  // Dijual kembali oleh pihak lain, supaya royalti kreator terpisah dari hasil penjual.
  await market.transfer('seller', 'bidder', tokenId);
  const order = await signOrder('bidder', 'listing', tokenId, ETH);

  const chainHash = await publicClient.readContract({
    address: config.seaport, abi: seaportAbi, functionName: 'getOrderHash', args: [order.components],
  });
  expect(chainHash).toBe(order.hash);
  expect(await seaport.isSignatureValid(order.components, order.signature)).toBe(true);

  expect(await readState(order)).toEqual({ status: 'inactive', reason: 'NOT_APPROVED' });
  await market.approve('bidder', tokenId);
  expect(await readState(order)).toEqual({ status: 'active', reason: null });

  const parties = [config.feeRecipient, 'seller', 'bidder'];
  const before = await ethBalances(...parties);
  await market.fulfill('buyer', order);
  const after = await ethBalances(...parties);
  expect(after.map((amount, i) => amount - before[i])).toEqual([
    parseEther('0.025'), parseEther('0.05'), parseEther('0.925'),
  ]);

  expect(await seaport.readOwner(tokenId)).toBe(market.address.buyer);
  expect((await readState(order)).status).toBe('filled');
  await expect(market.fulfill('buyer', order)).rejects.toThrow('OrderPartiallyFilled');
});

it('tanda tangan orang lain, kosong, atau order yang diubah ditolak', async () => {
  const tokenId = await market.mint('seller', 'ipfs://b');
  const { components, signature } = await signOrder('seller', 'listing', tokenId, ETH);
  const forged = await market.wallets.buyer.signTypedData(seaport.typedData(components));
  const [payment, ...cuts] = components.consideration;
  const cheaper = { ...components, consideration: [{ ...payment, startAmount: 1n, endAmount: 1n }, ...cuts] };

  expect(await seaport.isSignatureValid(components, forged)).toBe(false);
  expect(await seaport.isSignatureValid(cheaper, signature)).toBe(false);
  expect(await seaport.isSignatureValid(components, '0x')).toBe(false);
  expect(await seaport.isSignatureValid(components, `0x${'00'.repeat(65)}`)).toBe(false);
});

it('order yang dibatalkan dan kenaikan counter terdeteksi', async () => {
  const tokenId = await market.mint('seller', 'ipfs://c');
  await market.approve('seller', tokenId);
  const cancelled = await signOrder('seller', 'listing', tokenId, ETH);
  await market.seaport('seller', 'cancel', [[cancelled.components]]);
  expect(await readState(cancelled)).toEqual({ status: 'cancelled', reason: null });
  await expect(market.fulfill('buyer', cancelled)).rejects.toThrow('OrderIsCancelled');

  const outdated = await signOrder('seller', 'listing', tokenId, ETH);
  await market.seaport('seller', 'incrementCounter');
  expect(await seaport.isSignatureValid(outdated.components, outdated.signature)).toBe(false);
  expect(await readState(outdated)).toEqual({ status: 'cancelled', reason: 'COUNTER_CHANGED' });
});

it('listing lama hidup lagi saat token kembali dan disetujui ulang', async () => {
  const tokenId = await market.mint('seller', 'ipfs://d');
  const cheap = await signOrder('seller', 'listing', tokenId, parseEther('0.1'));
  await market.approve('seller', tokenId);
  await market.transfer('seller', 'buyer', tokenId);
  expect(await readState(cheap)).toEqual({ status: 'inactive', reason: 'NOT_OWNER' });
  await market.transfer('buyer', 'seller', tokenId);
  expect(await readState(cheap)).toEqual({ status: 'inactive', reason: 'NOT_APPROVED' });
  await market.approve('seller', tokenId);
  expect((await readState(cheap)).status).toBe('active');
});

it('offer WETH: penjual hanya perlu approve NFT', async () => {
  const price = 2n * ETH;
  const tokenId = await market.mint('seller', 'ipfs://e', 500n);
  await market.transfer('seller', 'buyer', tokenId);
  const offer = await signOrder('bidder', 'offer', tokenId, price);

  expect(await readState(offer)).toEqual({ status: 'inactive', reason: 'INSUFFICIENT_WETH' });
  await market.weth('bidder', 'deposit', [], price);
  expect(await readState(offer)).toEqual({ status: 'inactive', reason: 'NOT_APPROVED' });
  await market.weth('bidder', 'approve', [config.seaport, price]);
  expect((await readState(offer)).status).toBe('active');

  await market.approve('buyer', tokenId);
  // fulfillOrder menarik fee dari WETH penjual, jadi gagal tanpa approval WETH.
  const standard = { parameters: seaport.toParameters(offer.components), signature: offer.signature };
  await expect(market.seaport('buyer', 'fulfillOrder', [standard, zeroHash])).rejects.toThrow();

  await market.fulfill('buyer', offer);
  expect(await wethBalance(config.feeRecipient)).toBe(parseEther('0.05'));
  expect(await wethBalance(market.address.seller)).toBe(parseEther('0.1'));
  expect(await wethBalance(market.address.buyer)).toBe(parseEther('1.85'));
  expect(await wethBalance(market.address.bidder)).toBe(0n);
  expect(await seaport.readOwner(tokenId)).toBe(market.address.bidder);
  expect((await readState(offer)).status).toBe('filled');
});

it('offer untuk token milik sendiri atau token yang tidak ada', async () => {
  const tokenId = await market.mint('seller', 'ipfs://f');
  expect(await readState(await signOrder('seller', 'offer', tokenId, 1000n))).toEqual({
    status: 'inactive', reason: 'ALREADY_OWNER',
  });
  expect(await seaport.readOwner(999999n)).toBeNull();
  expect(await readState(await signOrder('bidder', 'offer', 999999n, 1000n))).toEqual({
    status: 'inactive', reason: 'TOKEN_MISSING',
  });
});

it('order kedaluwarsa ditolak saat dieksekusi, bukan oleh Seaport.validate', async () => {
  const tokenId = await market.mint('seller', 'ipfs://g', 0n);
  await market.approve('seller', tokenId);
  const expired = await signOrder('seller', 'listing', tokenId, 1000n, { startTime: now() - 100, endTime: now() - 10 });
  await expect(market.fulfill('buyer', expired)).rejects.toThrow('InvalidTime');
  // Inilah alasan route order memeriksa batas waktu sendiri.
  expect(await seaport.isSignatureValid(expired.components, expired.signature)).toBe(true);
});

it('royalti 0: hanya penjual dan fee', async () => {
  const tokenId = await market.mint('seller', 'ipfs://h', 0n);
  await market.approve('seller', tokenId);
  const order = await signOrder('seller', 'listing', tokenId, ETH);
  expect(order.components.consideration.map(({ startAmount, recipient }) => [startAmount, recipient])).toEqual([
    [parseEther('0.975'), market.address.seller],
    [parseEther('0.025'), config.feeRecipient],
  ]);
  expect(order.royaltyWei).toBe(0n);
  await market.fulfill('buyer', order);
  expect(await seaport.readOwner(tokenId)).toBe(market.address.buyer);
});

it('harga 1 wei: fee dan royalti dibulatkan ke 0 dan tidak ikut dimasukkan', async () => {
  const tokenId = await market.mint('seller', 'ipfs://i', 1000n);
  await market.approve('seller', tokenId);
  const order = await signOrder('seller', 'listing', tokenId, 1n);
  expect(order).toMatchObject({ feeWei: 0n, royaltyWei: 0n });
  expect(order.components.consideration).toHaveLength(1);
  await market.fulfill('buyer', order);
  expect((await readState(order)).status).toBe('filled');
});
