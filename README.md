# Rimba NFT Store — Backend

REST API for the Rimba NFT Store. Express + MongoDB + viem, with JWT auth and
role-based access (SuperAdmin/Subscriber/Client), wallet sign-in (SIWE), NFT upload, and a
marketplace on Seaport 1.6. Users mint, sell and buy from their own wallets; the server holds no
private key. It builds and checks orders, and an indexer keeps MongoDB in line with the chain.

Everything runs locally: no paid RPC, no cloud database, and IPFS/Pinata is optional.

## Stack

| Layer | Tech |
|---|---|
| HTTP | Express 5, express-validator, express-rate-limit |
| Database | MongoDB 7 + Mongoose 9 |
| Auth | JWT (bcrypt-hashed passwords), Sign-In with Ethereum, roles `SuperAdmin` / `Subscriber` / `Client` |
| Uploads | Multer (JPEG/PNG/WebP, max 5 MB, content checked before saving) |
| Chain | viem 2 → Hardhat node (`chainId 1337`) |
| Contract | Solidity 0.8.28 (EVM `cancun`), Hardhat 3, OpenZeppelin 5.6 (ERC-721 + ERC-2981), Seaport 1.6 |
| Docs | Swagger UI at `/docs` |
| Tests | Jest + Supertest (API), Hardhat/Mocha (contract) |

## Requirements

- **Node.js 22.13+** (required by Hardhat 3; verified on Node 22.23)
- **MongoDB 7** reachable at `mongodb://127.0.0.1:27017`
  (local install, Docker, or a standalone tarball — see below)
- Nothing else: Hardhat (compiler + local chain) is an npm dev dependency.

## Repository layout

```
server.js               entrypoint (Mongo connection + listen)
app.js                  Express app assembly (also imported by tests)
routes/                 auth, siwe, user, nft, wallet, order and market routes
models/                 User, NFT, Order, Activity, IndexerState, SiweChallenge
config/                 chain settings and ABIs, proxy setting, refused dev accounts
middleware/             authenticateToken (+ requireRole), requireWallet, rateLimit, upload, errorHandler
services/               ipfs, metadata, session, siwe, nftQuery, seaport, orderStore, indexer, stats
ethereum.js             ETH balance and token count of an address
scripts/createAdmin.js  seed a privileged user (role optional, default SuperAdmin)
scripts/migrateRoles.js  migrate legacy Admin -> SuperAdmin/Subscriber
swaggerConfig.js        OpenAPI definition for /docs
eth-nft/                smart contract + Hardhat project (separate ESM package)
  contracts/                  RimbaCollection, LocalWETH (local chain only), mocks/ (tests only)
  seaport/, lib/, tools/      canonical Seaport 1.6 deployment data and the code that installs it
  scripts/deploy.js           deploy everything + write addresses into ../.env
  test/                       contract tests (in-memory network)
tools/dev.sh            starts and stops the whole stack for local development
test/                   API tests (Jest + Supertest); *.chain.test.js start their own Hardhat node
uploads/                uploaded images   (gitignored, created at boot)
metadata/               generated ERC-721 metadata JSON (gitignored)
```

`eth-nft/` has no `node_modules` of its own: the Hardhat plugins, ethers and
OpenZeppelin all resolve from the root `node_modules`.

---

## Quick start

With the frontend cloned beside this repository (folders `backend` and `frontend`), one script runs everything:

```bash
tools/dev.sh setup     # first time: installs both, creates .env with a random JWT_SECRET
tools/dev.sh start     # MongoDB, chain, contracts, API and website; also: stop, restart, status
node scripts/createAdmin.js admin admin123 0x90F8bf6A479f320ead074411a4B0e7944Ea8c9C1
```

It uses the MongoDB already on port 27017, or else starts `mongod` from `MONGOD`, `PATH` or `../.local`.
`admin123` is for local use only.

The same by hand, API only:

