const mongoose = require('mongoose');

const orderSchema = new mongoose.Schema(
  {
    orderHash: { type: String, required: true, unique: true },
    kind: { type: String, enum: ['listing', 'offer'], required: true },
    status: { type: String, enum: ['active', 'inactive', 'filled', 'cancelled', 'expired'], required: true },
    reason: { type: String, default: null },
    nft: { type: mongoose.Schema.Types.ObjectId, ref: 'NFT', required: true },
    contractAddress: { type: String, required: true },
    tokenId: { type: String, required: true },
    offerer: { type: String, required: true },
    priceWei: { type: mongoose.Schema.Types.Decimal128, required: true },
    feeWei: { type: String, required: true },
    royaltyWei: { type: String, required: true },
    startTime: { type: Date, required: true },
    endTime: { type: Date, required: true },
    components: { type: mongoose.Schema.Types.Mixed, required: true }, // semua uint256 sebagai string desimal
    signature: { type: String, required: true },
    checkedAt: { type: Date, required: true },
    // filled/cancelled dibaca dari head, jadi masih bisa dibatalkan reorg. Blok saat pertama terlihat
    // menentukan kapan status itu final dan tidak diperiksa lagi.
    settledBlock: { type: Number, default: null },
    final: { type: Boolean, default: false },
    // Ada kejadian di chain yang mungkin mengubah order ini; didahulukan pada pemeriksaan berkala.
    queued: { type: Boolean, default: false },
  },
  { timestamps: true }
);
orderSchema.index({ contractAddress: 1, tokenId: 1, kind: 1, status: 1, priceWei: 1 });
orderSchema.index({ offerer: 1, status: 1 });
orderSchema.index({ status: 1, final: 1, checkedAt: 1 });
orderSchema.index({ queued: 1, checkedAt: 1 });
orderSchema.index({ status: 1, endTime: 1 });

module.exports = mongoose.model('Order', orderSchema);
