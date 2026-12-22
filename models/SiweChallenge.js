const mongoose = require('mongoose');

const siweChallengeSchema = new mongoose.Schema({
  nonce: { type: String, required: true, unique: true },
  address: { type: String, required: true },
  message: { type: String, required: true },
  // null = login; berisi id = menautkan wallet ke akun itu saja.
  linkTo: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  expiresAt: { type: Date, required: true, expires: 0 },
});

module.exports = mongoose.model('SiweChallenge', siweChallengeSchema);