```bash
npm install

# 1. MongoDB must be running on 127.0.0.1:27017
#    (brew install mongodb-community / docker run -p 27017:27017 mongo:7)

# 2. Create .env from the template and set JWT_SECRET (openssl rand -hex 32)
cp .env.example .env

# 3. Local chain on :8545, in its own terminal (keeps running). Funds four
#    public Ganache test accounts with 1000 ETH each
(cd eth-nft && npx hardhat node)

# 4. Deploy Seaport, WETH and the collection (writes the addresses into .env)
(cd eth-nft && npx hardhat run scripts/deploy.js --network local)

# 5. First SuperAdmin (password >= 6 chars, ETH address must be a valid address)
node scripts/createAdmin.js admin admin123 0x90F8bf6A479f320ead074411a4B0e7944Ea8c9C1
#    optional 4th arg: SuperAdmin (default) | Subscriber | Client

# 6. Run
npm run dev      # nodemon, or: npm start
```

Then:

- API: <http://localhost:3000>
- Swagger UI: <http://localhost:3000/docs>

The **deploy step must run after every chain restart**, because the Hardhat node keeps its state in
memory. Restart the API if an address changed: it reads `.env` only at startup. The indexer notices the
new chain by itself: it releases NFTs whose tokens are gone and deletes old local orders.

---

## First-time configuration

### 1. Install dependencies

```bash
npm install
```

> `@openzeppelin/contracts` is pinned to exactly **5.6.1** so contract code only
> changes on purpose. It needs solc ≥ 0.8.24 and the Cancun `mcopy` opcode, which
> is why `eth-nft/hardhat.config.js` sets solc 0.8.28 with `evmVersion: 'cancun'`.
> Change the two together. `package-lock.json` is tracked; commit it with any
> dependency change.

### 2. MongoDB

Either one works — pick one:

```bash
# Homebrew
brew tap mongodb/brew && brew trust mongodb/brew && brew install mongodb-community
brew services start mongodb-community

# Docker
docker run -d --name rimba-mongo -p 27017:27017 mongo:7

# Standalone tarball (no root, data in a local folder)
mkdir -p .local && cd .local
curl -O https://fastdl.mongodb.org/osx/mongodb-macos-x86_64-7.0.14.tgz
tar xzf mongodb-macos-x86_64-7.0.14.tgz && mkdir -p mongo-data
./mongodb-macos-x86_64-7.0.14/bin/mongod --dbpath ./mongo-data --bind_ip 127.0.0.1 \
  --port 27017 --logpath ./mongod.log --fork
```

App data lives in DB `rimba-nft-store`; the test suite uses `rimba-nft-store-test`.

### 3. Create `.env`

```bash
cp .env.example .env    # then edit JWT_SECRET (and CORS_ORIGIN if your frontend port differs)
```

Minimum working `.env`:

```dotenv
PORT=3000
MONGO_URI=mongodb://127.0.0.1:27017/rimba-nft-store
JWT_SECRET=<openssl rand -hex 32>
RPC_URL=http://127.0.0.1:8545
PROJECT_URL=http://localhost:3000
CORS_ORIGIN=http://localhost:3001
# eth-nft/scripts/deploy.js adds CHAIN_ID, COLLECTION_ADDRESS, WETH_ADDRESS,
# INDEXER_START_BLOCK and MARKETPLACE_FEE_RECIPIENT
```

