// Samakan data NFT di MongoDB dengan chain (idempoten).
//
//   1. uploadedBy kosong -> user SUPERADMIN_USERNAME (default "admin")
//   2. token ditemukan   -> isi minted, tokenId, contractAddress, owner
//   3. token tidak ada   -> kembalikan ke belum di-mint (chain lokal di-reset)
//
// Token dicocokkan lewat tokenURI, bukan hanya tokenId: setelah chain lokal di-reset,
// kontrak baru mendapat alamat yang sama dan tokenId mulai lagi dari 0.
// Jalankan lagi setiap kali chain lokal di-reset, atau bila mint macet.
//
// Pakai: node scripts/migrateNfts.js [--dry-run]
require('dotenv').config();
const mongoose = require('mongoose');
const ethereum = require('../ethereum');
const User = require('../models/User');
const NFT = require('../models/NFT');

const SUPERADMIN_USERNAME = process.env.SUPERADMIN_USERNAME || 'admin';
const MINT_GRACE_MS = 10 * 60 * 1000; // mint yang lebih baru dari ini dianggap masih berjalan
const TOKEN_FIELDS = ['tokenId', 'contractAddress', 'owner'];

async function mintInProgress(nft) {
  if (!nft.mintingAt) return false;
  if (Date.now() - nft.mintingAt.getTime() < MINT_GRACE_MS) return true;
  return nft.mintTxHash ? ethereum.isPending(nft.mintTxHash) : false;
}

async function migrate({ dryRun = false, log = console.log } = {}) {
  const summary = { total: 0, uploader: 0, synced: 0, reset: 0, skipped: 0 };

  // Baca database dulu, baru chain: mint yang selesai di antaranya tidak akan ter-reset.
  const nfts = await NFT.find({}).sort({ _id: 1 });
  summary.total = nfts.length;

  const currentTokens = await ethereum.listTokens();
  if (!currentTokens) {
    throw new Error('Tidak ada kontrak di CONTRACT_ADDRESS. Deploy dulu; tidak ada data yang diubah.');
  }
  const tokensByContract = new Map([[undefined, currentTokens]]);
  const tokensOf = async (address) => {
    if (!tokensByContract.has(address)) {
      tokensByContract.set(address, (await ethereum.listTokens(address)) ?? []);
    }
    return tokensByContract.get(address);
  };

  let uploader = null;
  if (nfts.some((nft) => !nft.uploadedBy)) {
    uploader = await User.findOne({ username: SUPERADMIN_USERNAME });
    if (!uploader) throw new Error(`User "${SUPERADMIN_USERNAME}" tidak ditemukan. Set SUPERADMIN_USERNAME.`);
  }

  // Satu token hanya untuk satu record, walau tokenURI-nya sama. Record yang sudah
  // punya tokenId didahulukan.
  const claimed = new Set();
  const matches = new Map();
  const marked = nfts.filter((nft) => nft.minted || nft.mintingAt || nft.tokenId);
  for (const nft of [...marked.filter((n) => n.tokenId), ...marked.filter((n) => !n.tokenId)]) {
    const token = (await tokensOf(nft.contractAddress)).find(
      (t) =>
        t.uri === nft.metadataURL &&
        (!nft.tokenId || t.tokenId === nft.tokenId) &&
        !claimed.has(`${t.contractAddress}:${t.tokenId}`)
    );
    if (!token) continue;
    claimed.add(`${token.contractAddress}:${token.tokenId}`);
    matches.set(nft, token);
  }

  // Reset dulu, baru isi token, supaya index unik (contractAddress, tokenId) tidak bentrok.
  const resets = [];
  const syncs = [];
  for (const nft of nfts) {
    const label = `${nft._id} "${nft.name}"`;

    if (!nft.uploadedBy) {
      log(`  ${label}: uploadedBy -> ${uploader.username}`);
      summary.uploader++;
      if (!dryRun) await NFT.updateOne({ _id: nft._id, uploadedBy: null }, { uploadedBy: uploader._id });
    }

    if (await mintInProgress(nft)) {
      log(`  ${label}: mint masih berjalan, dilewati`);
      summary.skipped++;
      continue;
    }

    const token = matches.get(nft);
    if (token) {
      const same = nft.minted && !nft.mintingAt && TOKEN_FIELDS.every((field) => nft[field] === token[field]);
      if (!same) {
        log(`  ${label}: token #${token.tokenId} milik ${token.owner}`);
        syncs.push([nft, token]);
      }
    } else if (nft.minted || nft.mintingAt || nft.tokenId) {
      log(`  ${label}: token tidak ada di chain -> belum di-mint`);
      resets.push(nft);
    }
  }
  summary.reset = resets.length;
  summary.synced = syncs.length;

  if (!dryRun) {
    // Filter mintingAt: jangan timpa mint yang baru dimulai saat script berjalan.
    for (const nft of resets) {
      await NFT.updateOne({ _id: nft._id, mintingAt: nft.mintingAt ?? null }, NFT.CLEAR_MINT);
    }
    for (const [nft, { tokenId, contractAddress, owner }] of syncs) {
      await NFT.updateOne(
        { _id: nft._id, mintingAt: nft.mintingAt ?? null },
        { $set: { minted: true, tokenId, contractAddress, owner }, $unset: { mintingAt: 1 } }
      );
    }
  }
  return summary;
}

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const uri = process.env.MONGO_URI || 'mongodb://localhost/rimba-nft-store';
  await mongoose.connect(uri);
  console.log(`Terhubung ke ${uri}${dryRun ? ' (dry-run)' : ''}`);

  const s = await migrate({ dryRun });
  console.log(`\n${dryRun ? 'Akan diubah' : 'Diubah'} dari ${s.total} NFT:`);
  console.log(`  uploadedBy diisi      ${s.uploader}`);
  console.log(`  disamakan dgn token   ${s.synced}`);
  console.log(`  di-reset              ${s.reset}`);
  console.log(`  dilewati (mint jalan) ${s.skipped}`);

  await mongoose.disconnect();
}

if (require.main === module) {
  main().catch((err) => {
    console.error('Migrasi gagal:', err.message);
    process.exit(1);
  });
}

module.exports = { migrate };
