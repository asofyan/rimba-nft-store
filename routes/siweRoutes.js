const express = require('express');
const { getAddress, isAddress } = require('viem');
const { authenticateToken } = require('../middleware/authenticateToken');
const { createLimiter } = require('../middleware/rateLimit');
const { issueToken } = require('../services/session');
const { createChallenge, verifyChallenge } = require('../services/siwe');
const User = require('../models/User');

const router = express.Router();

const isDuplicate = (err) => err.code === 11000;
// ethAddress diketik bebas saat register, jadi belum tentu berformat checksum.
const checksum = (address) =>
  isAddress(address, { strict: false }) ? getAddress(address.toLowerCase()) : address;

const challengeHandler = (linkTo) => async (req, res) => {
  const challenge = await createChallenge(String(req.body?.address ?? ''), linkTo(req));
  if (!challenge) return res.status(400).json({ error: 'Invalid Ethereum address' });
  res.status(201).json(challenge);
};

/**
 * @swagger
 * components:
 *   requestBodies:
 *     SiweAddress:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [address]
 *             properties:
 *               address: { type: string }
 *     SiweSignature:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [nonce, signature]
 *             properties:
 *               nonce: { type: string }
 *               signature: { type: string, description: personal_sign signature of the message }
 *   responses:
 *     SiweChallenge:
 *       description: Message to sign. The nonce works once and expires after 5 minutes.
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               nonce: { type: string }
 *               message: { type: string }
 *     Token:
 *       description: A JWT, valid for 1 hour.
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               token: { type: string }
 */

/**
 * @swagger
 * /api/auth/siwe/challenge:
 *   post:
 *     summary: Start signing in with a wallet (public)
 *     tags:
 *       - Wallet login
 *     security: []
 *     requestBody:
 *       $ref: '#/components/requestBodies/SiweAddress'
 *     responses:
 *       201:
 *         $ref: '#/components/responses/SiweChallenge'
 *       400:
 *         description: Invalid address.
 *       429:
 *         description: Too many attempts (60 per 15 minutes for all /api/auth routes).
 */
router.post('/auth/siwe/challenge', challengeHandler(() => null));

/**
 * @swagger
 * /api/auth/siwe/verify:
 *   post:
 *     summary: Finish signing in with a wallet (public)
 *     description: The first login creates a Subscriber account without a password.
 *     tags:
 *       - Wallet login
 *     security: []
 *     requestBody:
 *       $ref: '#/components/requestBodies/SiweSignature'
 *     responses:
 *       200:
 *         $ref: '#/components/responses/Token'
 *       401:
 *         description: Wrong signature, used or expired nonce, or deactivated account.
 *       429:
 *         description: Too many attempts, or more than 10 new accounts per hour from this IP.
 */
// Akun wallet tidak butuh apa pun selain key baru, jadi pembuatannya dibatasi per IP. Login akun lama tidak.
const newAccountLimiter = createLimiter(10, {
  windowMs: 60 * 60 * 1000,
  skip: (req) => Boolean(req.walletLogin.user),
});
async function verifyLogin(req, res, next) {
  const { nonce, signature } = req.body ?? {};
  const address = await verifyChallenge(nonce, signature);
  if (!address) return res.status(401).json({ error: 'Invalid or expired signature' });

  // Cari HANYA lewat walletAddress. ethAddress diisi bebas oleh user saat register.
  req.walletLogin = { address, nonce, user: await User.findOne({ walletAddress: address }) };
  next();
}
router.post('/auth/siwe/verify', verifyLogin, newAccountLimiter, async (req, res) => {
  const { address, nonce } = req.walletLogin;
  let { user } = req.walletLogin;
  if (!user) {
    try {
      user = await User.create({
        username: `${address.slice(0, 10)}-${nonce.slice(0, 8)}`,
        ethAddress: address,
        walletAddress: address,
        role: 'Subscriber',
      });
    } catch (err) {
      // Dua login pertama bersamaan: pakai akun yang dibuat request lain.
      user = isDuplicate(err) && (await User.findOne({ walletAddress: address }));
      if (!user) throw err;
    }
  }
  if (!user.isActive) return res.status(401).json({ error: 'Account is deactivated' });
  user.lastLoginAt = new Date();
  await user.save();
  res.json({ token: issueToken(user) });
});

/**
 * @swagger
 * /api/auth/siwe/link/challenge:
 *   post:
 *     summary: Start linking a wallet to the signed-in account
 *     tags:
 *       - Wallet login
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       $ref: '#/components/requestBodies/SiweAddress'
 *     responses:
 *       201:
 *         $ref: '#/components/responses/SiweChallenge'
 *       400:
 *         description: Invalid address.
 *       401:
 *         description: No token provided.
 */
router.post('/auth/siwe/link/challenge', authenticateToken, challengeHandler((req) => req.user.id));

/**
 * @swagger
 * /api/auth/siwe/link:
 *   post:
 *     summary: Finish linking a wallet to the signed-in account
 *     description: >
 *       Sets walletAddress and ethAddress and returns a new token. A linked wallet cannot be replaced.
 *     tags:
 *       - Wallet login
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       $ref: '#/components/requestBodies/SiweSignature'
 *     responses:
 *       200:
 *         $ref: '#/components/responses/Token'
 *       401:
 *         description: No token, wrong signature, used or expired nonce, or deactivated account.
 *       409:
 *         description: The wallet belongs to another account, or this account already has a wallet.
 */
router.post('/auth/siwe/link', authenticateToken, async (req, res) => {
  const { nonce, signature } = req.body ?? {};
  const address = await verifyChallenge(nonce, signature, req.user.id);
  if (!address) return res.status(401).json({ error: 'Invalid or expired signature' });
  if (!(await User.exists({ _id: req.user.id, isActive: true }))) {
    return res.status(401).json({ error: 'Account not found or deactivated' });
  }

  const walletTaken = () => res.status(409).json({ error: 'Wallet is already linked to an account' });
  if (await User.exists({ walletAddress: address })) return walletTaken();
  try {
    const user = await User.findOneAndUpdate(
      { _id: req.user.id, isActive: true, walletAddress: { $exists: false } },
      { walletAddress: address, ethAddress: address },
      { returnDocument: 'after' }
    );
    if (!user) return res.status(409).json({ error: 'This account already has a wallet' });
    res.json({ token: issueToken(user) });
  } catch (err) {
    // Akun lain menautkan wallet yang sama setelah pemeriksaan di atas.
    if (isDuplicate(err)) return walletTaken();
    throw err;
  }
});

/**
 * @swagger
 * /api/me:
 *   get:
 *     summary: Get the signed-in account
 *     tags:
 *       - Wallet login
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: >
 *           The account. ethAddress is what the user typed at registration; only walletAddress
 *           is proven by a signature.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 id: { type: string }
 *                 username: { type: string }
 *                 role: { type: string, enum: [SuperAdmin, Subscriber, Client] }
 *                 ethAddress: { type: string }
 *                 walletAddress: { type: string, nullable: true }
 *       401:
 *         description: No token provided, or the account is deactivated.
 */
router.get('/me', authenticateToken, async (req, res) => {
  const user = await User.findById(req.user.id);
  if (!user?.isActive) return res.status(401).json({ error: 'Account not found or deactivated' });
  const { _id, username, role, ethAddress, walletAddress } = user;
  res.json({ id: _id, username, role, ethAddress: checksum(ethAddress), walletAddress: walletAddress ?? null });
});

module.exports = router;
