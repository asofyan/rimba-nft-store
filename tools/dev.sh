#!/usr/bin/env bash
# Run the whole Rimba NFT Store stack locally: MongoDB, Hardhat node, API and website.
#   tools/dev.sh setup                          first run on a computer (installs, creates .env)
#   tools/dev.sh start | stop | restart | status
#
# Expects both repositories side by side, in folders named "backend" and "frontend". Data, logs and
# PID files are kept beside them (.local, .logs, .run), outside git.
#   FRONTEND_DIR   other location of the frontend
#   MONGOD         path of the mongod program
# Local development only. For a server see docs/deployment.md.
set -uo pipefail

BACKEND="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ROOT="$(dirname "$BACKEND")"
FRONTEND="${FRONTEND_DIR:-$ROOT/frontend}"
RUN="$ROOT/.run"
LOG="$ROOT/.logs"
DATA="$ROOT/.local/mongo-data"

die() { echo "$*" >&2; exit 1; }

# True when something accepts connections on this port (IPv4 or IPv6).
listening() { (exec 3<>"/dev/tcp/localhost/$1") 2>/dev/null; }

wait_for() { # port, seconds
  for _ in $(seq 1 "$2"); do listening "$1" && return 0; sleep 1; done
  return 1
}

find_mongod() {
  if [ -n "${MONGOD:-}" ]; then echo "$MONGOD"; return; fi
  if command -v mongod; then return; fi
  ls "$ROOT"/.local/mongodb-*/bin/mongod 2>/dev/null | head -1
}

check_setup() {
  [ -d "$FRONTEND" ] || die "Frontend not found: $FRONTEND (set FRONTEND_DIR)"
  [ -f "$BACKEND/.env" ] && [ -d "$BACKEND/node_modules" ] && [ -d "$FRONTEND/node_modules" ] \
    || die "Not set up yet. Run: $0 setup"
}

setup() {
  node -e 'const [a, b] = process.versions.node.split("."); process.exit(a > 22 || (a == 22 && b >= 13) ? 0 : 1)' \
    || die "Node.js 22.13 or newer is required"
  [ -d "$FRONTEND" ] || die "Frontend not found: $FRONTEND (set FRONTEND_DIR)"
  (cd "$BACKEND" && npm ci) && (cd "$FRONTEND" && npm ci) || die "npm ci failed"
  if [ -f "$BACKEND/.env" ]; then
    echo ".env    : kept"
  else
    local secret
    secret="$(node -p 'require("crypto").randomBytes(32).toString("hex")')"
    (umask 077 && sed "s/^JWT_SECRET=.*/JWT_SECRET=$secret/" "$BACKEND/.env.example" > "$BACKEND/.env")
    echo ".env    : created with a new JWT_SECRET"
  fi
  if ! listening 27017 && [ -z "$(find_mongod)" ]; then
    echo "mongod  : not found. Install MongoDB 7 or start it with Docker (see README.md)"
  fi
  echo "Next: $0 start, then create an admin with scripts/createAdmin.js (see README.md)"
}

start_mongo() {
  if listening 27017; then echo "mongod  : already running"; return; fi
  local mongod
  mongod="$(find_mongod)"
  [ -n "$mongod" ] || { echo "mongod  : not found. Install MongoDB 7 or set MONGOD"; return 1; }
  mkdir -p "$DATA"
  if "$mongod" --dbpath "$DATA" --bind_ip 127.0.0.1 --port 27017 --logpath "$LOG/mongod.log" --fork >/dev/null 2>&1; then
    echo "mongod  : started (127.0.0.1:27017)"
  else
    echo "mongod  : FAILED, see $LOG/mongod.log"; return 1
  fi
}

start_chain() {
  if listening 8545; then echo "chain   : already running"; return; fi
  (cd "$BACKEND/eth-nft" && nohup npx hardhat node > "$LOG/chain.log" 2>&1 < /dev/null & echo $! > "$RUN/chain.pid")
  wait_for 8545 60 || { echo "chain   : FAILED, see $LOG/chain.log"; return 1; }
  echo "chain   : started (127.0.0.1:8545, chainId 1337)"
}

# The local chain is empty after every restart, so the contracts are deployed again when missing.
deploy_contracts() {
  local address
  address="$(grep -E '^COLLECTION_ADDRESS=.' "$BACKEND/.env" | cut -d= -f2)"
  if [ -n "$address" ] && curl -s -H 'Content-Type: application/json' http://127.0.0.1:8545 \
      -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"eth_getCode\",\"params\":[\"$address\",\"latest\"]}" \
      | grep -q '"result":"0x[0-9a-fA-F]'; then echo "contract: ok ($address)"; return; fi
  (cd "$BACKEND/eth-nft" && npx hardhat run scripts/deploy.js --network local 2>&1 | sed 's/^/contract: /')
}

start_backend() {
  if listening 3000; then echo "backend : already running"; return; fi
  (cd "$BACKEND" && nohup npm run dev > "$LOG/backend.log" 2>&1 < /dev/null & echo $! > "$RUN/backend.pid")
  wait_for 3000 40 || { echo "backend : FAILED, see $LOG/backend.log"; return 1; }
  echo "backend : http://localhost:3000 (API docs: /docs)"
}

start_frontend() {
  if listening 3001; then echo "frontend: already running"; return; fi
  (cd "$FRONTEND" && nohup npm start > "$LOG/frontend.log" 2>&1 < /dev/null & echo $! > "$RUN/frontend.pid")
  wait_for 3001 60 || { echo "frontend: FAILED, see $LOG/frontend.log"; return 1; }
  echo "frontend: http://localhost:3001"
}

# Matches full paths, so other projects on this computer are left alone.
stop_all() {
  pkill -f "$FRONTEND/node_modules/.bin/vite"
  pkill -f "$BACKEND/node_modules/.bin/nodemon server.js"
  pkill -f "$BACKEND/node_modules/.bin/hardhat node"
  pkill -f "mongod .*$DATA"
  rm -f "$RUN"/*.pid
  sleep 2
  echo "all services stopped"
}

status_all() {
  local entry
  for entry in "27017 mongod" "8545 chain" "3000 backend" "3001 frontend"; do
    if listening "${entry%% *}"; then echo "✔ ${entry#* } (${entry%% *})"; else echo "✘ ${entry#* } (${entry%% *})"; fi
  done
}

start_all() {
  check_setup
  mkdir -p "$RUN" "$LOG"
  start_mongo && start_chain && deploy_contracts && start_backend && start_frontend
  local result=$?
  echo
  status_all
  return $result
}

case "${1:-}" in
  setup)   setup ;;
  start)   start_all ;;
  stop)    stop_all ;;
  restart) stop_all; start_all ;;
  status)  status_all ;;
  *)       die "usage: $0 {setup|start|stop|restart|status}" ;;
esac
