const mongoose = require('mongoose');
require('dotenv').config();

const { trustProxyHops } = require('./config/trustProxy');
const { assertStorageConfig } = require('./services/ipfs');
const { assertChainConfig } = require('./config/chain');

try {
  trustProxyHops();
  assertStorageConfig();
  assertChainConfig();
} catch (err) {
  console.error('Configuration error:', err.message);
  process.exit(1);
}

const app = require('./app');

const PORT = process.env.PORT || 3000;
const MONGO_URI = process.env.MONGO_URI || 'mongodb://localhost/rimba-nft-store';

// Connect to MongoDB
mongoose
  .connect(MONGO_URI)
  .then(() => {
    // Jangan cetak MONGO_URI: bisa berisi password.
    const { host, port, name } = mongoose.connection;
    console.log(`Connected to MongoDB (${host}:${port}/${name})`);
    require('./services/indexer').start();
  })
  .catch((err) => {
    console.error('Error connecting to MongoDB:', err.message);
    process.exit(1);
  });

// Start the server
const server = app.listen(PORT, (err) => {
  if (err) {
    console.error('Error starting server:', err.message);
    process.exit(1);
  }
  console.log(`Server running on http://localhost:${PORT}`);
});

module.exports = server;
