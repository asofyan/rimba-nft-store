const express = require('express');
const { query, matchedData, validationResult } = require('express-validator');
const { getAddress, isAddress } = require('viem');
const { config } = require('../config/chain');
const Activity = require('../models/Activity');
const Order = require('../models/Order');
const { collectionStats, traitCounts } = require('../services/stats');
const { executable, serializeOrders } = require('../services/orderStore');

const router = express.Router();

const validate = (req, res, next) => {
  const errors = validationResult(req);
  if (errors.isEmpty()) return next();
  res.status(400).json({ error: 'Invalid input', details: errors.array().map((e) => e.msg) });
};
const text = (name) => query(name).optional().isString().withMessage(`${name} must not repeat`).bail();
const paging = [
  query(['page', 'limit']).not().isArray().withMessage('Query values must not repeat'),
  query('page').default(1).isInt({ min: 1, max: 100000 }).withMessage('page must be a positive integer').toInt(),
  query('limit').default(20).isInt({ min: 1, max: 50 }).withMessage('limit must be between 1 and 50').toInt(),
];
const address = (name) =>
  text(name)
    .custom((v) => isAddress(v, { strict: false }))
    .withMessage(`Invalid ${name}`)
    .bail()
    .customSanitizer((v) => getAddress(v.toLowerCase()));

async function paginate(model, filter, sort, { page, limit }, serialize) {
  const [rows, total] = await Promise.all([
    model.find(filter).sort(sort).skip((page - 1) * limit).limit(limit),
    model.countDocuments(filter),
  ]);
  return { items: await serialize(rows), page, limit, total, totalPages: Math.ceil(total / limit) };
}

/**
 * @swagger
 * /api/config:
 *   get:
 *     summary: Chain and contract settings for the wallet client (public)
 *     tags:
 *       - Marketplace
 *     security: []
 *     responses:
 *       200:
 *         description: Settings.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 chainId: { type: integer }
 *                 rpcUrl: { type: string }
 *                 seaport: { type: string }
 *                 collection: { type: string }
 *                 weth: { type: string }
 *                 feeBps: { type: integer }
 *                 feeRecipient: { type: string, nullable: true, description: Null when feeBps is 0 }
 */
router.get('/config', (req, res) => {
  const { chainId, publicRpcUrl, seaport, collection, weth, feeBps, feeRecipient } = config;
  res.json({
    chainId, rpcUrl: publicRpcUrl, seaport, collection, weth, feeBps, feeRecipient: feeBps > 0 ? feeRecipient : null,
  });
});

const serializeActivities = (rows) => rows.map((a) => ({
  _id: a._id,
  type: a.type,
  nftId: a.nft,
  tokenId: a.tokenId,
  from: a.from ?? null,
  to: a.to ?? null,
  priceWei: a.priceWei?.toString() ?? null,
  currency: a.currency,
  orderHash: a.orderHash,
  txHash: a.txHash,
  blockNumber: a.blockNumber,
  timestamp: a.timestamp,
}));

/**
 * @swagger
 * /api/activities:
 *   get:
 *     summary: On-chain history, newest first (public)
 *     description: A sale is one row; the token transfer inside it is not listed separately.
 *     tags:
 *       - Marketplace
 *     security: []
 *     parameters:
 *       - in: query
 *         name: nftId
 *         schema: { type: string }
 *       - in: query
 *         name: address
 *         description: Matches the sender or the recipient.
 *         schema: { type: string }
 *       - in: query
 *         name: type
 *         schema: { type: string, enum: [mint, transfer, sale, cancel] }
 *       - in: query
 *         name: page
 *         schema: { type: integer, minimum: 1, default: 1 }
 *       - in: query
 *         name: limit
 *         schema: { type: integer, minimum: 1, maximum: 50, default: 20 }
 *     responses:
 *       200:
 *         description: One page.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 items: { type: array, items: { $ref: '#/components/schemas/Activity' } }
 *                 page: { type: integer }
 *                 limit: { type: integer }
 *                 total: { type: integer }
 *                 totalPages: { type: integer }
 *       400:
 *         description: Invalid query.
 */
