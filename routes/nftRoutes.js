const express = require('express');
const { query, body, param, matchedData, validationResult } = require('express-validator');
const { authenticateToken, requireRole } = require('../middleware/authenticateToken');
const { upload } = require('../middleware/upload');
const fs = require('fs');
const { isDeepStrictEqual } = require('util');
const dotenv = require('dotenv');
const ethereum = require('../ethereum');
const ipfs = require('../services/ipfs');
const { publishMetadata } = require('../services/metadata');
const User = require('../models/User');
const NFT = require('../models/NFT');

dotenv.config();

const router = express.Router();

// Middleware kecil untuk memeriksa hasil validasi express-validator
const validate = (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ error: 'Invalid input', details: errors.array().map(e => e.msg) });
  }
  next();
};

// ObjectId dimulai dengan waktu pembuatan, jadi urutan _id = urutan upload.
const SORTS = { newest: { _id: -1 }, oldest: { _id: 1 } };

// Filter untuk record yang metadatanya masih boleh berubah dan belum di-mint.
const NOT_MINTED = { minted: { $ne: true }, mintingAt: null };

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
 *             properties:
 *               name:
 *                 type: string
 *               description:
 *                 type: string
 *               image:
 *                 type: string
 *                 format: binary
 *               attributes:
 *                 type: string
 *               bidPrice:
 *                 type: number
 *     responses:
 *       201:
 *         description: NFT asset added successfully.
 *       400:
 *         description: Invalid input.
 *       401:
 *         description: Unauthorized, if the user is not authenticated.
 *       500:
 *         description: Server error.
 */
