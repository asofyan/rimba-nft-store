const { zeroHash } = require('viem');

// ETH_TO_ERC721_FULL_OPEN dan ERC721_TO_ERC20_FULL_OPEN
const BASIC_ORDER_TYPE = { listing: 0, offer: 16 };

/** Ubah OrderComponents menjadi argumen fulfillBasicOrder, seperti yang dilakukan frontend. */
function toBasicOrder(components, signature) {
  const [first, ...rest] = components.consideration;
  const [offer] = components.offer;
  return {
    considerationToken: first.token,
    considerationIdentifier: first.identifierOrCriteria,
    considerationAmount: first.startAmount,
    offerer: components.offerer,
    zone: components.zone,
    offerToken: offer.token,
    offerIdentifier: offer.identifierOrCriteria,
    offerAmount: offer.startAmount,
    basicOrderType: offer.itemType === 2 ? BASIC_ORDER_TYPE.listing : BASIC_ORDER_TYPE.offer,
    startTime: components.startTime,
    endTime: components.endTime,
    zoneHash: components.zoneHash,
    salt: components.salt,
    offererConduitKey: components.conduitKey,
    fulfillerConduitKey: zeroHash,
    totalOriginalAdditionalRecipients: BigInt(rest.length),
    additionalRecipients: rest.map(({ startAmount, recipient }) => ({ amount: startAmount, recipient })),
    signature,
  };
}

module.exports = { toBasicOrder };
