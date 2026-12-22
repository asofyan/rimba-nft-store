const { config } = require('../config/chain');
const Activity = require('../models/Activity');
const NFT = require('../models/NFT');
const Order = require('../models/Order');

const inCollection = { contractAddress: config.collection };

async function collectionStats() {
  const [items, owners, floor, [sales]] = await Promise.all([
    NFT.countDocuments(inCollection),
    NFT.distinct('owner', inCollection),
    Order.findOne({ ...inCollection, kind: 'listing', status: 'active', endTime: { $gt: new Date() } }).sort({ priceWei: 1 }),
    Activity.aggregate([
      { $match: { ...inCollection, type: 'sale' } },
      { $group: { _id: null, count: { $sum: 1 }, volume: { $sum: '$priceWei' } } },
    ]),
  ]);
  return {
    address: config.collection,
    name: 'Rimba Collection',
    symbol: 'RIMBA',
    items,
    owners: owners.length,
    floorWei: floor ? floor.priceWei.toString() : null,
    volumeWei: sales ? sales.volume.toString() : '0', // ETH + WETH, nilainya 1:1
    sales: sales ? sales.count : 0,
  };
}

const traitCounts = () =>
  NFT.aggregate([
    { $match: inCollection },
    { $unwind: '$attributes' },
    { $match: { 'attributes.trait_type': { $type: 'string' } } }, // lewati data lama yang bentuknya bebas
    { $group: { _id: { type: '$attributes.trait_type', value: '$attributes.value' }, count: { $sum: 1 } } },
    { $sort: { count: -1, '_id.value': 1 } },
    { $limit: 500 },
    { $group: { _id: '$_id.type', values: { $push: { value: '$_id.value', count: '$count' } } } },
    { $sort: { _id: 1 } },
    { $project: { _id: 0, trait_type: '$_id', values: 1 } },
  ]);

module.exports = { collectionStats, traitCounts };
