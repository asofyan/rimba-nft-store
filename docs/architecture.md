# Architecture

## Runtime topology

```
        browser (React app on :3001) ── wallet ── mint, approve, buy, cancel ──┐
                 │  HTTP + JWT                                                 │
                 ▼                                                             ▼
┌───────────────────────────────────────────────┐        JSON-RPC   ┌─────────────────────┐
│ Express API :3000                             │ ────── reads ───► │ Hardhat :8545       │
│  routes/ ─ middleware/ ─ services/            │                   │  RimbaCollection    │
│  services/indexer.js, one round every 2 s     │ ◄─ logs, state ── │  Seaport 1.6        │
│  static: /uploads, /metadata   docs: /docs    │                   │  LocalWETH          │
└───────────────┬───────────────────┬───────────┘                   └─────────────────────┘
                ▼                   ▼
          MongoDB :27017      Pinata (optional)
```

The server only reads the chain. It holds no private key and never sends a transaction.

Three storage planes, each with a different lifetime:

| Plane | Holds | Lost when |
|---|---|---|
| MongoDB `rimba-nft-store` | users, NFT records, signed orders, activity, indexer position | DB is dropped |
| Disk `uploads/`, `metadata/` | images and ERC-721 metadata JSON | files are deleted |
| Hardhat node (in memory) | contracts, token ownership, balances, order status | **every node restart** |

The chain is the source of truth for ownership and order status; MongoDB is a cache the indexer repairs.
After a chain restart, deploy again: the indexer releases tokens that are gone and, on chain 1337 only,
deletes old orders. Signed orders exist only in MongoDB, so back it up on a public chain.

## Module map

| Path | Responsibility |
|---|---|
| `server.js` | Loads `.env`, checks the configuration, connects Mongo, starts the indexer and HTTP listener; exits on bad config or DB failure |
| `app.js` | Builds the Express app: middlewares, rate limiter, static dirs, Swagger, routes, error handler. Exported for tests (no `listen`) |
| `routes/authRoutes.js` | `POST /register` (always role `Client`), `POST /login` → JWT `1h` |
| `routes/siweRoutes.js` | Wallet sign-in, wallet linking, `GET /api/me` |
| `routes/orderRoutes.js` | Prepare, submit and read one order |
| `routes/marketRoutes.js` | Config, activity, order list, collection statistics, traits |
| `routes/userRoutes.js` | User administration (list, status report, self-update, soft delete, reactivate) |
| `routes/nftRoutes.js` | Asset upload → metadata, list and search, edit, mint claim |
| `routes/walletRoutes.js` | Read ETH balance of the caller's `ethAddress` |
| `models/User.js` | Schema: `username` (unique), bcrypt-hashed `password`, `role`, `isActive`, `ethAddress` (claimed), `walletAddress` (proven, unique), `createdAt` |
| `models/NFT.js` | Schema: `name`, `description`, `image`, `metadataURL`, `bidPrice`, `attributes` (Mixed), `uploadedBy`, and the on-chain fields `minted`, `mintingAt`, `mintTxHash`, `tokenId`, `contractAddress`, `owner`, `royaltyBps`, `listing`. `toPublic()` is the only shape the API returns |
| `models/Order.js` | Signed Seaport orders with their last known status |
| `models/Activity.js` | One row per indexed log, unique on `(txHash, logIndex)` |
| `models/IndexerState.js` | Last 200 checkpoints `{ number, hash }` per chain and collection |
| `models/SiweChallenge.js` | Single-use sign-in messages, removed after 5 minutes |
| `config/chain.js` | Addresses, fee, ABIs and the viem client; `assertChainConfig()` runs at startup |
| `config/devAccounts.js` | Accounts with public keys, refused off chain 1337 |
| `config/trustProxy.js` | Validates `TRUST_PROXY` |
| `middleware/requireWallet.js` | Active account with a linked wallet, read from MongoDB |
| `middleware/rateLimit.js` | Rate limiter per IP or per user |
| `middleware/authenticateToken.js` | Verifies JWT; `requireRole(...roles)` guard (the RBAC primitive) |
| `middleware/upload.js` | Multer in memory, 5 MB cap; checks the first bytes, then writes to `uploads/` |
| `middleware/errorHandler.js` | Central mapping: Multer/CastError/duplicate key → 400, `OrderError` → its own status and code, everything else → 500 |
| `services/ipfs.js` | Optional Pinata pinning (`pinFile`, `pinJSON`); returns `null` when `PINATA_JWT` is unset |
| `services/metadata.js` | Publishes metadata JSON to IPFS or local disk, always under a new URL |
| `services/siwe.js`, `services/session.js` | Challenge and signature check; JWT issuing |
| `services/nftQuery.js` | Validation and MongoDB filter for the NFT list; attribute parsing |
| `services/seaport.js` | Builds orders, hashes them, checks signatures and reads order state on chain |
| `services/orderStore.js` | Stores and refreshes orders; the only writer of `NFT.listing` |
| `services/indexer.js` | Follows the chain and repairs NFT, order and activity records |
| `services/stats.js` | Collection statistics and trait counts |
| `ethereum.js` | ETH balance and token count of an address |
| `eth-nft/` | Hardhat project: `RimbaCollection`, `LocalWETH`, canonical Seaport, deploy script, tests |
| `tools/dev.sh` | Local development: installs, starts and stops the whole stack, including the frontend |
| `scripts/createAdmin.js` | Seeds a privileged user with an explicit role (bypasses `/register`) |
| `scripts/migrateRoles.js` | Idempotent migration `Admin` → `SuperAdmin` / `Subscriber` |
| `swaggerConfig.js` | OpenAPI document served at `/docs` |
| `test/*.chain.test.js` | Suites against a throwaway Hardhat node with real contracts |
| `test/security.chain.test.js` | Regression tests for the security audit |
| other `test/*.test.js` | Jest + Supertest suites that need MongoDB at most |

