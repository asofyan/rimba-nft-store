const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');
const ipfs = require('./ipfs');

const METADATA_DIR = path.join(__dirname, '..', 'metadata');

// Terbitkan metadata ke IPFS, atau ke disk lokal bila Pinata tidak dikonfigurasi.
// Selalu menghasilkan URL baru: isi URL yang sudah terbit tidak pernah diubah.
async function publishMetadata({ name, description, image, attributes }) {
  const metadata = { name, description, image, attributes };
  const pinned = await ipfs.pinJSON(metadata);
  if (pinned) return pinned.url;

  const filename = `metadata-${randomUUID()}.json`;
  await fs.promises.writeFile(path.join(METADATA_DIR, filename), JSON.stringify(metadata, null, 2));
  return `${process.env.PROJECT_URL}/metadata/${filename}`;
}

module.exports = { publishMetadata };