router.get(
  '/activities',
  paging,
  text('nftId').isMongoId().withMessage('Invalid nftId'),
  address('address'),
  text('type').isIn(['mint', 'transfer', 'sale', 'cancel']).withMessage('Invalid type'),
  validate,
  async (req, res) => {
    const { page, limit, nftId, address: wallet, type } = matchedData(req);
    const filter = {
      contractAddress: config.collection,
      hidden: false,
      ...(nftId && { nft: nftId }),
      ...(type && { type }),
      ...(wallet && { $or: [{ from: wallet }, { to: wallet }] }),
    };
    res.json(await paginate(Activity, filter, { blockNumber: -1, logIndex: -1 }, { page, limit }, serializeActivities));
  }
);

/**
 * @swagger
 * /api/orders:
 *   get:
 *     summary: List orders, highest price first (public)
 *     description: Status is as last checked. Read one order by hash for a fresh status.
 *     tags:
 *       - Marketplace
 *     security: []
 *     parameters:
 *       - in: query
 *         name: nftId
 *         schema: { type: string }
 *       - in: query
 *         name: offerer
 *         schema: { type: string }
 *       - in: query
 *         name: kind
 *         schema: { type: string, enum: [listing, offer] }
 *       - in: query
 *         name: status
 *         schema: { type: string, enum: [active, inactive, filled, cancelled, expired] }
 *       - in: query
 *         name: stillExecutable
 *         description: Only orders whose signature could still be executed on chain, now or later.
 *         schema: { type: string, enum: ['true'] }
 *       - in: query
 *         name: page
 *         schema: { type: integer, minimum: 1, default: 1 }
 *       - in: query
 *         name: limit
 *         schema: { type: integer, minimum: 1, maximum: 50, default: 20 }
 *     responses:
 *       200:
 *         description: One page.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 items: { type: array, items: { $ref: '#/components/schemas/Order' } }
 *                 page: { type: integer }
 *                 limit: { type: integer }
 *                 total: { type: integer }
 *                 totalPages: { type: integer }
 *       400:
 *         description: Invalid query.
 */
router.get(
  '/orders',
  paging,
  text('nftId').isMongoId().withMessage('Invalid nftId'),
  address('offerer'),
  text('kind').isIn(['listing', 'offer']).withMessage('Invalid kind'),
  text('status').isIn(['active', 'inactive', 'filled', 'cancelled', 'expired']).withMessage('Invalid status'),
  text('stillExecutable').equals('true').withMessage('stillExecutable must be true'),
  validate,
  async (req, res) => {
    const { page, limit, nftId, stillExecutable, ...rest } = matchedData(req);
    const filter = {
      contractAddress: config.collection, ...rest, ...(nftId && { nft: nftId }), ...(stillExecutable && executable()),
    };
    if (rest.status === 'active') filter.endTime = { $gt: new Date() };
    res.json(await paginate(Order, filter, { priceWei: -1, _id: -1 }, { page, limit }, serializeOrders));
  }
);

/**
 * @swagger
 * /api/collections/{address}:
 *   get:
 *     summary: Collection statistics (public)
 *     tags:
 *       - Marketplace
 *     security: []
 *     parameters:
 *       - in: path
 *         name: address
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200:
 *         description: Statistics.
 *         content: { application/json: { schema: { $ref: '#/components/schemas/Collection' } } }
 *       404:
 *         description: Not the collection this site tracks.
 */
router.get('/collections/:address', async (req, res) => {
  const stats = await collectionStats();
  if (req.params.address.toLowerCase() !== stats.address.toLowerCase()) {
    return res.status(404).json({ error: 'Collection not found' });
  }
  res.json(stats);
});

/**
 * @swagger
 * /api/traits:
 *   get:
 *     summary: Traits of minted NFTs with counts (public)
 *     tags:
 *       - Marketplace
 *     security: []
 *     responses:
 *       200:
 *         description: At most 500 trait values, most common first.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 items:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       trait_type: { type: string }
 *                       values:
 *                         type: array
 *                         items:
 *                           type: object
 *                           properties:
 *                             value: { description: String or number }
 *                             count: { type: integer }
 */
router.get('/traits', async (req, res) => res.json({ items: await traitCounts() }));

module.exports = router;
