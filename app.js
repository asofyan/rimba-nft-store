const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const swaggerUi = require('swagger-ui-express');
const swaggerJsdoc = require('swagger-jsdoc');
const path = require('path');
const fs = require('fs');
require('dotenv').config();

// Importing route handlers
const authRoutes = require('./routes/authRoutes');
const userRoutes = require('./routes/userRoutes');
const nftRoutes = require('./routes/nftRoutes');
const walletRoutes = require('./routes/walletRoutes');
const errorHandler = require('./middleware/errorHandler');
const { createLimiter } = require('./middleware/rateLimit');
const { trustProxyHops } = require('./config/trustProxy');

const app = express();
app.set('trust proxy', trustProxyHops());

// Pastikan direktori uploads & metadata ada
for (const dir of ['uploads', 'metadata']) {
  fs.mkdirSync(path.join(__dirname, dir), { recursive: true });
}

// Middleware
app.use(express.json());
// viem mengembalikan BigInt — konversi otomatis ke string saat serialisasi JSON
app.set('json replacer', (key, value) => (typeof value === 'bigint' ? value.toString() : value));
app.use(cors({ origin: process.env.CORS_ORIGIN || '*' }));

// Batas request per IP: brute force password, dan route yang membaca RPC
const passwordLimiter = createLimiter(20);
app.use('/login', passwordLimiter);
app.use('/register', passwordLimiter);
app.use('/api/auth', createLimiter(60)); // satu login wallet = dua request
// Daftar order hanya membaca database dan dipanggil beberapa kali per halaman item.
// Selebihnya memvalidasi order lewat RPC.
const isOrderList = (req) => req.method === 'GET' && req.path === '/';
app.use('/api/orders', createLimiter(3000, { skip: (req) => !isOrderList(req) }));
app.use('/api/orders', createLimiter(300, { skip: isOrderList }));

// Swagger configuration
const swaggerConfig = require('./swaggerConfig');
const swaggerSpec = swaggerJsdoc(swaggerConfig);

// Serve Swagger docs
app.use('/docs', swaggerUi.serve, swaggerUi.setup(swaggerSpec));

// Serve the uploads and metadata directories
const noSniff = { setHeaders: (res) => res.set('X-Content-Type-Options', 'nosniff') };
app.use('/uploads', express.static(path.join(__dirname, 'uploads'), noSniff));
app.use('/metadata', express.static(path.join(__dirname, 'metadata'), noSniff));

// Use the imported routes
app.use('', authRoutes);
app.use('/api', userRoutes);
app.use('/api', nftRoutes);
app.use('/api', walletRoutes);
app.use('/api', require('./routes/siweRoutes'));
app.use('/api', require('./routes/orderRoutes'));
app.use('/api', require('./routes/marketRoutes'));

// Error handler terpusat (paling akhir)
app.use(errorHandler);

module.exports = app;
