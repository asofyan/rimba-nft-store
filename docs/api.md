# API Reference

Base URL: `http://localhost:3000` (or `PROJECT_URL`). Interactive docs with full
schemas: `GET /docs` (Swagger UI, generated from `swaggerConfig.js` + JSDoc
annotations on the route files).

> Role names follow [rbac.md](rbac.md): `SuperAdmin`, `Subscriber`, `Client`.
> Existing databases are migrated with `scripts/migrateRoles.js`. Tokens issued
> before a role change keep the old claim until they expire (1 h) — re-login after
> changing roles.

## Conventions

| Item | Value |
|---|---|
| Auth header | `Authorization: Bearer <jwt>` |
| JWT | HS256, payload `{ id, role, username, walletAddress }`, **expires in 1 h** |
| Request bodies | JSON, except NFT upload (`multipart/form-data`) |
| Validation errors | `400 {"error":"Invalid input","details":["..."]}` |
| Auth errors | `401 {"error":"No token provided"}` · `401` wrong credentials or deactivated account · `403 {"error":"Invalid token"}` · `403 {"error":"Forbidden: insufficient permissions"}` |
| Error shape | `{ error, code?, details? }`. `code` is stable; `error` is text for people |
| Lists | `{ items, page, limit, total, totalPages }` |
| Amounts and token IDs | decimal strings, amounts in wei |
| Addresses | checksum format |

Rate limits per 15 minutes answer `429` and are off when `NODE_ENV=test`:

| Route | Limit |
|---|---|
| `/login` and `/register` together | 20 per IP |
| `/api/auth/*` | 60 per IP |
| New accounts through `/api/auth/siwe/verify` | 10 per IP per hour |
| `GET /api/orders` (list) | 3000 per IP |
| other `/api/orders*` | 300 per IP |
| `POST /api/nfts` | 30 per user and 60 per IP |
| `PUT /api/users` with a `password` | 20 per user |

Behind a reverse proxy set `TRUST_PROXY`, or all clients count as one IP.

`401` vs `403` is a real distinction here: a **missing** token is `401`, an
**invalid/expired** token is `403` (`middleware/authenticateToken.js`).

## Endpoints

| Method | Path | Roles | Summary |
|---|---|---|---|
| POST | `/register` | public | Create a user; role is always `Client` |
| POST | `/login` | public | Exchange credentials for a JWT |
| POST | `/api/auth/siwe/challenge` | public | Start wallet sign-in |
| POST | `/api/auth/siwe/verify` | public | Finish wallet sign-in |
| POST | `/api/auth/siwe/link/challenge` | any authenticated | Start linking a wallet |
| POST | `/api/auth/siwe/link` | any authenticated | Finish linking a wallet |
| GET | `/api/me` | any authenticated | Own account |
| GET | `/api/users` | SuperAdmin | Active users, `password` excluded |
| PUT | `/api/users` | any authenticated | Update **own** `username` / `password` / `ethAddress` |
| GET | `/api/users/inactive` | SuperAdmin | Soft-deleted users |
| GET | `/api/users/status` | SuperAdmin | Per-user status: role, active flag, ETH balance, NFT count, last login |
| DELETE | `/api/users/:id` | SuperAdmin | Soft delete (`isActive = false`), keeps the record |
| PUT | `/api/users/:id/reactivate` | SuperAdmin | Undo a soft delete |
| POST | `/api/nfts` | SuperAdmin, Subscriber | Upload image + generate metadata (multipart) |
| GET | `/api/nfts` | public | One page of NFTs with search and filters |
| GET | `/api/nfts/:id` | public | One NFT |
| PUT | `/api/nfts/:id` | uploader, SuperAdmin | Partial update; metadata is locked during and after minting |
| POST | `/api/nfts/:id/mint` | uploader + wallet | Lock metadata and get the URI to mint |
| POST | `/api/orders/prepare` | any authenticated + wallet | Build an order to sign |
| POST | `/api/orders` | any authenticated + wallet | Submit a signed order |
| GET | `/api/orders` | public | List orders |
| GET | `/api/orders/:orderHash` | public | One order, refreshed from the chain |
| GET | `/api/config` | public | Chain and contract settings |
| GET | `/api/activities` | public | On-chain history |
| GET | `/api/collections/:address` | public | Collection statistics |
| GET | `/api/traits` | public | Traits with counts |
| GET | `/api/wallet/balance` | any authenticated | ETH balance of the caller's `ethAddress` |

