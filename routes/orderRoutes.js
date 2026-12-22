const express = require('express');
const { authenticateToken } = require('../middleware/authenticateToken');
const requireWallet = require('../middleware/requireWallet');
const NFT = require('../models/NFT');
const Order = require('../models/Order');
const { MIN_DURATION, MAX_DURATION, MAX_PRICE, OrderError, buildOrder, newSalt, typedData } = require('../services/seaport');
const {
  assertNoConflict, assertTradeable, isUnsettled, refreshOrder, serializeOrders, submitOrder, toJson,
} = require('../services/orderStore');

const router = express.Router();
const nowSeconds = () => Math.floor(Date.now() / 1000);
const HASH = /^0x[0-9a-f]{64}$/;
const MAX_UINT256 = 2n ** 256n - 1n;
const SIGNING_SECONDS = 10 * 60; // jeda yang wajar antara prepare dan tanda tangan

const fail = (code, message) => {
  throw new OrderError(code, message);
};

async function parseTerms(body) {
  const { kind, nftId, priceWei } = body ?? {};
  if (kind !== 'listing' && kind !== 'offer') fail('BAD_KIND', 'kind must be listing or offer');
  if (typeof priceWei !== 'string' || !/^[1-9]\d{0,27}$/.test(priceWei) || BigInt(priceWei) > MAX_PRICE) {
    fail('BAD_PRICE', 'priceWei must be a positive integer string');
  }
  if (typeof nftId !== 'string' || !/^[0-9a-f]{24}$/.test(nftId)) fail('BAD_NFT', 'Invalid NFT ID');
  const nft = await NFT.findById(nftId);
  if (!nft) throw new OrderError('NFT_NOT_FOUND', 'NFT not found', 404);
  return { kind, nft, priceWei };
}

/**
 * @swagger
 * /api/orders/prepare:
 *   post:
 *     summary: Build an order for the user to sign
 *     description: >
 *       The server sets the fee, royalty and recipients. Sign typedData with eth_signTypedData_v4,
 *       then send the returned order plus the signature to POST /api/orders. Nothing is stored yet.
 *     tags:
 *       - Orders
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [kind, nftId, priceWei, durationSeconds]
 *             properties:
 *               kind: { type: string, enum: [listing, offer] }
 *               nftId: { type: string }
 *               priceWei: { type: string, description: Up to 10^27, example: "1000000000000000000" }
 *               durationSeconds: { type: integer, minimum: 3600, maximum: 15552000 }
 *     responses:
 *       200:
 *         description: Order values, amounts and typed data.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 order: { $ref: '#/components/schemas/OrderTerms' }
 *                 breakdown:
 *                   type: object
 *                   properties:
 *                     feeWei: { type: string }
 *                     royaltyWei: { type: string }
 *                     sellerWei: { type: string }
 *                 typedData: { type: object }
 *       400:
 *         description: BAD_KIND, BAD_PRICE, BAD_NFT, BAD_DURATION, NOT_TRADEABLE or PRICE_TOO_LOW.
 *         content: { application/json: { schema: { $ref: '#/components/schemas/Error' } } }
 *       401:
 *         description: No token provided, or the account is deactivated.
 *       403:
 *         description: No linked wallet (WALLET_REQUIRED).
 *       404:
 *         description: NFT_NOT_FOUND.
 *       409:
 *         description: >
 *           ORDER_EXISTS, or OFFER_MUST_BE_CANCELLED when an old offer of the caller could be accepted
 *           again. The body also has orderHash and orderHashes. Cancel them on chain first, or wait if
 *           they are already cancelled but not final.
 *       429:
 *         description: Too many requests (300 per 15 minutes for all /api/orders routes).
 */
router.post('/orders/prepare', authenticateToken, requireWallet, async (req, res) => {
  const terms = await parseTerms(req.body);
  const { durationSeconds } = req.body;
  if (!Number.isInteger(durationSeconds) || durationSeconds < MIN_DURATION || durationSeconds > MAX_DURATION) {
    fail('BAD_DURATION', 'durationSeconds must be between 1 hour and 180 days');
  }
  const offerer = req.account.walletAddress;
  await assertTradeable(terms.nft);
  await assertNoConflict({ ...terms, offerer });
  const now = nowSeconds();
  const startTime = now - 60; // toleransi jam chain yang sedikit tertinggal
  const endTime = now + durationSeconds;
  const salt = newSalt();
  const built = await buildOrder({ ...terms, tokenId: terms.nft.tokenId, offerer, startTime, endTime, salt });
  res.json({
    order: { kind: terms.kind, nftId: String(terms.nft._id), priceWei: terms.priceWei, startTime, endTime, salt },
    breakdown: {
      feeWei: String(built.feeWei),
      royaltyWei: String(built.royaltyWei),
      sellerWei: String(BigInt(terms.priceWei) - built.feeWei - built.royaltyWei),
    },
    typedData: toJson(typedData(built.components)),
  });
});

