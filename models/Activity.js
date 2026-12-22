const mongoose = require('mongoose');

// Riwayat on-chain. Baris hanya dibuat oleh indexer, satu per log.
const activitySchema = new mongoose.Schema({
  type: { type: String, enum: ['mint', 'transfer', 'sale', 'cancel'], required: true },
  nft: { type: mongoose.Schema.Types.ObjectId, ref: 'NFT', default: null },
  contractAddress: { type: String, required: true },
  tokenId: { type: String, required: true },
  from: String,
  to: String,
  priceWei: { type: mongoose.Schema.Types.Decimal128, default: null },
  currency: { type: String, enum: ['ETH', 'WETH', null], default: null },
  orderHash: { type: String, default: null },
  hidden: { type: Boolean, default: false }, // transfer yang sudah diwakili baris sale
  txHash: { type: String, required: true },
  logIndex: { type: Number, required: true },
  blockNumber: { type: Number, required: true },
  timestamp: { type: Date, required: true },
});
activitySchema.index({ txHash: 1, logIndex: 1 }, { unique: true });
activitySchema.index({ blockNumber: 1 });
activitySchema.index({ contractAddress: 1, tokenId: 1, blockNumber: -1, logIndex: -1 });

module.exports = mongoose.model('Activity', activitySchema);
