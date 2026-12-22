const User = require('../models/User');

/** Setelah authenticateToken. Wallet diambil dari DB (hasil SIWE), bukan dari JWT atau body. */
async function requireWallet(req, res, next) {
  const user = await User.findById(req.user.id);
  if (!user || !user.isActive) return res.status(401).json({ error: 'Account not found or deactivated' });
  if (!user.walletAddress) return res.status(403).json({ error: 'Link a wallet first', code: 'WALLET_REQUIRED' });
  req.account = user;
  next();
}

module.exports = requireWallet;
