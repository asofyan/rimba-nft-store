# Deployment

How to put the marketplace on a server with **Base Sepolia**, a test network. `nft.example.com` (website) and
`api.example.com` (API) stand for your own domains.

> 📋 **Not carried out yet.** The steps follow from the code, and the API was checked with production dependencies
> on a local chain. Base Sepolia, Pinata and the server files below have not been tried. Correct this page while
> doing the first deployment.
>
> **No mainnet before an external security audit.** The code also only supports chains 1337 and 84532.

## What you need

- A Linux server with Node.js 22.13+, MongoDB 7, nginx (or another reverse proxy) and HTTPS certificates
- Two domains or subdomains, for the website and the API
- A Pinata account and its JWT. Outside localhost the API does not start without `PINATA_JWT`
- A Base Sepolia RPC URL for the server. `https://sepolia.base.org` works for browsers but is rate limited
- A **new** wallet for deploying, with a little Base Sepolia ETH, and an address that receives the marketplace fee

Rules for secrets, because both repositories are public:

- Never commit `.env`, keys, passwords, or RPC URLs that contain an API key.
- The deployer key stays on your own computer. The server never needs a private key.
- Use new values on the server. Do not copy the local `JWT_SECRET` or the `admin123` example password.
- The key that starts with `0xef552a` in the git history is leaked. Never send funds to its account.

## 1. Deploy the contract (your own computer)

Seaport and WETH already exist on Base Sepolia. The script checks that, then deploys only `RimbaCollection`.

```bash
cd backend/eth-nft
read -rs DEPLOYER_PRIVATE_KEY && export DEPLOYER_PRIVATE_KEY   # paste the key; it is not shown or saved
export BASE_SEPOLIA_RPC_URL=https://sepolia.base.org
export MARKETPLACE_FEE_RECIPIENT=0xYourFeeAddress
ENV_FILE=$HOME/rimba-sepolia.env npx hardhat run scripts/deploy.js --network baseSepolia
unset DEPLOYER_PRIVATE_KEY
```

`ENV_FILE` keeps your local `backend/.env` unchanged. The new file holds five public values for step 2:
`CHAIN_ID`, `COLLECTION_ADDRESS`, `WETH_ADDRESS`, `INDEXER_START_BLOCK` and `MARKETPLACE_FEE_RECIPIENT`.

Run it once. Every run creates a new, empty collection.

## 2. API (server)

```bash
git clone https://github.com/asofyan/rimba-nft-store.git /srv/rimba/backend
cd /srv/rimba/backend
npm ci --omit=dev
cp .env.example .env && chmod 600 .env
```

Set these in `.env`, and add the five values from step 1:

```dotenv
NODE_ENV=production
PORT=3000
PROJECT_URL=https://api.example.com
CORS_ORIGIN=https://nft.example.com
APP_URL=https://nft.example.com
TRUST_PROXY=1
MONGO_URI=mongodb://127.0.0.1:27017/rimba-nft-store
JWT_SECRET=<openssl rand -hex 32>
RPC_URL=<your RPC URL; it may contain an API key>
PUBLIC_RPC_URL=https://sepolia.base.org
INDEXER_CONFIRMATIONS=5
PINATA_JWT=<your Pinata JWT>
```

- `PUBLIC_RPC_URL` is sent to every visitor, so it must not contain an API key.
- `TRUST_PROXY` is the number of proxies in front of the API. Use `2` with Cloudflare in front of nginx. A wrong
  number breaks the rate limits.
- Keep MongoDB and port 3000 closed to the internet.
- Run **one** API process. Two indexers on one database are not supported.

Create the first admin, with a leading space so that most shells leave the password out of their history:

```bash
 node scripts/createAdmin.js admin '<long password>' 0xYourAddress
```

Example service, `/etc/systemd/system/rimba-api.service`:

```ini
[Unit]
Description=Rimba NFT Store API
After=network-online.target mongod.service

[Service]
User=rimba
WorkingDirectory=/srv/rimba/backend
ExecStart=/usr/bin/node server.js
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
```

The `rimba` user needs write access to `uploads/` and `metadata/`.

## 3. Website

```bash
git clone https://github.com/asofyan/rimba-nft-frontend.git /srv/rimba/frontend
cd /srv/rimba/frontend
npm ci
cat > .env.production.local <<'ENV'
VITE_API_URL=https://api.example.com
VITE_FEE_RECIPIENT=0xYourFeeAddress
VITE_COLLECTION_ADDRESS=0xCollectionFromStep1
ENV
npm run build      # static files in build/
```

The values are fixed in the build, so build again after changing one. Without both addresses the site refuses to
mint or trade on a public chain.

## 4. nginx

```nginx
server {
    listen 443 ssl;
    server_name nft.example.com;
    # ssl_certificate …; ssl_certificate_key …;
    root /srv/rimba/frontend/build;
    location / { try_files $uri /index.html; }
}

server {
    listen 443 ssl;
    server_name api.example.com;
    # ssl_certificate …; ssl_certificate_key …;
    client_max_body_size 6m;      # images may be 5 MB
    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

## 5. Check

1. `curl https://api.example.com/api/config` shows chain `84532` and the addresses from step 1.
2. The API log has no lines that start with `Indexer:`.
3. Opening `https://nft.example.com/nfts` directly works, also after a reload.
4. With MetaMask on Base Sepolia: sign in, upload, mint, list, buy with a second wallet, make and accept an offer.
   Compare the payouts on a block explorer.
5. The image and metadata links of the minted NFT point to IPFS.
6. Watch how long the indexer takes; reading all Seaport events may be slow (gap 4 in
   [development-state.md](development-state.md)).

## Updating and backups

- Release the API and the website together: `git pull`, `npm ci` with the same options, build the website, restart
  the API.
- Back up MongoDB daily with `mongodump`. Orders and users exist only there; tokens and past sales are on chain.
- Changing `JWT_SECRET` logs everybody out.
