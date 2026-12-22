# RBAC — Roles and Permissions

## Role model

Three tiers. One privileged user is provisioned from the CLI; everyone else
registers as a plain `Client` and cannot escalate themselves.

| Role | Who | Intent |
|---|---|---|
| `SuperAdmin` | `admin` (seeded) | Operator. Full control, including visibility into other users' status |
| `Subscriber` | seeded users, and everyone who first signs in with a wallet | Seller/member. May list and mint NFTs, but sees only its own wallet |
| `Client` | anyone via `POST /register` | Browses, and trades after linking a wallet. Cannot upload |

`role` lives in `models/User.js` (`enum`, default `Client`) and is copied into
the JWT payload at login.

Some actions also need a **linked wallet** (`User.walletAddress`), checked by `middleware/requireWallet.js`.
It reads the account from MongoDB on every request, so a deactivated account is refused at once. `ethAddress`
is typed by the user and must never be used for authorization.

### Status

| Step | Status |
|---|---|
| Two-role model (`Admin` / `Client`) | ✅ replaced by the 3-tier model |
| Three-role model (`SuperAdmin` / `Subscriber` / `Client`) | ✅ done — `models/User.js` enum |
| `GET /api/users/status` (superadmin user-status view) | ✅ done — `routes/userRoutes.js` |

Verified by `npm test`: SuperAdmin can read user data, Subscriber gets `403` on
every user-administration route but `201` on upload/edit, Client gets `403` on
both.

## Permission matrix

| Capability | SuperAdmin | Subscriber | Client | Endpoint |
|---|---|---|---|---|
| Login / register | ✅ | ✅ | ✅ | `POST /login`, `POST /register`, `/api/auth/siwe/*` |
| Link a wallet | ✅ | ✅ | ✅ | `POST /api/auth/siwe/link` |
| List, offer (linked wallet) | ✅ | ✅ | ✅ | `POST /api/orders/prepare`, `POST /api/orders` |
| Read orders, activity, statistics | ✅ | ✅ | ✅ | public `GET` routes |
| Browse gallery (also without login) | ✅ | ✅ | ✅ | `GET /api/nfts`, `GET /api/nfts/:id` |
| Own wallet balance | ✅ | ✅ | ✅ | `GET /api/wallet/balance` |
| Edit own profile | ✅ | ✅ | ✅ | `PUT /api/users` |
| Sell: upload asset | ✅ | ✅ | ❌ 403 | `POST /api/nfts` |
| Edit listing | ✅ | own uploads | ❌ 403 | `PUT /api/nfts/:id` |
| Claim a mint (linked wallet) | own uploads | own uploads | ❌ 403 | `POST /api/nfts/:id/mint` |
| List active users | ✅ | ❌ 403 | ❌ 403 | `GET /api/users` |
| View user status (balance, NFT count, last login) | ✅ | ❌ 403 | ❌ 403 | `GET /api/users/status` |
| List deactivated users | ✅ | ❌ 403 | ❌ 403 | `GET /api/users/inactive` |
| Deactivate / reactivate a user | ✅ | ❌ 403 | ❌ 403 | `DELETE /api/users/:id`, `PUT /api/users/:id/reactivate` |
| Buy, accept, cancel, transfer | wallet | wallet | wallet | on chain, no API route |

Deliberate gaps (documented so nobody assumes otherwise):

- Edit is scoped to `NFT.uploadedBy` by `canManage()` in `routes/nftRoutes.js`. Records without an uploader
  can only be edited by a SuperAdmin, and nobody can mint them.
- Only the uploader can claim a mint, not even a SuperAdmin: the indexer links a token only when the
  uploader's wallet minted it.
- Nobody can move another user's assets. The server holds no key and every trade needs a wallet signature.

## Enforcement points

RBAC is enforced in exactly one place — the API. UI checks are cosmetic.

| Layer | File | Mechanism |
|---|---|---|
| Primitive | `middleware/authenticateToken.js` | `requireRole(...roles)` after `authenticateToken` |
| User management | `routes/userRoutes.js` | `requireRole('SuperAdmin')` on the four admin routes |
| NFT write paths | `routes/nftRoutes.js` | `requireRole('SuperAdmin','Subscriber')` on upload, edit, mint claim |
| Wallet | `middleware/requireWallet.js` | Linked wallet and active account, read from the DB |
| Token issuance | `services/session.js` | Role comes from the DB record, never from the request body |
| Frontend (cosmetic) | `frontend/src/auth.js` | `hasRole()`, `isSuperAdmin()`, `canSell()` drive nav/buttons only |

`requireRole` is variable-argument, so adding a role to an existing endpoint is
a one-line change. Example:

```js
router.post('/nfts/:id/mint', authenticateToken, requireRole('SuperAdmin', 'Subscriber'), handler);
```

### Why the role is in the token

Pros: no DB read per request. Cons: a role change (or deactivation) is not felt
until the token expires — max **1 hour**. If instant revocation becomes a
requirement, either shorten the TTL, or look the user up per request and compare
`role`/`isActive`.

## Provisioning and migration

```bash
# Seed a privileged user (defaults to SuperAdmin when role is omitted)
node scripts/createAdmin.js admin s3cret 0x90F8bf6A479f320ead074411a4B0e7944Ea8c9C1
node scripts/createAdmin.js admin1 s3cret 0xFFcf8FDEE72ac11b5c542428B35EEF5769C409f0 Subscriber

# One-off, idempotent: Admin -> SuperAdmin (for 'admin'), other Admins -> Subscriber
node scripts/migrateRoles.js           # add --dry-run to preview
```

Rules of thumb:

- Never add a back door that lets `/register` set a role.
- After changing roles in the DB, users must log in again to receive a token
  with the new role.
- Seeded users must link a wallet before they can mint or trade.

## Adding a new role — checklist

1. Extend the `enum` in `models/User.js`.
2. Add a row to the permission matrix above.
3. Update the `requireRole(...)` lists on the affected routes.
4. Update the frontend helpers (`hasRole`, `canSell`, `isSuperAdmin`) and the
   nav/route guards so the UI matches.
5. Add a test for: allowed → 2xx, one role below → `403`.
6. Log the decision in `development-state.md`.
