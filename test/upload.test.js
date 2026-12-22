const fs = require('fs');
const path = require('path');
const request = require('supertest');
const mongoose = require('mongoose');
const app = require('../app');
const NFT = require('../models/NFT');
const { issueToken } = require('../services/session');
const { parseAttributes } = require('../services/nftQuery');
const { connectDatabase, disconnectDatabase } = require('./helpers/db');

const UPLOADS = path.join(__dirname, '../uploads');
const PNG = Buffer.from('89504e470d0a1a0a0000000d', 'hex');
const JPEG = Buffer.from('ffd8ffe000104a464946', 'hex');
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([4, 0, 0, 0]), Buffer.from('WEBPVP8 ')]);

const userId = new mongoose.Types.ObjectId();
const auth = `Bearer ${issueToken({ _id: userId, role: 'Subscriber' })}`;
function upload({ content = PNG, filename = 'x.png', contentType = 'image/png', ...fields } = {}) {
  let req = request(app).post('/api/nfts').set('Authorization', auth);
  for (const [name, value] of Object.entries({ name: 'A', description: 'D', ...fields })) req = req.field(name, value);
  return req.attach('image', content, { filename, contentType });
}

beforeAll(connectDatabase);
afterAll(disconnectDatabase);

it('x.html bertipe image/png tersimpan dan tersaji sebagai PNG', async () => {
  const res = await upload({ filename: 'x.html' });
  expect(res.status).toBe(201);
  expect(res.body.nftRecord.image).toMatch(/\.png$/);

  const image = await request(app).get(new URL(res.body.nftRecord.image).pathname);
  expect(image.status).toBe(200);
  expect(image.body).toEqual(PNG);
  expect(image.headers['content-type']).toBe('image/png');
  expect(image.headers['x-content-type-options']).toBe('nosniff');
});

it.each([['image/jpeg', JPEG, '.jpg'], ['image/webp', WEBP, '.webp']])(
  'menerima %s asli',
  async (contentType, content, extension) => {
    const res = await upload({ content, contentType });
    expect(res.status).toBe(201);
    expect(path.extname(res.body.nftRecord.image)).toBe(extension);
  }
);

describe('upload yang ditolak tidak meninggalkan file', () => {
  let before;
  beforeEach(() => {
    before = fs.readdirSync(UPLOADS);
  });
  afterEach(async () => {
    expect(fs.readdirSync(UPLOADS)).toEqual(before);
  });

  it.each([
    ['HTML bertipe image/png', { content: Buffer.from('<script>') }],
    ['JPEG bertipe image/png', { content: JPEG }],
    ['file kosong', { content: Buffer.alloc(0) }],
    ['tipe selain gambar', { contentType: 'text/html' }],
    ['file lebih dari 5 MB', { content: Buffer.concat([PNG, Buffer.alloc(5 * 1024 * 1024)]) }],
    ['atribut rusak', { attributes: '{}' }],
    ['terlalu banyak atribut', { attributes: JSON.stringify(Array(51).fill({ trait_type: 'a', value: 'b' })) }],
    ['nilai atribut lebih dari 100 karakter', { attributes: JSON.stringify([{ trait_type: 'a', value: 'x'.repeat(101) }]) }],
    ['nama kosong', { name: ' ' }],
    ['nama lebih dari 100 karakter', { name: 'x'.repeat(101) }],
    ['deskripsi lebih dari 2000 karakter', { description: 'x'.repeat(2001) }],
    ['teks 1 MB', { description: 'x'.repeat(1_000_000) }],
  ])('400: %s', async (_, input) => {
    expect((await upload(input)).status).toBe(400);
  });

  it('database gagal menyimpan', async () => {
    const create = jest.spyOn(NFT, 'create').mockRejectedValue(new Error('db down'));
    const log = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect((await upload()).status).toBe(500);
    } finally {
      create.mockRestore();
      log.mockRestore();
    }
  });
});

it('batas panjang tepat masih diterima, dan PUT memakai batas yang sama', async () => {
  const res = await upload({ name: 'x'.repeat(100), description: 'y'.repeat(2000) });
  expect(res.status).toBe(201);
  const put = (body) =>
    request(app).put(`/api/nfts/${res.body.nftRecord._id}`).set('Authorization', auth).send(body);
  expect((await put({ name: 'x'.repeat(101) })).status).toBe(400);
  expect((await put({ description: 'y'.repeat(2001) })).status).toBe(400);
});

describe('parseAttributes', () => {
  it.each([
    '{}', 'x', '[1]', '[null]',
    '[{"trait_type":"a","value":{"$gt":1}}]',
    '[{"trait_type":"a:b","value":"1"}]',
    '[{"trait_type":"a","value":""}]',
  ])('menolak %s', (json) => {
    expect(() => parseAttributes(json)).toThrow('Attributes must be');
  });

  it('hanya menyimpan trait_type dan value', () => {
    expect(parseAttributes('[{"trait_type":"a","value":1,"x":2}]')).toEqual([{ trait_type: 'a', value: 1 }]);
  });
});
