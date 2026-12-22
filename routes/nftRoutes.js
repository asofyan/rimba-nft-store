const express = require('express');
const { body, param, matchedData, validationResult } = require('express-validator');
const { authenticateToken, requireRole } = require('../middleware/authenticateToken');
const { createLimiter } = require('../middleware/rateLimit');
const { upload, isImageContent, saveImage, removeImage } = require('../middleware/upload');
const { isDeepStrictEqual } = require('util');
const dotenv = require('dotenv');
const ipfs = require('../services/ipfs');
const { publishMetadata } = require('../services/metadata');
const requireWallet = require('../middleware/requireWallet');
const { config } = require('../config/chain');
const { SORTS, listValidators, buildFilter, parseAttributes } = require('../services/nftQuery');
const NFT = require('../models/NFT');

dotenv.config();

const router = express.Router();

const MAX_NAME = 100;
const MAX_DESCRIPTION = 2000;
const textRules = (field, label, max) =>
  body(field)
    .isString().withMessage(`${label} is required`).bail()
    .trim().notEmpty().withMessage(`${label} is required`)
    .isLength({ max }).withMessage(`${label} must be at most ${max} characters`);
const nameRules = () => textRules('name', 'Name', MAX_NAME);
const descriptionRules = () => textRules('description', 'Description', MAX_DESCRIPTION);

// Middleware kecil untuk memeriksa hasil validasi express-validator
const validate = (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ error: 'Invalid input', details: errors.array().map(e => e.msg) });
  }
  next();
};

// Uploader atau SuperAdmin. NFT lama tanpa uploadedBy hanya bisa diurus SuperAdmin.
const canManage = (user, nft) =>
  user.role === 'SuperAdmin' || (nft.uploadedBy != null && String(nft.uploadedBy) === String(user.id));

/**
 * @swagger
 * /api/nfts:
 *   post:
 *     summary: Add a new NFT asset and generate metadata
 *     description: Add a new NFT asset, save the file, generate metadata, and save the metadata to a JSON file. Update the NFT record with the metadata URL.
 *     tags:
 *       - NFTs
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         multipart/form-data:
 *           schema:
 *             type: object
 *             required: [name, description, image]
 *             properties:
 *               name:
 *                 type: string
 *                 maxLength: 100
 *               description:
 *                 type: string
 *                 maxLength: 2000
 *               image:
 *                 type: string
 *                 format: binary
 *                 description: JPEG, PNG or WebP up to 5 MB; the content must match the declared type.
 *               attributes:
 *                 type: string
 *                 description: 'JSON list of { trait_type, value }; value is a string or number.'
 *               bidPrice:
 *                 type: number
 *     responses:
 *       201:
 *         description: NFT asset added successfully.
 *       400:
 *         description: Invalid input.
 *       401:
 *         description: Unauthorized, if the user is not authenticated.
 *       429:
 *         description: Too many uploads (30 per user and 60 per IP per 15 minutes).
 *       500:
 *         description: Server error.
 */
router.post(
  '/nfts',
  authenticateToken,
  requireRole('SuperAdmin', 'Subscriber'),
  // Tiap upload memakai disk dan kuota Pinata. Batas per IP karena akun wallet baru gratis dibuat.
  createLimiter(60),
  createLimiter(30, { byUser: true }),
  upload.single('image'),
  nameRules(),
  descriptionRules(),
  validate,
  async (req, res, next) => {
    let filename;
    try {
      const { name, description, attributes, bidPrice } = req.body;

      if (!req.file) {
        return res.status(400).json({ error: 'Image file is required' });
      }
      if (!isImageContent(req.file)) {
        return res.status(400).json({ error: 'File content does not match its image type' });
      }

      let parsedAttributes;
      try {
        parsedAttributes = attributes ? parseAttributes(attributes) : [];
      } catch (e) {
        return res.status(400).json({ error: e.message });
      }

      // Upload image & metadata ke IPFS jika Pinata dikonfigurasi (PINATA_JWT),
      // fallback: simpan di disk lokal (uploads/ & metadata/).
      filename = await saveImage(req.file);
      const pinnedImage = await ipfs.pinFile(req.file.buffer, filename);
      const imageUrl = pinnedImage ? pinnedImage.url : `${process.env.PROJECT_URL}/uploads/${filename}`;

      const metadata = { name, description, image: imageUrl, attributes: parsedAttributes };
      const nft = await NFT.create({
        ...metadata,
        metadataURL: await publishMetadata(metadata),
        bidPrice,
        uploadedBy: req.user.id,
      });

      res.status(201).json({ message: 'NFT asset added successfully', nftRecord: nft.toPublic() });
    } catch (error) {
      if (filename) await removeImage(filename);
      next(error);
    }
  }
);