### POST /register

```json
{ "username": "client1", "password": "secret123", "ethAddress": "0xFFcf8FDEE72ac11b5c542428B35EEF5769C409f0" }
```

`201 {"message":"User registered successfully"}` · `400` invalid input /
username taken. Constraints: username ≥ 3, password ≥ 6, valid Ethereum address.

### POST /login

```json
{ "username": "admin", "password": "admin123" }
```

`200 {"token":"eyJ..."}` · `401` wrong credentials or `isActive === false`.

### Wallet sign-in (SIWE)

1. `POST /api/auth/siwe/challenge` `{ address }` → `201 { nonce, message }` · `400` invalid address
2. Sign `message` with `personal_sign`.
3. `POST /api/auth/siwe/verify` `{ nonce, signature }` → `200 { token }` · `401`

The server writes the message, so the client cannot change its domain, chain or expiry. A nonce lasts
5 minutes and is used up by the first attempt, even a failed one. The first sign-in creates a
`Subscriber` account without a password.

Linking works the same way through `/link/challenge` and `/link`, with a token. `409` when the wallet
belongs to another account or the account already has one. A linked wallet cannot be replaced. Sign-in and
link challenges are not interchangeable.

### GET /api/me

`200 { id, username, role, ethAddress, walletAddress }`. `walletAddress` is `null` until a wallet is
linked. Only `walletAddress` is proven; `ethAddress` is whatever the user typed.

### GET /api/users

`200` array of user documents without `password`. Soft-deleted users are
excluded here — use `/api/users/inactive`.

### PUT /api/users

All fields optional; only the authenticated user's own record is touched.
Passwords are re-hashed by the model's pre-save hook.

Changing `password` also needs `currentPassword`: `400` when it is missing, `403` when it is wrong. An
account that only signs in with a wallet cannot add a password (`403`), so a stolen token cannot become
permanent access.

`200 {"message":"User updated successfully","user":{...}}`

### GET /api/users/status

`200` — one object per user:

```json
{ "id": "...", "username": "admin1", "role": "Subscriber", "isActive": true,
  "ethAddress": "0xFFcf...", "balance": "0.5", "nftCount": 0,
  "createdAt": "2026-...", "lastLoginAt": "2026-..." }
```

`balance` is read from the chain (`ethereum.getBalance`), so the endpoint makes
one RPC call per user. Acceptable for small user counts; add caching/pagination
before this grows.

### POST /api/nfts (multipart)

| Field | Type | Required |
|---|---|---|
| `name` | text, ≤ 100 characters | yes |
| `description` | text, ≤ 2000 characters | yes |
| `image` | file (`image/jpeg`, `image/png`, `image/webp`, ≤ 5 MB); the content must match the type | yes |
| `attributes` | JSON **string**, e.g. `[{"trait_type":"Species","value":"Meranti"}]` ; ≤ 50 entries, `trait_type` ≤ 50 characters without `:`, `value` a number or ≤ 100 characters | no (default `[]`) |
| `bidPrice` | number | no |

`201 {"message":"NFT asset added successfully","nftRecord":{...}}` — the record
contains `image` and `metadataURL` as http URLs. A rejected upload leaves no file behind.

### NFT object

Every NFT endpoint returns this shape. Missing on-chain values are `null`.

    { "_id": "...", "name": "...", "description": "...", "image": "https://...",
      "metadataURL": "https://...", "bidPrice": 0.1, "attributes": [],
      "uploadedBy": "<user id>", "minted": true, "tokenId": "0",
      "contractAddress": "0x...", "owner": "0x...", "mintTxHash": "0x...", "royaltyBps": 500,
      "listing": { "orderHash": "0x...", "priceWei": "1000000000000000000", "endTime": "2026-..." },
      "createdAt": "2026-..." }

