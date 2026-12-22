const mongoose = require('mongoose');

// Agent paralel WAJIB memakai database berbeda: tiap suite menghapus isi koleksinya.
const TEST_MONGO_URI = process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017/rimba-nft-store-test';
if (!new URL(TEST_MONGO_URI).pathname.includes('test')) {
  throw new Error('TEST_MONGO_URI must name a database containing "test": suites delete all data');
}

/** Hapus semua dokumen dari model yang sudah dimuat. Index tetap ada. */
async function clearDatabase() {
  await Promise.all(Object.values(mongoose.models).map((model) => model.deleteMany({})));
}

/** Sambungkan, tunggu index unik siap, lalu mulai dari database kosong. */
async function connectDatabase() {
  await mongoose.connect(TEST_MONGO_URI);
  await Promise.all(Object.values(mongoose.models).map((model) => model.init()));
  await clearDatabase();
}

async function disconnectDatabase() {
  await clearDatabase();
  await mongoose.disconnect();
}

module.exports = { TEST_MONGO_URI, clearDatabase, connectDatabase, disconnectDatabase };
