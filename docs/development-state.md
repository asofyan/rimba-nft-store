# Development State

The project's memory: what works, what does not, and why decisions were made.
Update this file in the same commit as the change it describes.

Snapshot date: **2026-12-22** · Node 22.23 · MongoDB 7.0.14 · Express 5.3 ·
Mongoose 9.13 · viem 2.58 · Hardhat 3.25 · OpenZeppelin 5.6.1 · solc 0.8.28

## Resume here

**State on 2026-12-22:** the marketplace (stages 1-5) is finished and merged to `main` in both repositories.
Nothing has been deployed to a server or a public network.

The project has two public repositories, both under the MIT license. Clone them side by side with these names,
because scripts and docs refer to `../backend` and `../frontend`:

```bash
git clone https://github.com/asofyan/rimba-nft-store.git backend
git clone https://github.com/asofyan/rimba-nft-frontend.git frontend
backend/tools/dev.sh setup     # installs both, creates backend/.env
backend/tools/dev.sh start     # MongoDB, chain, contracts, API, website on :3001
```

Requirements and creating the first admin: [root README](../README.md). A new computer starts with an empty
database, because these are never in git:

| Only on the computer where it was made | To move it |
|---|---|
| MongoDB data (`.local/mongo-data` beside the repositories when `tools/dev.sh` starts MongoDB) | Stop everything, then copy the folder privately |
| `backend/.env`, `backend/uploads/`, `backend/metadata/` | Copy privately, or let `setup` create a new `.env` |

### What was built

| Stage | Result |
|---|---|
| 1 | Dependencies upgraded; Vite, viem and Hardhat replace CRA, web3, Ganache and Truffle |
| 2 | Public gallery and item pages, NFT ownership data, IPFS required outside localhost |
| 3 | Wallet sign-in, users mint from their own wallet with a royalty, indexer, collection and profile pages |
| 4 | List, buy and cancel through Seaport 1.6, with marketplace fee and creator royalty |
| 5 | Search, trait and price filters, WETH offers, statistics |
| - | Two internal security reviews. The fixes of the second one were tested, but not reviewed again |

### Next steps

1. Try the local site with a real MetaMask (*Try it with MetaMask* in the frontend README).
2. Deploy to Base Sepolia with [deployment.md](deployment.md) and correct that page along the way.
3. Work through the known gaps below; 2, 3 and 4 matter first on a public network.
4. External security audit. Only then plan a mainnet, which also needs code changes (chain list, WETH address).

## Phases

| Phase | Scope | Status |
|---|---|---|
| 0 | Repo scaffold: Express app, Mongo connection, Swagger | ✅ done |
| 1 | Auth: register/login, bcrypt, JWT (1 h), soft delete | ✅ done |
| 2 | Coarse RBAC (`Admin` / `Client`), rate limiting, validation, central error handler | ✅ done |
| 3 | NFT asset upload → metadata, gallery, on-chain mint (`RimbaNFT`) | ✅ done |
| 4 | IPFS/Pinata as optional storage, Hardhat project, 18 API + 5 contract tests, CI | ✅ done |
| 5 | 3-tier RBAC (`SuperAdmin` / `Subscriber` / `Client`) + user-status endpoint | ✅ done |
| 5.1 | Stack upgrade: Express 5, Mongoose 9, multer 2, bcrypt 6, viem, Hardhat node, OpenZeppelin 5.6.1 / solc 0.8.28, tracked lockfile | ✅ done |
| 6 | Marketplace API: wallet sign-in, self-mint, Seaport orders, indexer, search | ✅ done |
| 6.1 | Base Sepolia deployment ([guide](deployment.md)) | 📋 planned, configuration only |

## What works today (verifiable)

```bash
npm test            # 293 API tests (Jest + Supertest, needs mongod)
npm run test:contracts   # 12 contract tests (in-memory Hardhat network)
```

Smoke test against a running stack:

```bash
TOKEN=$(curl -s -X POST localhost:3000/login -H 'Content-Type: application/json' \
  -d '{"username":"admin","password":"admin123"}' | sed -E 's/.*"token":"([^"]+)".*/\1/')
curl -s -H "Authorization: Bearer $TOKEN" localhost:3000/api/wallet/balance
```

The marketplace is covered by tests against a real local chain. It has not been checked with a real MetaMask,
a smart wallet (EIP-1271, tested with a mock only), real Pinata uploads or a public network.

