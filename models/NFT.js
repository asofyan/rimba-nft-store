const mongoose = require('mongoose');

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
  owner: String, // alamat dari event Transfer saat mint
});

nftSchema.index(
  { contractAddress: 1, tokenId: 1 },
  { unique: true, partialFilterExpression: { tokenId: { $type: 'string' } } }
);

// Satu-satunya bentuk NFT yang keluar dari API. Daftar eksplisit, supaya field
// baru tidak otomatis ikut terbuka ke publik.
nftSchema.methods.toPublic = function () {
  return {
    _id: this._id,
    name: this.name,
    description: this.description,
    image: this.image,
    metadataURL: this.metadataURL,
    bidPrice: this.bidPrice ?? null,
    attributes: this.attributes ?? [],
    uploadedBy: this.uploadedBy ?? null,
    minted: Boolean(this.minted),
    tokenId: this.tokenId ?? null,
    contractAddress: this.contractAddress ?? null,
    owner: this.owner ?? null,
    mintTxHash: this.mintTxHash ?? null,
    createdAt: this._id.getTimestamp(),
  };
};

// Kembalikan record ke "belum di-mint", misalnya setelah chain lokal di-reset.
nftSchema.statics.CLEAR_MINT = {
  $set: { minted: false },
  $unset: { mintingAt: 1, mintTxHash: 1, tokenId: 1, contractAddress: 1, owner: 1 },
};

const NFT = mongoose.model('NFT', nftSchema);
module.exports = NFT;
