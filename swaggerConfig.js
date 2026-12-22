module.exports = {
  swaggerDefinition: {
    openapi: '3.0.0',
    info: {
      title: 'Rimba NFT Store API',
      version: '1.0.0',
      description: 'API documentation for the Rimba NFT Store.',
    },
    servers: [
      {
        url: 'http://localhost:3000', // Base URL for your backend server
      },
    ],
    components: {
      securitySchemes: {
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'JWT',
        },
      },
      schemas: {
        User: {
          type: 'object',
          properties: {
            _id: {
              type: 'string',
              description: 'User ID',
            },
            username: {
              type: 'string',
              description: 'Username of the user',
            },
            password: {
              type: 'string',
              description: 'User password',
            },
            role: {
              type: 'string',
              description: 'Role of the user',
            },
            isActive: {
              type: 'boolean',
              description: 'Status of the user account',
            },
            createdAt: {
              type: 'string',
              format: 'date-time',
              description: 'Creation date of the user',
            },
          },
        },
        NFT: {
          type: 'object',
          properties: {
            _id: { type: 'string', description: 'NFT ID' },
            name: { type: 'string' },
            description: { type: 'string' },
            image: { type: 'string', description: 'Image URL' },
            metadataURL: { type: 'string', description: 'Metadata URL over http; the on-chain URI may be ipfs://' },
            bidPrice: { type: 'number', nullable: true },
            attributes: { type: 'array', items: { type: 'object' } },
            uploadedBy: { type: 'string', nullable: true, description: 'Uploader user ID' },
            minted: { type: 'boolean' },
            tokenId: { type: 'string', nullable: true, description: 'uint256 as a decimal string' },
            contractAddress: { type: 'string', nullable: true },
            owner: { type: 'string', nullable: true, description: 'Current owner on chain' },
            mintTxHash: { type: 'string', nullable: true },
            royaltyBps: { type: 'integer', nullable: true, description: 'Creator royalty in basis points' },
            listing: {
              type: 'object',
              nullable: true,
              description: 'Cheapest active listing',
              properties: {
                orderHash: { type: 'string' },
                priceWei: { type: 'string' },
                endTime: { type: 'string', format: 'date-time' },
              },
            },
            createdAt: { type: 'string', format: 'date-time' },
          },
        },
        Error: {
          type: 'object',
          properties: {
            error: { type: 'string' },
            code: { type: 'string', description: 'Stable code, when there is one' },
            details: { type: 'array', items: { type: 'string' } },
          },
        },
        OrderTerms: {
          type: 'object',
          description: 'The values the server needs to rebuild the Seaport order.',
          properties: {
            kind: { type: 'string', enum: ['listing', 'offer'] },
            nftId: { type: 'string' },
            priceWei: { type: 'string', example: '1000000000000000000' },
            startTime: { type: 'integer', description: 'Unix seconds' },
            endTime: { type: 'integer', description: 'Unix seconds' },
            salt: { type: 'string' },
          },
        },
        Order: {
          type: 'object',
          properties: {
            orderHash: { type: 'string' },
            kind: { type: 'string', enum: ['listing', 'offer'] },
            status: { type: 'string', enum: ['active', 'inactive', 'filled', 'cancelled', 'expired'] },
            reason: {
              type: 'string',
              nullable: true,
              description:
                'Why an order is inactive (NOT_OWNER, NOT_APPROVED, TOKEN_MISSING, ALREADY_OWNER, ' +
                'INSUFFICIENT_WETH, SIGNATURE_INVALID, RECHECKING) or cancelled (COUNTER_CHANGED, TOKEN_REUSED). Inactive orders can become ' +
                'active again. TOKEN_REUSED means a reorg gave the token number to another NFT; the signature ' +
                'may still be valid on chain, so the offerer should cancel it.',
            },
            stillExecutable: {
              type: 'boolean',
              description: 'The signature could still be executed on chain, now or later. Cancel on chain to end it.',
            },
            nftId: { type: 'string' },
            nftName: { type: 'string', nullable: true },
            contractAddress: { type: 'string' },
            tokenId: { type: 'string' },
            offerer: { type: 'string' },
            priceWei: { type: 'string' },
            currency: { type: 'string', enum: ['ETH', 'WETH'] },
            feeWei: { type: 'string' },
            royaltyWei: { type: 'string' },
            startTime: { type: 'string', format: 'date-time' },
            endTime: { type: 'string', format: 'date-time' },
            createdAt: { type: 'string', format: 'date-time' },
            components: { type: 'object', description: 'Seaport OrderComponents; every uint256 is a string' },
            signature: { type: 'string' },
          },
        },
        Activity: {
          type: 'object',
          properties: {
            _id: { type: 'string' },
            type: { type: 'string', enum: ['mint', 'transfer', 'sale', 'cancel'] },
            nftId: { type: 'string', nullable: true, description: 'Null for tokens without a record on this site' },
            tokenId: { type: 'string' },
            from: { type: 'string', nullable: true },
            to: { type: 'string', nullable: true },
            priceWei: { type: 'string', nullable: true },
            currency: { type: 'string', nullable: true, enum: ['ETH', 'WETH', null] },
            orderHash: { type: 'string', nullable: true },
            txHash: { type: 'string' },
            blockNumber: { type: 'integer' },
            timestamp: { type: 'string', format: 'date-time' },
          },
        },
        Collection: {
          type: 'object',
          properties: {
            address: { type: 'string' },
            name: { type: 'string' },
            symbol: { type: 'string' },
            items: { type: 'integer' },
            owners: { type: 'integer' },
            floorWei: { type: 'string', nullable: true },
            volumeWei: { type: 'string', description: 'ETH and WETH added together' },
            sales: { type: 'integer' },
          },
        },
      },
    },
    security: [
      {
        bearerAuth: [],
      },
    ],
  },
  apis: ['./routes/*.js'], // Path to the API docs
};
