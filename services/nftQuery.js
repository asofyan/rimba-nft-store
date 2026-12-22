const { query } = require('express-validator');
const { getAddress } = require('viem');

// ObjectId dimulai dengan waktu pembuatan, jadi urutan _id = urutan upload.
const SORTS = {
  newest: { _id: -1 },
  oldest: { _id: 1 },
  price_asc: { 'listing.priceWei': 1, _id: -1 },
  price_desc: { 'listing.priceWei': -1, _id: -1 },
};
const WEI = /^\d{1,28}$/;
const TRAIT = /^[^:]{1,50}:.{1,100}$/;
const toArray = (value) => (Array.isArray(value) ? value : [value]);
const single = (name) => query(name).optional().isString().withMessage(`${name} must not repeat`).bail();

const listValidators = [
  query(['page', 'limit', 'sort']).not().isArray().withMessage('Query values must not repeat'),
  query('page').default(1).isInt({ min: 1, max: 100000 }).withMessage('page must be a positive integer').toInt(),
  query('limit').default(12).isInt({ min: 1, max: 50 }).withMessage('limit must be between 1 and 50').toInt(),
  query('sort').default('newest').isIn(Object.keys(SORTS)).withMessage('Invalid sort'),
  single('uploadedBy').isMongoId().withMessage('Invalid user ID'),
  single('owner').isEthereumAddress().withMessage('Invalid owner address').customSanitizer((v) => {
    try {
      return getAddress(v.toLowerCase());
    } catch {
      return v; // sudah ditolak validator di atas
    }
  }),
  single('q').trim().isLength({ min: 1, max: 100 }).withMessage('q must be 1-100 characters'),
  single('listed').equals('true').withMessage('listed must be true'),
  single('minted').isIn(['true', 'false']).withMessage('minted must be true or false'),
  single('minPriceWei').matches(WEI).withMessage('Invalid minPriceWei'),
  single('maxPriceWei').matches(WEI).withMessage('Invalid maxPriceWei'),
  query('trait')
    .optional()
    .customSanitizer(toArray)
    .custom((values) => values.length <= 10 && values.every((v) => typeof v === 'string' && TRAIT.test(v)))
    .withMessage('trait must look like Species:Meranti'),
];

const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Semua nilai sudah lolos listValidators: string biasa, jadi tidak bisa menyisipkan operator MongoDB. */
function buildFilter({ uploadedBy, owner, q, listed, minted, minPriceWei, maxPriceWei, trait }) {
  const and = [];
  if (uploadedBy) and.push({ uploadedBy });
  if (owner) and.push({ owner });
  if (minted) and.push({ minted: minted === 'true' ? true : { $ne: true } });
  if (q) {
    const pattern = new RegExp(escapeRegex(q), 'i');
    and.push({ $or: [{ name: pattern }, { description: pattern }] });
  }
  if (listed || minPriceWei || maxPriceWei) and.push({ 'listing.endTime': { $gt: new Date() } });
  if (minPriceWei) and.push({ 'listing.priceWei': { $gte: minPriceWei } });
  if (maxPriceWei) and.push({ 'listing.priceWei': { $lte: maxPriceWei } });

  // Nilai berbeda pada trait yang sama = ATAU; trait berbeda = DAN.
  const traits = new Map();
  for (const entry of trait ?? []) {
    const at = entry.indexOf(':');
    const type = entry.slice(0, at);
    const value = entry.slice(at + 1);
    const numeric = value.trim() !== '' && Number.isFinite(Number(value)) ? [Number(value)] : [];
    traits.set(type, [...(traits.get(type) ?? []), value, ...numeric]);
  }
  for (const [type, values] of traits) {
    and.push({ attributes: { $elemMatch: { trait_type: type, value: { $in: values } } } });
  }
  return and.length ? { $and: and } : {};
}

/** Parse atribut dari form. Bentuk bebas akan merusak filter trait dan render React. */
function parseAttributes(json) {
  let list;
  try {
    list = JSON.parse(json);
  } catch {
    throw new Error('Attributes must be valid JSON');
  }
  const valid =
    Array.isArray(list) &&
    list.length <= 50 &&
    list.every(
      (a) =>
        typeof a?.trait_type === 'string' &&
        /^[^:]{1,50}$/.test(a.trait_type) &&
        ((typeof a.value === 'string' && a.value.length >= 1 && a.value.length <= 100) || Number.isFinite(a.value))
    );
  if (!valid) throw new Error('Attributes must be a list of { trait_type, value }');
  return list.map(({ trait_type, value }) => ({ trait_type, value }));
}

module.exports = { SORTS, listValidators, buildFilter, parseAttributes };
