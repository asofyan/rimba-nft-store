const jwt = require('jsonwebtoken');

// walletAddress di token hanya untuk UI; backend selalu membacanya lagi dari DB (requireWallet).
const issueToken = (user) =>
  jwt.sign(
    { id: user._id, role: user.role, username: user.username, walletAddress: user.walletAddress ?? null },
    process.env.JWT_SECRET,
    { expiresIn: '1h' }
  );

module.exports = { issueToken };
