const request = require('supertest');
const mongoose = require('mongoose');
const app = require('../app');
const { issueToken } = require('../services/session');
const { parseAttributes } = require('../services/nftQuery');
const { connectDatabase, disconnectDatabase } = require('./helpers/db');

const auth = `Bearer ${issueToken({ _id: new mongoose.Types.ObjectId(), role: 'Subscriber' })}`;
const upload = (file) =>
  request(app)
    .post('/api/nfts')
    .set('Authorization', auth)
    .field('name', 'A')
    .field('description', 'D')
    .attach('image', Buffer.from('<script>'), file);

beforeAll(connectDatabase);
afterAll(disconnectDatabase);

it('x.html bertipe image/png tersimpan dan tersaji sebagai PNG', async () => {
  const res = await upload({ filename: 'x.html', contentType: 'image/png' });
  expect(res.status).toBe(201);
  expect(res.body.nftRecord.image).toMatch(/\.png$/);

  const image = await request(app).get(new URL(res.body.nftRecord.image).pathname);
  expect(image.status).toBe(200);
  expect(image.headers['content-type']).toBe('image/png');
  expect(image.headers['x-content-type-options']).toBe('nosniff');
});

it('400 untuk tipe selain gambar dan untuk atribut rusak', async () => {
  expect((await upload({ filename: 'x.png', contentType: 'text/html' })).status).toBe(400);
  const res = await upload({ filename: 'x.png', contentType: 'image/png' }).field('attributes', '{}');
  expect(res.status).toBe(400);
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
