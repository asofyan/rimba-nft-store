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
            metadataURL: { type: 'string', description: 'Token URI used when minting' },
            bidPrice: { type: 'number', nullable: true },
            attributes: { type: 'array', items: { type: 'object' } },
            uploadedBy: { type: 'string', nullable: true, description: 'Uploader user ID' },
            minted: { type: 'boolean' },
            tokenId: { type: 'string', nullable: true, description: 'uint256 as a decimal string' },
            contractAddress: { type: 'string', nullable: true },
            owner: { type: 'string', nullable: true, description: 'Token owner address at mint time' },
            mintTxHash: { type: 'string', nullable: true },
            createdAt: { type: 'string', format: 'date-time' },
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
