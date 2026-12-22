const request = require('supertest');
const app = require('../app');
const NFT = require('../models/NFT');
const { connectDatabase, disconnectDatabase } = require('./helpers/db');

const COLLECTION = process.env.COLLECTION_ADDRESS;
const ALICE = '0xFFcf8FDEE72ac11b5c542428B35EEF5769C409f0';
const BOB = '0x22d491Bde2303f2f43325b2108D26f1eAbA1e32b';
const ETH = 10n ** 18n;
const soon = new Date(Date.now() + 60 * 60 * 1000);

const token = (tokenId, owner, priceWei, endTime = soon) => ({
  contractAddress: COLLECTION, tokenId, owner, minted: true,
  listing: { orderHash: `0x${tokenId}`, priceWei: String(priceWei), endTime },
});
const traits = (species, age) => [
  { trait_type: 'Species', value: species },
  ...(age ? [{ trait_type: 'Umur', value: age }] : []),
];

beforeAll(async () => {
  await connectDatabase();
  await NFT.create([
    { name: 'Meranti (merah)', description: 'x', attributes: traits('Meranti', 10), ...token('1', ALICE, 2n * ETH) },
    { name: 'Jati', description: 'y', attributes: traits('Jati', 5), ...token('2', BOB, 10n * ETH) },
    { name: 'Ulin', description: 'z', attributes: traits('Ulin'), ...token('3', BOB, 1n, new Date(1)) },
    { name: 'Draft', description: 'd', attributes: 'rusak' }, // data lama dengan bentuk bebas
  ]);
});
beforeAll(() => NFT.collection.updateOne({ name: 'Draft' }, { $unset: { minted: 1 } }));
afterAll(disconnectDatabase);

// Huruf pertama tiap nama, sesuai urutan hasil. Default: terbaru dulu.
async function search(query) {
  const res = await request(app).get(`/api/nfts?${query}`);
  expect(res.status).toBe(200);
  expect(res.body.total).toBe(res.body.items.length);
  return res.body.items.map((nft) => nft.name[0]).join('');
}

it.each([
  ['tanpa filter', '', 'DUJM'],
  ['huruf khusus regex dicari apa adanya', 'q=(mer', 'M'],
  ['pola regex tidak dijalankan', 'q=.*', ''],
  ['deskripsi ikut dicari', 'q=Y', 'J'],
  ['nilai berbeda pada trait yang sama = ATAU', 'trait=Species:Jati&trait=Species:Meranti', 'JM'],
  ['trait berbeda = DAN', 'trait=Species:Meranti&trait=Umur:10', 'M'],
  ['trait berbeda tanpa irisan', 'trait=Species:Jati&trait=Umur:10', ''],
  ['listing kedaluwarsa tidak ikut', 'listed=true', 'JM'],
  ['harga naik: 2 ETH sebelum 10 ETH', 'sort=price_asc', 'MJ'],
  ['harga turun', 'sort=price_desc', 'JM'],
  ['harga minimum', `minPriceWei=${3n * ETH}`, 'J'],
  ['harga maksimum', `maxPriceWei=${3n * ETH}`, 'M'],
  ['rentang harga', `minPriceWei=${2n * ETH}&maxPriceWei=${10n * ETH}`, 'JM'],
  ['sudah di-mint', 'minted=true', 'UJM'],
  ['belum di-mint, termasuk data lama tanpa field minted', 'minted=false', 'D'],
  ['minted digabung filter lain', `minted=true&trait=Species:Jati&owner=${BOB}`, 'J'],
  ['minted=false tidak pernah punya listing', 'minted=false&listed=true', ''],
  ['owner huruf kecil', `owner=${ALICE.toLowerCase()}`, 'M'],
])('%s', async (_, query, expected) => {
  expect(await search(query)).toBe(expected);
});

it.each(['q[$ne]=x', 'trait[$ne]=x', 'trait[x][$gt]=', 'owner[$ne]=x', 'minPriceWei[$gt]=1'])(
  'operator MongoDB diabaikan: %s',
  async (query) => expect(await search(query)).toBe('DUJM')
);

it.each([
  'q=a&q=b', 'q=', 'owner=0x1', `owner=${ALICE}&owner=${BOB}`, 'minPriceWei=-1', 'maxPriceWei=1.5',
  'minPriceWei=1&minPriceWei=2', 'listed=1', 'minted=1', 'minted=', 'minted=true&minted=false', 'trait=abc', 'sort=price_asc&sort=price_desc',
])('400 untuk query %s', async (query) => {
  expect((await request(app).get(`/api/nfts?${query}`)).status).toBe(400);
});

it('mengirim listing dengan harga string', async () => {
  const res = await request(app).get(`/api/nfts?owner=${ALICE}`);
  expect(res.body.items[0].listing).toEqual({
    orderHash: '0x1', priceWei: String(2n * ETH), endTime: soon.toISOString(),
  });
});