## Request flows

### Register / login

```
POST /register {username,password,ethAddress}
  → express-validator (username ≥3, password ≥6, isEthereumAddress)
  → unique username check → User.create (role forced to 'Client')
  → bcrypt.hash (cost 10) via pre-save hook

POST /login {username,password}
  → isActive check → bcrypt.compare → jwt.sign({id, role, username}, 1h)
  → { token }
```

Role is never read from the request body; the only ways to obtain a privileged
role are `scripts/createAdmin.js` and the role migration script.

### Upload an asset (`POST /api/nfts`)

```
multer (memory) → name, description, attributes and file content checked (invalid → 400)
  → uploads/image-<uuid>.<ext from type>, removed again if a later step fails
  → ipfs.pinFile() if PINATA_JWT, else imageUrl = ${PROJECT_URL}/uploads/<file>
  → metadata = { name, description, image, attributes }
  → ipfs.pinJSON() if configured, else write metadata/metadata-<ts>.json
      metadataURL = ${PROJECT_URL}/metadata/<file>
  → NFT.create({... , minted: false}) → 201
```

`PROJECT_URL` must be the URL the *client* can reach, because the stored
`image`/`metadataURL` are absolute URLs.

### Mint

    POST /api/nfts/:id/mint → uploader with a linked wallet → mintingAt = now (metadata locked 10 min)
      → { collection, tokenURI }
    wallet → RimbaCollection.mint(tokenURI, royaltyBps)
    indexer → Minted log: creator is the uploader's wallet and the URI matches → link token to NFT

Anyone can mint any URI on chain. Such copies are never linked to a record. Neither is a mint that lands
after the 10-minute lock when the metadata was edited in between.

### Trade

    prepare → build order → client signs typed data → submit → rebuild, compare, store
    buy or accept: wallet → Seaport.fulfillBasicOrder → indexer records the sale

- The client sends only price, times, salt and signature. The server rebuilds everything else, so a changed
  fee, royalty, recipient, token or counter gives another hash and the signature fails.
