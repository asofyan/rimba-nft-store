const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const multer = require('multer');

const UPLOAD_DIR = path.join(__dirname, '../uploads');
const MAX_FILE_SIZE = 5 * 1024 * 1024; // 5 MB

const startsWith = (buffer, bytes, offset = 0) =>
  buffer.subarray(offset, offset + bytes.length).equals(Buffer.from(bytes));

// Ekstensi mengikuti tipe, bukan nama file: "x.html" bertipe image/png tidak boleh tersaji sebagai HTML.
const IMAGE_TYPES = {
  'image/jpeg': { extension: '.jpg', matches: (b) => startsWith(b, [0xff, 0xd8, 0xff]) },
  'image/png': {
    extension: '.png',
    matches: (b) => startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  },
  'image/webp': {
    extension: '.webp',
    matches: (b) => startsWith(b, [...Buffer.from('RIFF')]) && startsWith(b, [...Buffer.from('WEBP')], 8),
  },
};
const ALLOWED_MIME_TYPES = Object.keys(IMAGE_TYPES);

// Disimpan di memori dulu, sehingga request yang ditolak tidak pernah menulis file.
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_SIZE, files: 1, fields: 10, fieldSize: 64 * 1024 },
  fileFilter: (req, file, cb) => {
    if (ALLOWED_MIME_TYPES.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error('Only JPEG, PNG, and WebP images are allowed'));
    }
  },
});

/** Apakah byte awal file cocok dengan tipe yang diakui klien? */
const isImageContent = (file) => IMAGE_TYPES[file.mimetype].matches(file.buffer);

/** Tulis file yang sudah lolos pemeriksaan. Return nama file di uploads/. */
async function saveImage(file) {
  const filename = `image-${crypto.randomUUID()}${IMAGE_TYPES[file.mimetype].extension}`;
  await fs.promises.writeFile(path.join(UPLOAD_DIR, filename), file.buffer);
  return filename;
}
const removeImage = (filename) => fs.promises.rm(path.join(UPLOAD_DIR, filename), { force: true });

module.exports = { upload, isImageContent, saveImage, removeImage, ALLOWED_MIME_TYPES, MAX_FILE_SIZE };