| Variable | Required | Purpose |
|---|---|---|
| `PORT` | no (3000) | HTTP port |
| `MONGO_URI` | no (`mongodb://localhost/rimba-nft-store`) | MongoDB connection string |
| `JWT_SECRET` | **yes** | Signs/verifies JWTs. Rotating it invalidates all existing tokens (clients get `403 Invalid token`). Generate: `openssl rand -hex 32` |
| `RPC_URL` | no (`http://127.0.0.1:8545`) | Chain RPC endpoint. The old name `GANACHE_RPC_URL` still works as a fallback |
| `PUBLIC_RPC_URL` | no (`http://127.0.0.1:8545`) | RPC endpoint sent to browsers. Never use a URL with an API key |
| `CHAIN_ID` | no (1337) | Written by the deploy script |
| `COLLECTION_ADDRESS`, `WETH_ADDRESS` | **yes** | Written by the deploy script; the server does not start without them |
| `INDEXER_START_BLOCK` | no (0) | Written by the deploy script |
| `INDEXER_CONFIRMATIONS` | no (0) | Blocks to wait before trusting a mint, transfer or cancellation. Suggested 5 on Base Sepolia |
| `MARKETPLACE_FEE_BPS` | no (250) | Marketplace fee, 0-1000 basis points; stored per order |
| `MARKETPLACE_FEE_RECIPIENT` | **if the fee is above 0** | Local deploys default to the deployer. Public chains refuse known development accounts |
| `APP_URL` | no (`http://localhost:3001`) | Frontend URL shown in wallet sign-in messages |
| `TRUST_PROXY` | no (off) | Number of reverse proxies in front of the server, 0-10. Any other value stops the server |
| `PROJECT_URL` | yes | Public base URL used to build image/metadata URLs stored in the NFT documents |
| `CORS_ORIGIN` | recommended | Allowed browser origin (default `*`). Must match the frontend URL exactly (protocol + port) |
| `PINATA_JWT` | **required outside localhost** | Enables IPFS uploads; without it files stay on disk |
| `PINATA_GATEWAY` | no (`https://gateway.pinata.cloud`) | IPFS gateway prefix |

Notes:

- The server needs no private key. `PRIVATE_KEY` and `CONTRACT_ADDRESS` from older versions are ignored.
- Without `PINATA_JWT`, images go to `uploads/` and metadata to `metadata/`,
  both served statically (`/uploads/...`, `/metadata/...`). The NFT therefore
  only resolves while the server runs.
- `CORS_ORIGIN` mismatch is the single most common "frontend can't reach API"
  cause; the error appears in the browser console, not in the server log.

### 4. Local chain (Hardhat node)

```bash
cd eth-nft
npx hardhat node     # or: npm run node
```

It listens on `127.0.0.1:8545` and runs in the foreground, so give it its own
terminal. The `node` network in `eth-nft/hardhat.config.js` sets `chainId` 1337
and funds four public Ganache test accounts with 1000 ETH each. For more accounts add
`{ privateKey, balance }` entries (balance in wei) to `networks.node.accounts`. Test keys only.
Keep `chainId` at 1337: the `local` network expects it.

### 5. Deploy the contracts

```bash
cd eth-nft
npx hardhat run scripts/deploy.js --network local   # or: npm run deploy:local
```

This installs Seaport 1.6 at its canonical address (no internet needed), then deploys `LocalWETH` and
`RimbaCollection`. Set `ENV_FILE` to write the addresses somewhere other than `../.env`.

The first start against a new collection releases NFT records that were minted on an older contract.
Back up MongoDB first if you need them.

Base Sepolia is configured but nothing has been deployed there; see [`docs/deployment.md`](docs/deployment.md). It needs `DEPLOYER_PRIVATE_KEY`,
`BASE_SEPOLIA_RPC_URL` and `MARKETPLACE_FEE_RECIPIENT` in the shell, never in `.env`, and
`--network baseSepolia`. **Do not deploy to a mainnet before an external security audit.**

### 6. Seed the first SuperAdmin

`POST /register` always creates a **Client** (you cannot self-assign a role), so
privileged users are seeded from the CLI:

```bash
node scripts/createAdmin.js <username> <password> <ethAddress> [role]
#   role: SuperAdmin (default) | Subscriber | Client
```

Re-running it on an existing username sets that role and reactivates the
account. `ethAddress` is only a claim. To mint or trade, sign in and link a
wallet.

