const rateLimit = require('express-rate-limit');

/**
 * Batas request per 15 menit. Default per IP; `byUser` menghitung per akun dan harus dipasang
 * setelah authenticateToken. Dimatikan saat NODE_ENV=test agar tidak mengganggu antar suite.
 */
function createLimiter(limit, { byUser = false, skip = () => false } = {}) {
  const disabled = process.env.NODE_ENV === 'test';
  return rateLimit({
    windowMs: 15 * 60 * 1000,
    limit,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many attempts, please try again later' },
    skip: (req) => disabled || skip(req),
    ...(byUser && { keyGenerator: (req) => String(req.user.id) }),
  });
}

module.exports = { createLimiter };