router.post(
  '/nfts',
  authenticateToken,
  requireRole('SuperAdmin', 'Subscriber'),
  upload.single('image'),
  body('name').trim().notEmpty().withMessage('Name is required'),
  body('description').trim().notEmpty().withMessage('Description is required'),
  validate,
  async (req, res, next) => {
    try {
      const { name, description, attributes, bidPrice } = req.body;

      if (!req.file) {
        return res.status(400).json({ error: 'Image file is required' });
      }

      let parsedAttributes;
      try {
        parsedAttributes = attributes ? JSON.parse(attributes) : [];
      } catch (e) {
        return res.status(400).json({ error: 'Attributes must be valid JSON' });
      }

      // Upload image & metadata ke IPFS jika Pinata dikonfigurasi (PINATA_JWT),
      // fallback: simpan di disk lokal (uploads/ & metadata/).
      const imageBuffer = await fs.promises.readFile(req.file.path);
      const pinnedImage = await ipfs.pinFile(imageBuffer, req.file.filename);
      const imageUrl = pinnedImage ? pinnedImage.url : `${process.env.PROJECT_URL}/${req.file.path}`;

      const metadata = { name, description, image: imageUrl, attributes: parsedAttributes };
      const nft = await NFT.create({
        ...metadata,
        metadataURL: await publishMetadata(metadata),
        bidPrice,
        uploadedBy: req.user.id,
      });

      res.status(201).json({ message: 'NFT asset added successfully', nftRecord: nft.toPublic() });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * @swagger
 * /api/nfts/{id}/mint:
 *   post:
 *     summary: Mint an NFT once (uploader or SuperAdmin)
 *     description: The token goes to the uploader's Ethereum address.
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
 *       201:
 *         description: NFT minted; body has message, nftRecord and receipt.
 *       400:
 *         description: Invalid NFT ID.
 *       401:
 *         description: No token provided.
 *       403:
 *         description: Not the uploader.
 *       404:
 *         description: NFT not found.
 *       409:
 *         description: Already minted, mint in progress, or uploader account missing.
 *       500:
 *         description: Server error.
 */
router.post(
  '/nfts/:id/mint',
  authenticateToken,
  requireRole('SuperAdmin', 'Subscriber'),
  param('id').isMongoId().withMessage('Invalid NFT ID'),
  validate,
  async (req, res, next) => {
    try {
      const { id } = req.params;
      const nft = await NFT.findById(id);
      if (!nft) return res.status(404).json({ error: 'NFT not found' });
      if (!canManage(req.user, nft)) {
        return res.status(403).json({ error: 'Only the uploader can mint this NFT' });
      }

      // Token selalu milik uploader, juga saat SuperAdmin yang menekan Mint.
      const recipient = await User.findById(nft.uploadedBy ?? req.user.id);
      if (!recipient) return res.status(409).json({ error: 'Uploader account not found' });

      // Klaim atomik: dari beberapa request bersamaan hanya satu yang lolos.
      const claimed = await NFT.findOneAndUpdate(
        { _id: id, ...NOT_MINTED },
        { $set: { mintingAt: new Date() }, $unset: { mintTxHash: 1 } },
        { returnDocument: 'after' }
      );
      if (!claimed) {
        return res.status(409).json({ error: 'NFT is already minted or being minted' });
      }

      let mint;
      try {
        mint = await ethereum.mintNFT(recipient.ethAddress, claimed.metadataURL, (hash) =>
          NFT.updateOne({ _id: id }, { mintTxHash: hash })
        );
      } catch (error) {
        // Klaim hanya dilepas bila transaksi pasti belum dikirim (belum ada hash).
        // Selain itu statusnya belum jelas; scripts/migrateNfts.js yang memutuskan.
        await NFT.updateOne({ _id: id, mintTxHash: null }, { $unset: { mintingAt: 1 } });
        throw error;
      }

      const { receipt, tokenId, contractAddress, owner } = mint;
      // Chain tidak pernah memberi ID yang sama dua kali. Record lain dengan token
      // ini pasti sisa chain sebelum reset.
      await NFT.updateMany({ _id: { $ne: id }, contractAddress, tokenId }, NFT.CLEAR_MINT);
      const saved = await NFT.findByIdAndUpdate(
        id,
        {
          $set: { minted: true, tokenId, contractAddress, owner, mintTxHash: receipt.transactionHash },
          $unset: { mintingAt: 1 },
        },
        { returnDocument: 'after' }
      );

      res.status(201).json({ message: 'NFT minted successfully', nftRecord: saved.toPublic(), receipt });
    } catch (error) {
      next(error);
    }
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
 *         schema: { type: string, enum: [newest, oldest], default: newest }
 *       - in: query
 *         name: uploadedBy
 *         description: Only NFTs uploaded by this user ID.
 *         schema: { type: string }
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
  query(['page', 'limit', 'sort', 'uploadedBy']).not().isArray().withMessage('Query values must not repeat'),
  query('page').default(1).isInt({ min: 1, max: 100000 }).withMessage('page must be a positive integer').toInt(),
  query('limit').default(12).isInt({ min: 1, max: 50 }).withMessage('limit must be between 1 and 50').toInt(),
  query('sort').default('newest').isIn(Object.keys(SORTS)).withMessage('sort must be newest or oldest'),
  query('uploadedBy').optional().isMongoId().withMessage('Invalid user ID'),
  validate,
  async (req, res, next) => {
    try {
      // Express 5: req.query read-only, jadi nilai hasil sanitasi dibaca lewat matchedData.
      const { page, limit, sort, uploadedBy } = matchedData(req);
      const filter = uploadedBy ? { uploadedBy } : {};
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
 *                 description: JSON string.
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
 *         description: Metadata is locked because the NFT is minted, or it changed meanwhile.
 *       500:
 *         description: Server error.
 */
router.put(
  '/nfts/:id',
  authenticateToken,
  requireRole('SuperAdmin', 'Subscriber'),
  param('id').isMongoId().withMessage('Invalid NFT ID'),
  body('name').optional().isString().trim().notEmpty().withMessage('Name is required'),
  body('description').optional().isString().trim().notEmpty().withMessage('Description is required'),
  validate,
  async (req, res, next) => {
    try {
      const { id } = req.params;
      const { name, description, bidPrice, attributes } = req.body ?? {};

      let parsedAttributes;
      if (attributes !== undefined) {
        try {
          parsedAttributes = JSON.parse(attributes);
        } catch (e) {
          return res.status(400).json({ error: 'Attributes must be valid JSON' });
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
        if (nft.minted || nft.mintingAt) {
          return res.status(409).json({ error: 'Metadata cannot change after minting; only bidPrice can' });
        }
        // Terbitkan metadata baru agar URI yang nanti di-mint sama dengan isi database.
        Object.assign(update, wanted, { metadataURL: await publishMetadata(wanted) });
        // Gagal bila mint atau edit lain masuk setelah record dibaca di atas.
        Object.assign(filter, NOT_MINTED, { metadataURL: nft.metadataURL ?? null });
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
