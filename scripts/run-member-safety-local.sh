#!/usr/bin/env bash
set -euo pipefail
export FIREBASE_ADMIN_PROJECT_ID=demo-nairoot-safety
export DEV_ADMIN_ENABLED=true
export MEMBER_PHOTO_GRANT_KEY="$(node -p 'require("node:crypto").randomBytes(32).toString("hex")')"
export MEMBER_PHOTO_DELIVERY_ORIGIN=http://127.0.0.1:3134
./node_modules/.bin/next start --hostname 127.0.0.1 --port 3134 &
server_pid=$!
trap 'kill "$server_pid" 2>/dev/null || true' EXIT
for attempt in {1..30}; do
  if curl --silent --max-time 1 -o /dev/null http://127.0.0.1:3134; then
    break
  fi
  sleep 1
done
./node_modules/.bin/tsx --test scripts/test-member-safety.ts
./node_modules/.bin/tsx --test scripts/smoke-member-api.ts