## Known gaps / backlog

| # | Gap | Impact | Sketch of a fix |
|---|---|---|---|
| 1 | No external audit | Contract, order checks and indexer hold real value on a mainnet | Audit **before** any mainnet deployment |
| 2 | One server process only | Two indexers would do double work and race | Lock in MongoDB |
| 3 | Order checks run one by one, 50 per round | Approval and WETH changes show after about 30 s, later with many orders. Reading one order is always fresh | Multicall |
| 4 | All Seaport logs in a block range are downloaded | May be slow on busy public networks | Measure on Base Sepolia; filter by offerer |
| 5 | No pagination on `/api/users` | Fine now, breaks at scale | `?page&limit` with defaults |
| 6 | Role change needs re-login (1 h TTL) | A deactivated user keeps access to routes without `requireWallet` for up to 1 h | Shorter TTL or per-request user lookup |
| 7 | No audit log for user/admin actions | Cannot reconstruct who did what | `AuditLog` collection written by middleware |
| 8 | Two simultaneous listings can both be refused | The user has to retry | Unique partial index |
| 9 | Search uses regular expressions, statistics have no cache | Fine for thousands of NFTs | Text index, cached counters |
| 10 | Volume can be inflated by trading with yourself | Statistics are not proof of demand | Exclude related wallets |
| 11 | Wallet accounts cannot add a password; linked wallets cannot change | Losing the wallet loses the account | Fresh SIWE proof for both |
| 12 | A failed upload can leave a metadata file | Unused small files, or unused pins on Pinata | Clean-up job |
| 13 | Reorgs deeper than 200 indexer rounds | The indexer re-reads everything from the start block | Sparser old checkpoints |
| 14 | `npm audit --omit=dev` reports 4 advisories (1 high in `zod`, 3 moderate in `glob`/`minimatch`) | Low as far as known: `zod` is an optional part of viem's `abitype` that this code does not use; `glob` runs only on our own paths for Swagger | Update when viem and swagger-jsdoc allow it |
| 15 | `tools/dev.sh` has only been run on macOS | It avoids macOS-only commands, but Linux is untested | Try it and correct it |

## Decision log

Newest first. One entry per decision that a future maintainer could otherwise
re-litigate.

**2026-12-22 — MIT license, `tools/dev.sh`, and no local data in git.**
Both repositories are public, so each has a `LICENSE`. The script that starts the whole stack moved into this
repository and no longer depends on macOS-only commands or paths. One generated metadata file that was tracked by accident was removed, and
the server no longer logs `MONGO_URI`, which can contain a password.

**2026-12-22 — Second security review fixes.**
Finality is now undone by any deeper reorg, swapped mints are linked again, and work after a reorg is queued.
Orders that wait for a check are hidden (`RECHECKING`), because a hidden order is safer than a stale one. Users must
cancel own offers that could revive before placing new orders. Wallet accounts are free to create, so uploads and
new accounts are also limited per IP.

**2026-12-22 — Security audit fixes.**
An audit of the marketplace prototype found that order status read from the chain head could be undone by a
reorg and never corrected, so a cheap "cancelled" listing stayed executable. Settled orders are now re-checked
until final and block new orders until confirmed. Orders are never moved to another NFT. Indexer work per round
is bounded, uploads are checked by content and limited per user, changing a password needs the current one, and
public chains refuse development accounts. Regression tests: `test/security.chain.test.js`.

**2026-12-22 — Seaport 1.6 with server-built orders; the server key is gone.**
Users mint and trade from their own wallets, so custodial minting, `PRIVATE_KEY`, `RimbaNFT` and
`migrateNfts.js` were removed. Seaport is installed locally from OpenSea's own deployment transactions, giving the
same address and bytecode as public networks. viem is used directly: `seaport-js` would still leave the server to
build and check every order. The collection has no admin functions, so there is no admin key to steal.

**2026-12-22 — Wallet sign-in uses a separate `walletAddress`.**
`ethAddress` is typed freely at registration, so using it to sign in would let anyone claim another person's
account. `walletAddress` is set only after a SIWE signature.

**2026-12-22 — Stage 2: NFT records carry uploader and token data.**
Minting takes an NFT id, not a `metadataURI`, and an atomic claim (`mintingAt`)
prevents double mints. Name, description and attributes are locked after minting
because the token URI is permanent; `bidPrice` stays editable because it only exists
in our database. The gallery is public and exposes `uploadedBy` as an id, never the
username. IPFS is mandatory unless both the API and the chain are on localhost.
Tests: 69 API passing.

