const mongoose = require('mongoose');
const bcrypt = require('bcrypt');

// Define the user schema
const userSchema = new mongoose.Schema({
  username: {
    type: String,
    unique: true,
    required: [true, 'Username is required'],
    minlength: [3, 'Username must be at least 3 characters long'],
  },
  password: {
    type: String,
    required: [function () { return !this.walletAddress; }, 'Password is required'],
    minlength: [6, 'Password must be at least 6 characters long'],
  },
  role: {
    type: String,
    enum: ['SuperAdmin', 'Subscriber', 'Client'],
    default: 'Client',
  },
  isActive: {
    type: Boolean,
    default: true,
  },
  ethAddress: { type: String, required: true },
  // Terbukti milik user lewat SIWE. ethAddress hanya pengakuan user, jangan dipakai untuk otorisasi.
  walletAddress: { type: String, unique: true, sparse: true },
  createdAt: {
    type: Date,
    default: Date.now,
  },
  lastLoginAt: {
    type: Date,
    default: null,
  },
});

// Hash password before saving the user
userSchema.pre('save', async function () {
  if (!this.isModified('password')) return;
  this.password = await bcrypt.hash(this.password, 10);
});

// Method to validate the password
userSchema.methods.validatePassword = async function (password) {
  return await bcrypt.compare(password, this.password);
};

// Export the user model
const User = mongoose.model('User', userSchema);
module.exports = User;
