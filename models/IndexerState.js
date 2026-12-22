const mongoose = require('mongoose');

const indexerStateSchema = new mongoose.Schema({
  _id: String, // `${chainId}:${collection}`
  // Urut naik. Blok terakhir = posisi indexer; sisanya untuk mencari titik temu saat reorg.
  checkpoints: [{ _id: false, number: Number, hash: String }],
  pendingTokens: [String], // pemiliknya harus dibaca ulang setelah reorg; dicicil antar putaran
});

module.exports = mongoose.model('IndexerState', indexerStateSchema);