Legacy databases with the old `Admin` role can be migrated (idempotent):

```bash
node scripts/migrateRoles.js --dry-run   # preview
node scripts/migrateRoles.js             # admin -> SuperAdmin, other Admins -> Subscriber
```

Full role model and permission matrix: [`docs/rbac.md`](docs/rbac.md).

### 7. Start the server

```bash
npm run dev     # nodemon
npm start       # plain node
```

Expected output:

```
Server running on http://localhost:3000
Connected to MongoDB (127.0.0.1:27017/rimba-nft-store)
```

Mongo is connected asynchronously at boot: if the database is unreachable the
process prints `Error connecting to MongoDB` and exits with code 1 (it does not
keep serving with a broken DB).

---

## Verify it works

```bash
# login
TOKEN=$(curl -s -X POST http://localhost:3000/login \
  -H 'Content-Type: application/json' \
  -d '{"username":"admin","password":"admin123"}' | sed -E 's/.*"token":"([^"]+)".*/\1/')

# on-chain wallet read
curl -s -H "Authorization: Bearer $TOKEN" http://localhost:3000/api/wallet/balance
# -> {"address":"0x90F8...","balance":"999.99..."}

# list NFTs (public)
curl -s 'http://localhost:3000/api/nfts?page=1&limit=12&sort=newest'

# upload an asset (SuperAdmin or Subscriber)
curl -s -X POST -H "Authorization: Bearer $TOKEN" \
  -F "name=Rimba Test" -F "description=Local run" \
  -F "image=@./some.png" -F "bidPrice=0.5" \
  http://localhost:3000/api/nfts

# market data (public)
curl -s http://localhost:3000/api/config
curl -s 'http://localhost:3000/api/activities?limit=5'
```

Minting and trading need a wallet signature, so test them from the frontend.

## API

| Method | Path | Access | Notes |
|---|---|---|---|
| POST | `/register` | public | body `{username, password, ethAddress}` → always `Client` |
| POST | `/login` | public | → `{ token }` (JWT: `id`, `role`, `username`, `walletAddress`) |
| POST | `/api/auth/siwe/challenge`, `/api/auth/siwe/verify` | public | sign in with a wallet |
| POST | `/api/auth/siwe/link/challenge`, `/api/auth/siwe/link` | auth | link a wallet to the account |
| GET | `/api/me` | auth | own account |
| GET | `/api/users` | SuperAdmin | list active users |
| GET | `/api/users/status` | SuperAdmin | per-user status: role, active, ETH balance, NFT count, last login |
| PUT | `/api/users` | auth | update **own** profile (`username`, `ethAddress`, or `password` with `currentPassword`) |
| GET | `/api/users/inactive` | SuperAdmin | soft-deleted users |
| DELETE | `/api/users/:id` | SuperAdmin | soft delete (`isActive = false`) |
| PUT | `/api/users/:id/reactivate` | SuperAdmin | reactivate |
| POST | `/api/nfts` | SuperAdmin, Subscriber | multipart: `name`, `description`, `image`, `attributes` (JSON string), `bidPrice` |
| GET | `/api/nfts` | public | one page of NFTs; paging, sort, search, trait and price filters |
| GET | `/api/nfts/:id` | public | one NFT |
| PUT | `/api/nfts/:id` | uploader, SuperAdmin | partial: `name`, `description`, `bidPrice`, `attributes` |
| POST | `/api/nfts/:id/mint` | uploader + wallet | locks metadata for 10 minutes, returns the URI to mint |
| POST | `/api/orders/prepare`, `/api/orders` | auth + wallet | build, then submit, a signed listing or offer |
| GET | `/api/orders`, `/api/orders/:orderHash` | public | orders |
| GET | `/api/config`, `/api/activities`, `/api/collections/:address`, `/api/traits` | public | market data |
| GET | `/api/wallet/balance` | auth | ETH balance of the caller's `ethAddress` |