- The signature is checked by simulating `Seaport.validate`. That call does not check expiry, so the route does.
- Orders use no conduit and need approval per token. A transfer clears the approval, but an old listing works
  again if the token returns and is approved. Hence one live order per wallet and token, cancelled on chain.
- An own offer that is inactive now can revive after a sale or a new WETH approval. `assertNoConflict()` refuses new
  orders until the user cancels it.
- An order whose token number was reused after a reorg becomes `TOKEN_REUSED` and is never moved to another NFT.

### Indexer round

    check chain ID and contract → last checkpoint hash changed? roll back to a common block
      → read logs → link mints → sync owners → write activity → queue affected orders → save checkpoint last
      → re-read up to 50 owners left by a reorg → expire orders → check up to 50 orders → every 30 s compare NFT.listing with orders

- Every step can be repeated, so a crash is harmless. A failed RPC call throws and never counts as "token gone".
- Owners are read at the latest confirmed block (`INDEXER_CONFIRMATIONS`), not at the head.
- `filled` and `cancelled` are re-checked for 64 blocks (or `INDEXER_CONFIRMATIONS` if higher), and again after a
  deeper reorg. A new order is refused until the old one's cancellation is confirmed.
- A rollback only writes to MongoDB. It releases lost mints, which are linked again when their logs return, and
  queues owners (`IndexerState.pendingTokens`) and orders. Until their check, queued orders that were active are
  `inactive` with reason `RECHECKING`, so stale orders are never served as active. Offers queued by a normal
  transfer keep their status.
- Half of the 50 order checks are reserved for the orders checked longest ago. Anyone can fill the queue with
  transfers, but cannot delay the checks of other orders for good.
- Contract wallets can withdraw a signature, so theirs is checked again each time, with a gas limit. ECDSA
  signatures of normal wallets are checked locally.
- Sale parties come from the token's `Transfer` log, not from Seaport's `recipient`.

## Data model

```
User ◄─uploadedBy── NFT ◄──nft── Order        IndexerState
walletAddress       tokenId      orderHash    checkpoints
                    owner        status
                    listing      components   SiweChallenge
                      ▲          signature    nonce, linkTo
                      └─nft── Activity
```

`(contractAddress, tokenId)` is unique. Prices are `Decimal128`, at most 10^27 wei, so sorting and sums are
exact. Token numbers start at 1 and repeat after a chain reset or reorg, so a link also needs the same mint
transaction, and an order the same token URI.

## Error handling

Single place, `middleware/errorHandler.js`, mounted last:

| Condition | Response |
|---|---|
| `MulterError` (size/limit) or rejected MIME type | `400 {"error": "..."}` |
| Mongoose `CastError` (bad ObjectId) | `400 {"error":"Invalid ID format"}` |
| Duplicate unique key (`11000`) | `400 {"error":"Duplicate value","field":[...]}` |
| `OrderError` | `400`, `404` or `409` `{"error":"...","code":"..."}` |
| Anything else | logged, `500 {"error":"Server error"}` |

Route-level validation (express-validator) answers `400 {"error":"Invalid
input","details":[...]}` instead — that shape is what the frontend renders.

## Extension points

- **New privileged capability** → `requireRole(...)` on the route; role matrix in
  `rbac.md`; UI gate in the frontend (`hasRole`).
- **New order type** → `buildOrder()` in `services/seaport.js` is the only place that forms orders; extend
  `readOrderState()` with it.

## Constraints and tech debt

| Item | Note |
|---|---|
| One server process | The indexer has no lock between processes, and rate limits live in memory |
| Local disk default | Without Pinata, token URIs break if `PROJECT_URL` changes or files are deleted |
| No user pagination | `GET /api/users` returns everything |
| One collection | Changing `COLLECTION_ADDRESS` returns NFTs of the old contract to "not minted" |
| Role in JWT | A role change only takes effect after the token expires (1 h) or re-login |
| No audit log | User deactivation and role changes are not recorded anywhere |