`owner` is the current owner, kept up to date by the indexer. `listing` is the cheapest active listing. The uploader's username is
not exposed because it is also the login name.

### GET /api/nfts

| Query | Meaning |
|---|---|
| `page`, `limit` | default 1 and 12; `limit` at most 50 |
| `sort` | `newest` (default), `oldest`, `price_asc`, `price_desc`. Price sorts only return NFTs for sale |
| `uploadedBy`, `owner` | user ID, wallet address |
| `q` | text in the name or description, 1-100 characters |
| `trait` | `type:value`, repeatable up to 10 times. Same trait means OR, different traits mean AND |
| `minted` | `true` or `false` |
| `listed` | `true`: only NFTs for sale |
| `minPriceWei`, `maxPriceWei` | price range; only NFTs for sale |

All filters combine. Invalid or repeated values (except `trait`) answer `400`.

`200 {"items":[NFT],"page":1,"limit":12,"total":1,"totalPages":1}`

### PUT /api/nfts/:id

`200 {"message":"...","nftRecord":NFT}`. `bidPrice` can always change. Changing
`name`, `description` or `attributes` publishes a new metadata file and is only
possible before minting; the answer is `409` afterwards and for 10 minutes after a mint claim. `403` when the caller is
not the uploader or a SuperAdmin.

### POST /api/nfts/:id/mint

No body. `200 { "collection": "0x...", "tokenURI": "ipfs://..." }`. The server does not mint: the uploader
calls `mint(tokenURI, royaltyBps)` on the collection from their linked wallet (royalty at most 1000).
Metadata is locked for 10 minutes; calling again renews the lock. The indexer then sets `minted` and
`tokenId`, so poll `GET /api/nfts/:id`.

`401` deactivated account · `403` not the uploader (also for a SuperAdmin) or `WALLET_REQUIRED` · `404` ·
`409` already minted or just edited.

### Orders

`POST /api/orders/prepare` `{ kind, nftId, priceWei, durationSeconds }`, `kind` is `listing` (paid in
ETH) or `offer` (paid in WETH), duration 1 hour to 180 days:

    { "order": { "kind": "listing", "nftId": "...", "priceWei": "...", "startTime": 1797926940,
                 "endTime": 1797930600, "salt": "..." },
      "breakdown": { "feeWei": "...", "royaltyWei": "...", "sellerWei": "..." },
      "typedData": { "domain": {}, "types": {}, "primaryType": "OrderComponents", "message": {} } }

`endTime` is now plus the duration; `startTime` is 60 seconds ago. Sign `typedData`, then send the
contents of `order` plus `signature` to `POST /api/orders` → `201 { "order": Order }`. The server rebuilds
the order, so any other fee, recipient, token or price fails with `BAD_SIGNATURE`. At least 50 minutes
must remain, so submit a one-hour order within 10 minutes.

    { "orderHash": "0x...", "kind": "listing", "status": "active", "reason": null,
      "stillExecutable": true, "nftId": "...", "nftName": "...", "contractAddress": "0x...", "tokenId": "1", "offerer": "0x...",
      "priceWei": "...", "currency": "ETH", "feeWei": "...", "royaltyWei": "...", "startTime": "2026-...",
      "endTime": "2026-...", "createdAt": "2026-...", "components": {}, "signature": "0x..." }

`nftName` is `null` when the NFT record no longer exists.

| Status | Reasons |
|---|---|
| `active` | |
| `inactive` | `NOT_OWNER`, `NOT_APPROVED`, `TOKEN_MISSING`, `ALREADY_OWNER`, `INSUFFICIENT_WETH`, `SIGNATURE_INVALID`, `RECHECKING`. Can become active again |
| `cancelled` | `null` (cancelled on chain), `COUNTER_CHANGED`, `TOKEN_REUSED` |
| `filled`, `expired` | |

- `stillExecutable`: Seaport could still execute the signature, now or later. True for unexpired `active` and
  `inactive` orders and for `TOKEN_REUSED`. Only an on-chain cancel or the end time makes it false, so the UI
  should offer a cancel whenever it is true.