/**
 * @swagger
 * /api/nfts/{id}/mint:
 *   post:
 *     summary: Claim an NFT for minting (uploader with a linked wallet)
 *     description: >
 *       The server does not mint. This locks name, description and attributes for 10 minutes and
 *       returns the token URI, which the uploader passes to mint(uri, royaltyBps) from their own
 *       wallet. Calling it again renews the lock. The indexer links the token once it is mined,
 *       and only when the minting wallet is the uploader's linked wallet.
 *     tags:
 *       - NFTs
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Contract address and token URI to mint.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 collection: { type: string }
 *                 tokenURI: { type: string, description: "ipfs:// URI, or an http URL in local development" }
 *       400:
 *         description: Invalid NFT ID.
 *       401:
 *         description: No token provided, or the account is deactivated.
 *       403:
 *         description: Not the uploader, or no linked wallet (code WALLET_REQUIRED).
 *       404:
 *         description: NFT not found.
 *       409:
 *         description: Already minted, or edited at the same moment.
 *       500:
 *         description: Server error.
 */
router.post(
  '/nfts/:id/mint',
  authenticateToken,
  requireRole('SuperAdmin', 'Subscriber'),
  param('id').isMongoId().withMessage('Invalid NFT ID'),
  validate,
  requireWallet,
  async (req, res) => {
    // Hanya uploader: indexer menautkan token lewat wallet uploader, jadi mint oleh orang lain sia-sia.
    const nft = await NFT.findById(req.params.id);
    if (!nft) return res.status(404).json({ error: 'NFT not found' });
    if (!nft.uploadedBy?.equals(req.account._id)) {
      return res.status(403).json({ error: 'Only the uploader can mint this NFT' });
    }
    const claimed = await NFT.findOneAndUpdate(
      { _id: nft._id, minted: { $ne: true }, metadataURL: nft.metadataURL },
      { mintingAt: new Date() }
    );
    if (!claimed) return res.status(409).json({ error: 'NFT is already minted or was just edited' });
    res.json({ collection: config.collection, tokenURI: claimed.metadataURL });
  }
);

/**
 * @swagger
 * /api/nfts:
 *   get:
 *     summary: List NFTs, one page at a time (public)
 *     tags:
 *       - NFTs
 *     security: []
 *     parameters:
 *       - in: query
 *         name: page
 *         schema: { type: integer, minimum: 1, default: 1 }
 *       - in: query
 *         name: limit
 *         schema: { type: integer, minimum: 1, maximum: 50, default: 12 }
 *       - in: query
 *         name: sort
 *         description: price_asc and price_desc only return NFTs that are for sale.
 *         schema: { type: string, enum: [newest, oldest, price_asc, price_desc], default: newest }
 *       - in: query
 *         name: uploadedBy
 *         description: Only NFTs uploaded by this user ID.
 *         schema: { type: string }
 *       - in: query
 *         name: owner
 *         description: Only tokens owned by this wallet address.
 *         schema: { type: string }
 *       - in: query
 *         name: q
 *         description: Text to find in the name or description.
 *         schema: { type: string, minLength: 1, maxLength: 100 }
 *       - in: query
 *         name: trait
 *         description: >
 *           type:value, repeatable up to 10 times. Values of the same trait are combined with OR,
 *           different traits with AND.
 *         schema: { type: array, items: { type: string, example: "Species:Meranti" } }
 *       - in: query
 *         name: listed
 *         description: Only NFTs that are for sale.
 *         schema: { type: string, enum: ["true"] }
 *       - in: query
 *         name: minted
 *         description: true for tokens on chain, false for NFTs that are not minted yet.
 *         schema: { type: string, enum: ["true", "false"] }
 *       - in: query
 *         name: minPriceWei
 *         schema: { type: string, example: "1000000000000000000" }
 *       - in: query
 *         name: maxPriceWei
 *         schema: { type: string, example: "2000000000000000000" }
 *     responses:
 *       200:
 *         description: Object with items, page, limit, total and totalPages.
 *       400:
 *         description: Invalid query.
 *       500:
 *         description: Server error.
 */
