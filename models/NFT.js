const mongoose = require('mongoose');
const { toHttpUrl } = require('../services/ipfs');

const nftSchema = new mongoose.Schema({
  name: String,
  description: String,
  image: String,
  metadataURL: String,
  bidPrice: Number,
  attributes: mongoose.Schema.Types.Mixed,
  uploadedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },

  // Status on-chain. Field token kosong sampai mint selesai.
  minted: { type: Boolean, default: false },
  mintingAt: Date, // diisi selama mint berjalan; mencegah mint ganda
  mintTxHash: String,
  tokenId: String, // uint256 tidak muat di Number
  contractAddress: String,
  owner: String, // disamakan dengan ownerOf oleh services/indexer.js
  royaltyBps: Number,

  // Listing aktif termurah. Turunan dari Order; hanya ditulis services/orderStore.js.
  listing: {
    type: { _id: false, orderHash: String, priceWei: mongoose.Schema.Types.Decimal128, endTime: Date },
    default: undefined,
  },
});

nftSchema.index(
  { contractAddress: 1, tokenId: 1 },
  { unique: true, partialFilterExpression: { tokenId: { $type: 'string' } } }
);
nftSchema.index({ owner: 1 });
nftSchema.index({ 'listing.priceWei': 1 });
nftSchema.index({ 'attributes.trait_type': 1, 'attributes.value': 1 });

// Klaim mint menahan metadata selama 10 menit, cukup untuk konfirmasi di wallet dan penambangan.
const MINT_CLAIM_MS = 10 * 60 * 1000;
nftSchema.statics.metadataEditable = () => ({
  minted: { $ne: true },
  $or: [{ mintingAt: null }, { mintingAt: { $lt: new Date(Date.now() - MINT_CLAIM_MS) } }],
});

// Satu-satunya bentuk NFT yang keluar dari API. Daftar eksplisit, supaya field
// baru tidak otomatis ikut terbuka ke publik.
nftSchema.methods.toPublic = function () {
  return {
    _id: this._id,
    name: this.name,
    description: this.description,
    image: toHttpUrl(this.image),
    metadataURL: toHttpUrl(this.metadataURL),
    bidPrice: this.bidPrice ?? null,
    attributes: this.attributes ?? [],
    uploadedBy: this.uploadedBy ?? null,
    minted: Boolean(this.minted),
    tokenId: this.tokenId ?? null,
    contractAddress: this.contractAddress ?? null,
    owner: this.owner ?? null,
    mintTxHash: this.mintTxHash ?? null,
    royaltyBps: this.royaltyBps ?? null,
    listing: this.listing?.orderHash
      ? {
          orderHash: this.listing.orderHash,
          priceWei: this.listing.priceWei.toString(),
          endTime: this.listing.endTime,
        }
      : null,
    createdAt: this._id.getTimestamp(),
  };
};

// Kembalikan record ke "belum di-mint", misalnya setelah chain lokal di-reset.
nftSchema.statics.CLEAR_MINT = {
  $set: { minted: false },
  $unset: {
    mintingAt: 1, mintTxHash: 1, tokenId: 1, contractAddress: 1, owner: 1, royaltyBps: 1, listing: 1,
  },
};

const NFT = mongoose.model('NFT', nftSchema);
module.exports = NFT;
