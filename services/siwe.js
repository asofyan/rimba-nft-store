const { getAddress, isAddress } = require('viem');
const { createSiweMessage, generateSiweNonce } = require('viem/siwe');
const { config, publicClient } = require('../config/chain');
const SiweChallenge = require('../models/SiweChallenge');

const TTL_MS = 5 * 60 * 1000;

/** Pesan dibuat server, jadi domain, uri, chainId, dan masa berlaku tidak bisa diatur klien. */
async function createChallenge(address, linkTo = null) {
  if (!isAddress(address, { strict: false })) return null;
  const appUrl = new URL(process.env.APP_URL || 'http://localhost:3001');
  const now = Date.now();
  const nonce = generateSiweNonce();
  const checksummed = getAddress(address.toLowerCase());
  const message = createSiweMessage({
    domain: appUrl.host,
    scheme: appUrl.protocol.slice(0, -1),
    uri: appUrl.origin,
    address: checksummed,
    statement: linkTo ? 'Link this wallet to your Rimba NFT account.' : 'Sign in to Rimba NFT.',
    version: '1',
    chainId: config.chainId,
    nonce,
    issuedAt: new Date(now),
    expirationTime: new Date(now + TTL_MS),
  });
  await SiweChallenge.create({ nonce, address: checksummed, message, linkTo, expiresAt: new Date(now + TTL_MS) });
  return { nonce, message };
}

/** Return alamat wallet yang terbukti, atau null. Tiap challenge hanya bisa dicoba satu kali. */
async function verifyChallenge(nonce, signature, linkTo = null) {
  if (typeof nonce !== 'string' || typeof signature !== 'string') return null;
  if (!/^0x([0-9a-fA-F]{2}){1,4096}$/.test(signature)) return null;
  const challenge = await SiweChallenge.findOneAndDelete({ nonce, linkTo, expiresAt: { $gt: new Date() } });
  if (!challenge) return null;
  const valid = await publicClient.verifyMessage({
    address: challenge.address,
    message: challenge.message,
    signature,
    mode: 'eoa', // coba ECDSA lokal dulu, lalu EIP-1271 untuk smart wallet
  });
  return valid ? challenge.address : null;
}

module.exports = { createChallenge, verifyChallenge };