- `RECHECKING`: something happened on chain and the order waits for its check, usually a few seconds.
  `GET /api/orders/:orderHash` checks it at once.
- `SIGNATURE_INVALID`: a contract wallet no longer accepts its own signature.
- `TOKEN_REUSED`: a reorg gave the token number to another NFT. The site refuses the order, but **the
  signature may still be valid on chain**; the offerer should cancel it there.
- `filled` and `cancelled` can change back if a reorg removes the transaction.

| Status | Codes |
|---|---|
| 400 | `BAD_KIND`, `BAD_PRICE`, `BAD_NFT`, `BAD_DURATION`, `BAD_TIME`, `BAD_SALT`, `BAD_HASH`, `BAD_SIGNATURE`, `PRICE_TOO_LOW`, `NOT_TRADEABLE`, and every `inactive` reason |
| 403 | `WALLET_REQUIRED` |
| 404 | `NFT_NOT_FOUND` |
| 409 | `DUPLICATE`; `ORDER_EXISTS` and `OFFER_MUST_BE_CANCELLED`, both with `orderHash` (the first) and `orderHashes` (at most 20) |

A wallet can have one live listing and one live offer per token. Cancel on chain before changing a price.
`ORDER_EXISTS` is also returned until that cancellation has `INDEXER_CONFIRMATIONS` blocks; `error` then
says it is not final yet.

`OFFER_MUST_BE_CANCELLED` protects against old offers that come back to life:

- a new listing is refused while the seller has an unexpired offer of their own for that token;
- a new offer is refused while the caller has unexpired offers that are inactive for `INSUFFICIENT_WETH` or
  `NOT_APPROVED`, or `TOKEN_REUSED` offers above their available WETH.

Call `prepare` **before** wrapping WETH or approving: once the wallet has enough WETH and allowance, the old
offer is active again and no longer refused. `NOT_TRADEABLE` also covers a mint without enough confirmations.

`GET /api/orders` takes `nftId`, `offerer`, `kind`, `status`, `stillExecutable` (only `true`), `page`, `limit` (default 20, max 50) and
returns the highest price first. `GET /api/orders/:orderHash` → `{ "order": Order }`, re-read from the chain
at most every 2 seconds. Use it right before buying, accepting or cancelling.

### GET /api/config

`{ chainId, rpcUrl, seaport, collection, weth, feeBps, feeRecipient }`. `feeRecipient` is `null` when
`feeBps` is 0. Older orders keep the fee and recipient they were signed with.

### GET /api/activities

Query `nftId`, `address` (sender or recipient), `type`, `page`, `limit`. Newest first.

    { "_id": "...", "type": "mint|transfer|sale|cancel", "nftId": "...", "tokenId": "1", "from": "0x...",
      "to": "0x...", "priceWei": "...", "currency": "ETH|WETH", "orderHash": "0x...", "txHash": "0x...",
      "blockNumber": 12, "timestamp": "2026-..." }

Only on-chain events. A sale replaces its own transfer row. `nftId` is `null` for tokens without a record
here; trades through other marketplaces appear as transfers without a price.

### GET /api/collections/:address

`{ address, name, symbol, items, owners, floorWei, volumeWei, sales }`. `floorWei` is `null` without an
active listing; `volumeWei` adds ETH and WETH. `404` for any other address.

### GET /api/traits

`{ items: [{ trait_type, values: [{ value, count }] }] }`, minted NFTs only, at most 500 values.

### GET /api/wallet/balance

`200 {"address":"0x...","balance":"999.99..."}` — balance in ETH as a string.
`500` if the stored address is invalid.

## Not implemented

| Capability | Status |
|---|---|
| Change a linked wallet, or add a password to a wallet account | ❌ Refused |
| Offers for a whole collection, drops, lazy minting | ❌ Deferred |
| Pagination of `/api/users` | ❌ Returns everything |
| Refresh tokens / logout server-side | ❌ JWTs are stateless and valid until they expire |
