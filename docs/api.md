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
| JWT | HS256, payload `{ id, role, username }`, **expires in 1 h** |
| Request bodies | JSON, except NFT upload (`multipart/form-data`) |
| Validation errors | `400 {"error":"Invalid input","details":["..."]}` |
| Auth errors | `401 {"error":"No token provided"}` · `401` wrong credentials or deactivated account · `403 {"error":"Invalid token"}` · `403 {"error":"Forbidden: insufficient permissions"}` |
| Rate limit | 20 requests / 15 min per IP on `/login` and `/register` → `429`; disabled when `NODE_ENV=test` |
| BigInt | viem returns BigInt (e.g. `receipt.gasUsed`); the app serializes it as a string |

`401` vs `403` is a real distinction here: a **missing** token is `401`, an
**invalid/expired** token is `403` (`middleware/authenticateToken.js`).

## Endpoints

| Method | Path | Roles | Summary |
|---|---|---|---|
| POST | `/register` | public | Create a user; role is always `Client` |
| POST | `/login` | public | Exchange credentials for a JWT |
| GET | `/api/users` | SuperAdmin | Active users, `password` excluded |
| PUT | `/api/users` | any authenticated | Update **own** `username` / `password` / `ethAddress` |
| GET | `/api/users/inactive` | SuperAdmin | Soft-deleted users |
| GET | `/api/users/status` | SuperAdmin | Per-user status: role, active flag, ETH balance, NFT count, last login |
| DELETE | `/api/users/:id` | SuperAdmin | Soft delete (`isActive = false`), keeps the record |
| PUT | `/api/users/:id/reactivate` | SuperAdmin | Undo a soft delete |
| POST | `/api/nfts` | SuperAdmin, Subscriber | Upload image + generate metadata (multipart) |
| GET | `/api/nfts` | public | One page of NFTs (`page`, `limit`, `sort`, `uploadedBy`) |
| GET | `/api/nfts/:id` | public | One NFT |
| PUT | `/api/nfts/:id` | uploader, SuperAdmin | Partial update; metadata is locked after minting |
| POST | `/api/nfts/:id/mint` | uploader, SuperAdmin | Mint once, to the uploader's `ethAddress` |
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

### GET /api/users

`200` array of user documents without `password`. Soft-deleted users are
excluded here — use `/api/users/inactive`.

### PUT /api/users

All fields optional; only the authenticated user's own record is touched.
Passwords are re-hashed by the model's pre-save hook.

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
| `name` | text | yes |
| `description` | text | yes |
| `image` | file (`image/jpeg`, `image/png`, `image/webp`, ≤ 5 MB) | yes |
| `attributes` | JSON **string**, e.g. `[{"trait_type":"Species","value":"Meranti"}]` | no (default `[]`) |
| `bidPrice` | number | no |

`201 {"message":"NFT asset added successfully","nftRecord":{...}}` — the record
contains `image` and `metadataURL` as absolute URLs built from `PROJECT_URL`.

### NFT object

Every NFT endpoint returns this shape. Missing on-chain values are `null`.

    { "_id": "...", "name": "...", "description": "...", "image": "https://...",
      "metadataURL": "https://...", "bidPrice": 0.1, "attributes": [],
      "uploadedBy": "<user id>", "minted": true, "tokenId": "0",
      "contractAddress": "0x...", "owner": "0x...", "mintTxHash": "0x...",
      "createdAt": "2026-..." }

`tokenId` is a string because a uint256 does not fit a JSON number. `owner` is the
address at mint time; later transfers are not tracked. The uploader's username is
not exposed because it is also the login name.

### GET /api/nfts

Query: `page` (default 1), `limit` (default 12, max 50), `sort` (`newest` or
`oldest`), `uploadedBy` (user ID). Invalid values answer `400`.

`200 {"items":[NFT],"page":1,"limit":12,"total":1,"totalPages":1}`

### PUT /api/nfts/:id

`200 {"message":"...","nftRecord":NFT}`. `bidPrice` can always change. Changing
`name`, `description` or `attributes` publishes a new metadata file and is only
possible before minting; afterwards the answer is `409`. `403` when the caller is
not the uploader or a SuperAdmin.

### POST /api/nfts/:id/mint

No body. `201 {"message":"NFT minted successfully","nftRecord":NFT,"receipt":{...}}`.
`403` not the uploader · `404` unknown NFT · `409` already minted, mint in progress,
or uploader account missing · `500` chain or contract failure. The server signs with
`PRIVATE_KEY` and pays gas. If a mint fails after its transaction was signed, the NFT
stays locked until `scripts/migrateNfts.js` has checked the chain.

### GET /api/wallet/balance

`200 {"address":"0x...","balance":"999.99..."}` — balance in ETH as a string.
`500` if the stored address is invalid.

## Not implemented

| Capability | Status |
|---|---|
| Bid on an NFT | ❌ Only `NFT.bidPrice` (a display number) exists; no endpoint, no bidding logic |
| Buy / settle a sale | ❌ No payment or escrow flow |
| Transfer a minted NFT | ❌ The contract inherits ERC-721 `transferFrom`, but no API exposes it |
| Pagination of `/api/users` | ❌ Returns everything |
| Refresh tokens / logout server-side | ❌ JWTs are stateless and valid until they expire |