router.get(
  '/nfts',
  listValidators,
  validate,
  async (req, res, next) => {
    try {
      // Express 5: req.query read-only, jadi nilai hasil sanitasi dibaca lewat matchedData.
      const { page, limit, sort, ...terms } = matchedData(req);
      // NFT tanpa harga tidak punya tempat di urutan harga.
      const filter = buildFilter({ ...terms, listed: terms.listed || sort.startsWith('price') });
      const [nfts, total] = await Promise.all([
        NFT.find(filter).sort(SORTS[sort]).skip((page - 1) * limit).limit(limit),
        NFT.countDocuments(filter),
      ]);
      res.json({
        items: nfts.map((nft) => nft.toPublic()),
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * @swagger
 * /api/nfts/{id}:
 *   get:
 *     summary: Get one NFT (public)
 *     tags:
 *       - NFTs
 *     security: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: The NFT.
 *       400:
 *         description: Invalid NFT ID.
 *       404:
 *         description: NFT not found.
 *       500:
 *         description: Server error.
 */
router.get(
  '/nfts/:id',
  param('id').isMongoId().withMessage('Invalid NFT ID'),
  validate,
  async (req, res, next) => {
    try {
      const nft = await NFT.findById(req.params.id);
      if (!nft) return res.status(404).json({ error: 'NFT not found' });
      res.json(nft.toPublic());
    } catch (error) {
      next(error);
    }
  }
);

/**
 * @swagger
 * /api/nfts/{id}:
 *   put:
 *     summary: Edit an NFT (uploader or SuperAdmin)
 *     description: >
 *       bidPrice can always change. name, description and attributes are part of the
 *       metadata, so they can only change before minting; a new metadata file is published.
 *       They are also locked for 10 minutes after POST /api/nfts/{id}/mint.
 *     tags:
 *       - NFTs
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               name:
 *                 type: string
 *               description:
 *                 type: string
 *               bidPrice:
 *                 type: number
 *               attributes:
 *                 type: string
 *                 description: 'JSON list of { trait_type, value }; value is a string or number.'
 *     responses:
 *       200:
 *         description: NFT asset updated successfully.
 *       400:
 *         description: Invalid input.
 *       401:
 *         description: No token provided.
 *       403:
 *         description: Not the uploader.
 *       404:
 *         description: NFT not found.
 *       409:
 *         description: Metadata is locked because the NFT is minted or being minted, or it changed meanwhile.
 *       500:
 *         description: Server error.
 */
router.put(
  '/nfts/:id',
  authenticateToken,
  requireRole('SuperAdmin', 'Subscriber'),
  param('id').isMongoId().withMessage('Invalid NFT ID'),
  nameRules().optional(),
  descriptionRules().optional(),
  validate,
  async (req, res, next) => {
    try {
      const { id } = req.params;
      const { name, description, bidPrice, attributes } = req.body ?? {};

      let parsedAttributes;
      if (attributes !== undefined) {
        try {
          parsedAttributes = parseAttributes(attributes);
        } catch (e) {
          return res.status(400).json({ error: e.message });
        }
      }

      const nft = await NFT.findById(id);
      if (!nft) return res.status(404).json({ error: 'NFT not found' });
      if (!canManage(req.user, nft)) {
        return res.status(403).json({ error: 'Only the uploader can edit this NFT' });
      }

      const current = {
        name: nft.name,
        description: nft.description,
        image: nft.image,
        attributes: nft.attributes,
      };
      const wanted = {
        ...current,
        ...(name !== undefined && { name }),
        ...(description !== undefined && { description }),
        ...(parsedAttributes !== undefined && { attributes: parsedAttributes }),
      };

      const filter = { _id: id };
      const update = bidPrice !== undefined ? { bidPrice } : {};

      if (!isDeepStrictEqual(wanted, current)) {
        if (!(await NFT.exists({ _id: id, ...NFT.metadataEditable() }))) {
          return res.status(409).json({ error: 'Metadata is locked during and after minting; only bidPrice can change' });
        }
        // Terbitkan metadata baru agar URI yang nanti di-mint sama dengan isi database.
        Object.assign(update, wanted, { metadataURL: await publishMetadata(wanted) });
        // Gagal bila mint atau edit lain masuk setelah record dibaca di atas.
        Object.assign(filter, NFT.metadataEditable(), { metadataURL: nft.metadataURL ?? null });
      }

      const saved = await NFT.findOneAndUpdate(filter, { $set: update }, { returnDocument: 'after' });
      if (!saved) {
        return res.status(409).json({ error: 'NFT was changed by another request; reload and try again' });
      }

      res.status(200).json({ message: 'NFT asset updated successfully', nftRecord: saved.toPublic() });
    } catch (error) {
      next(error);
    }
  }
);

module.exports = router;