**2026-12-22 — viem replaces web3 in `ethereum.js`.**
The planned marketplace (Phase 6) is to use seaport-js, which uses viem, so the
backend standardizes on one chain library. `mintNFT` now simulates the call before
sending it and rejects a receipt whose status is not `success`. `RPC_URL` replaces
`GANACHE_RPC_URL`; the old name stays as a fallback so existing `.env` files keep
working.

**2026-12-22 — Hardhat node replaces Ganache and Truffle.**
Hardhat already compiled and tested the contract, so it now also runs the local
chain: one tool instead of three. `npx hardhat node` keeps port 8545, `chainId`
1337 and the same test key (1000 ETH), so an existing `.env` keeps
working. State is in memory: redeploy after every restart.

**2026-12-22 — OpenZeppelin 5.6.1 with solc 0.8.28 / EVM `cancun`.**
Supersedes the 2026-10-26 pin to `5.0.2`. That pin kept the bytecode
target unchanged; the compiler is now bumped instead, which 5.6.x requires. The
contract is only configured for local chains, so no live deployment is affected.
The version is still pinned exactly; move it together with the compiler settings.

**2026-12-22 — `npm test` passes `--experimental-vm-modules`; lockfile tracked.**
The MongoDB 7 driver (via Mongoose 9) uses dynamic `import()`, which Jest only
allows with that flag, so plain `npx jest` hangs on database tests.
`package-lock.json` is now committed so installs are reproducible. Tests: 32 API
passing (was 24), 5 contract.

**2026-12-22 — `checkBalance.js` and `testTransfer.js` removed; their key is leaked.**
Both scripts embedded a private key. Deleting them does not remove it from git
history, so treat that key as compromised: never fund or reuse its account.

**2026-10-26 — Phase 5 implemented: 3-tier RBAC + `GET /api/users/status`.**
`Admin` was migrated to `SuperAdmin` (only `admin`) or `Subscriber`
(`admin1`-`admin5`) by `scripts/migrateRoles.js`. `GET /api/users/status`
combines DB state with on-chain reads: `balance` (ETH) and `nftCount`
(`balanceOf`, i.e. tokens actually held). Two RPC calls per user — acceptable for
single-digit user counts, revisit with caching when that changes. `lastLoginAt`
was added to the User schema and is written on every successful login.
Upload/edit/mint now accept `SuperAdmin` + `Subscriber`; user administration is
`SuperAdmin` only. Tests: 24 passing (was 18).

**2026-10-26 — 3-tier RBAC instead of a boolean admin flag.**
`admin` becomes `SuperAdmin` (only role that can list/deactivate users and read
other users' status), `admin1`-`admin5` become `Subscriber` (sell + mint), public
sign-ups stay `Client` (read-only). Rejected: keeping `Admin` and adding a
`canManageUsers` flag — roles are already in the JWT and `requireRole` is
multi-role, so a third enum value costs less than a parallel permission system.

**2026-10-26 — Bid/buy/transfer deferred out of the RBAC phase.**
Those capabilities have no contract support (only `mint` exists) and no NFT
ownership field in Mongo. Mixing them into an RBAC change would ship half a
marketplace. They stay in Phase 6 with their own design.

**2026-10-26 — `@openzeppelin/contracts` pinned to exactly `5.0.2`.**
`^5.0.2` resolves to 5.6.x, which requires `pragma ^0.8.24` and the Cancun
`mcopy` opcode; the project compiles with solc 0.8.20 / EVM `shanghai`, so the
build fails with `HHE909` / `Function "mcopy" not found`. Pinning beats bumping
the compiler because it keeps the deployed bytecode target unchanged.

**2026-10-26 — Local disk storage remains the default; Pinata is opt-in.**
Requiring a Pinata JWT to upload would make first-run setup depend on a paid
third party. Trade-off accepted: token URIs are only valid while the API serves
`/uploads` and `/metadata`.

## How to continue

1. Read [architecture.md](architecture.md) for the moving parts.
2. Pick the next item from *Known gaps* or *Phases*.
3. Design first if the change touches the contract or the data model.
4. Update: this file (status + decision), `api.md` (endpoints), `rbac.md`
   (permissions) in the same commit.