/**
 * @swagger
 * /api/orders:
 *   post:
 *     summary: Submit a signed order
 *     description: >
 *       The server rebuilds the order from these values and checks the signature against Seaport,
 *       so any other fee, recipient, token or price fails with BAD_SIGNATURE. The order must
 *       still be valid for at least 50 minutes, so submit within 10 minutes of preparing.
 *     tags:
 *       - Orders
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             allOf:
 *               - $ref: '#/components/schemas/OrderTerms'
 *               - type: object
 *                 properties:
 *                   signature: { type: string }
 *     responses:
 *       201:
 *         description: Stored order.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 order: { $ref: '#/components/schemas/Order' }
 *       400:
 *         description: >
 *           BAD_KIND, BAD_PRICE, BAD_NFT, BAD_TIME, BAD_SALT, BAD_SIGNATURE, NOT_TRADEABLE,
 *           PRICE_TOO_LOW, or why the order cannot be executed now: NOT_OWNER, NOT_APPROVED,
 *           TOKEN_MISSING, ALREADY_OWNER, INSUFFICIENT_WETH.
 *         content: { application/json: { schema: { $ref: '#/components/schemas/Error' } } }
 *       401:
 *         description: No token provided, or the account is deactivated.
 *       403:
 *         description: No linked wallet (WALLET_REQUIRED).
 *       404:
 *         description: NFT_NOT_FOUND.
 *       409:
 *         description: ORDER_EXISTS or OFFER_MUST_BE_CANCELLED (both with orderHash and orderHashes), or DUPLICATE.
 *       429:
 *         description: Too many requests.
 */
router.post('/orders', authenticateToken, requireWallet, async (req, res) => {
  const terms = await parseTerms(req.body);
  const { startTime, endTime, salt, signature } = req.body;
  const now = nowSeconds();
  if (!Number.isInteger(startTime) || startTime < now - 3600 || startTime > now) fail('BAD_TIME', 'Invalid startTime');
  const remaining = endTime - now;
  if (!Number.isInteger(endTime) || remaining < MIN_DURATION - SIGNING_SECONDS || remaining > MAX_DURATION) fail('BAD_TIME', 'Invalid endTime');
  if (typeof salt !== 'string' || !/^\d{1,78}$/.test(salt) || BigInt(salt) > MAX_UINT256) fail('BAD_SALT', 'Invalid salt');
  if (typeof signature !== 'string' || !/^0x([0-9a-fA-F]{2}){64,4096}$/.test(signature)) fail('BAD_SIGNATURE', 'Invalid signature');

  const order = await submitOrder({ ...terms, offerer: req.account.walletAddress, startTime, endTime, salt, signature });
  const [json] = await serializeOrders([order]);
  res.status(201).json({ order: json });
});

/**
 * @swagger
 * /api/orders/{orderHash}:
 *   get:
 *     summary: Get one order, refreshed from the chain (public)
 *     tags:
 *       - Orders
 *     security: []
 *     parameters:
 *       - in: path
 *         name: orderHash
 *         required: true
 *         description: Lowercase 0x hash.
 *         schema: { type: string }
 *     responses:
 *       200:
 *         description: The order.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 order: { $ref: '#/components/schemas/Order' }
 *       400:
 *         description: BAD_HASH.
 *       404:
 *         description: Order not found.
 */
// Dibaca tepat sebelum beli/terima/batal: status disegarkan dari chain dulu.
router.get('/orders/:orderHash', async (req, res) => {
  if (!HASH.test(req.params.orderHash)) fail('BAD_HASH', 'Invalid order hash');
  const order = await Order.findOne({ orderHash: req.params.orderHash });
  if (!order) return res.status(404).json({ error: 'Order not found' });
  // Endpoint publik: batasi pembacaan RPC per order.
  if (isUnsettled(order) && (order.queued || Date.now() - order.checkedAt > 2000)) await refreshOrder(order);
  const [json] = await serializeOrders([order]);
  res.json({ order: json });
});

module.exports = router;
