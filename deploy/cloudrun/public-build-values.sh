#!/usr/bin/env bash
# Prints the six PUBLIC Firebase web values for the staging project as KEY=VALUE lines, read from the validator that pins them
# (src/lib/server/stagingEnvironment.ts). These ship inside every client bundle and are not secrets. Nothing else is read.
set -euo pipefail
f="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)/src/lib/server/stagingEnvironment.ts"
for k in API_KEY AUTH_DOMAIN STORAGE_BUCKET MESSAGING_SENDER_ID APP_ID; do
  v="$(sed -nE "s/^[[:space:]]*NEXT_PUBLIC_FIREBASE_${k}: '([^']+)',.*/\1/p" "$f" | head -1)"
  [ -n "$v" ] || { echo "could not read NEXT_PUBLIC_FIREBASE_${k}" >&2; exit 1; }
  echo "NEXT_PUBLIC_FIREBASE_${k}=$v"
done
echo "NEXT_PUBLIC_FIREBASE_PROJECT_ID=nairroot-staging"