Full request/response schemas: <http://localhost:3000/docs>.

Auth: send `Authorization: Bearer <token>`. `401` = missing token, `403` =
invalid/expired token or insufficient role. Rate limits are
listed in [`docs/api.md`](docs/api.md).

## Tests

```bash
npm test                     # API tests — needs a running mongod, uses DB rimba-nft-store-test
npm run test:contracts       # contract tests — in-memory network, no running node needed
```

Use `npm test`, not plain `npx jest`: the MongoDB 7 driver loads modules with a
dynamic `import()`, which Jest only allows with `--experimental-vm-modules`. The
npm script passes that flag; without it the database tests hang.

Current status: 293 API tests passing, 12 contract tests passing.

Suites ignore your `.env` (see `test/helpers/env.js`) and delete all data in their database. Two runs at
the same time need different values for:

| Variable | Default |
|---|---|
| `TEST_MONGO_URI` | `mongodb://127.0.0.1:27017/rimba-nft-store-test`; the name must contain `test` |
| `TEST_CHAIN_PORT` | `18602`; never use 8545 |

On a laptop prefix long runs with `caffeinate -i`; tests time out when it sleeps.

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| `Error connecting to MongoDB: connect ECONNREFUSED` | mongod not running, or `MONGO_URI` wrong |
| Login returns `{"error":"Too many attempts..."}` | rate limiter (20/15 min). Wait, or restart with `NODE_ENV=test` |
| `403 Invalid token` on every request | `JWT_SECRET` changed since the token was issued → log in again |
| Server exits: `Missing COLLECTION_ADDRESS, …` | run the deploy script |
| Server exits: `… is a public development account` | set `MARKETPLACE_FEE_RECIPIENT` to an address you control |
| Log: `Indexer: No contract deployed at 0x…` | chain restarted → run the deploy script, then restart the API if the address changed |
| Log: `Indexer: RPC is on chain X, expected Y` | `RPC_URL` and `CHAIN_ID` do not match |
| `403 WALLET_REQUIRED` | link a wallet to the account |
| NFT stays "not minted" after minting | the minting wallet is not the uploader's linked wallet, or the mint is waiting for `INDEXER_CONFIRMATIONS` |
| `HHE909` / `No solc version enabled …` or `Function "mcopy" not found` | compiler settings too old for OpenZeppelin 5.6.1 → restore solc `0.8.28` and `evmVersion: 'cancun'` in `eth-nft/hardhat.config.js`, then `npm install` |
| `npx jest` hangs on database tests | missing `--experimental-vm-modules` → run `npm test` |
| Browser: CORS error | `CORS_ORIGIN` must equal the frontend origin exactly (`http://localhost:3001`) |
| Upload rejected | only real JPEG, PNG or WebP files, max 5 MB; per 15 min 30 uploads per user and 60 per IP |
| `EADDRINUSE :3000` | another process holds the port (`lsof -nP -iTCP:3000 -sTCP:LISTEN`) — also do not run the frontend on 3000 |

## Documentation

Living docs in [`docs/`](docs/README.md) — keep them in sync with the code:

- [`docs/architecture.md`](docs/architecture.md) — topology, modules, request flows, data model
- [`docs/api.md`](docs/api.md) — endpoint reference and role matrix
- [`docs/rbac.md`](docs/rbac.md) — roles, permissions, provisioning, how to add a role
- [`docs/deployment.md`](docs/deployment.md) — server and Base Sepolia, step by step
- [`docs/development-state.md`](docs/development-state.md) — **start here to resume work**: status, next steps, known gaps, decision log

## Related

Frontend: see `../frontend/README.md` (React app, must run on a port other than
3000 and point `VITE_API_URL` at this server).

## License

[MIT](LICENSE). `eth-nft/seaport/` contains deployment data of [Seaport](https://github.com/ProjectOpenSea/seaport)
by OpenSea, also MIT.
