/**
 * Jumlah reverse proxy di depan server. Tanpa ini semua klien di balik proxy berbagi satu batas
 * request. Nilai terlalu besar membuat klien bisa memalsukan IP lewat X-Forwarded-For, jadi hanya
 * angka yang diterima, bukan `true`.
 */
function trustProxyHops(value = process.env.TRUST_PROXY) {
  if (!value) return 0;
  if (!/^(\d|10)$/.test(value)) throw new Error('TRUST_PROXY must be the number of reverse proxies, 0 to 10');
  return Number(value);
}

module.exports = { trustProxyHops };
