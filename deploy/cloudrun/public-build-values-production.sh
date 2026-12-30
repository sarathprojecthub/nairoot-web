#!/usr/bin/env bash
# Prints the six PUBLIC Firebase web values for PRODUCTION (nairoot-app) as KEY=VALUE lines, read (GET only) from the Firebase management API.
# These ship in every client bundle and are not secrets. Nothing else is read.
set -euo pipefail
G="${GCLOUD:-$HOME/google-cloud-sdk/bin/gcloud}"; P=nairoot-app; APP_ID="1:289843251959:web:9e35593dd62f5494aaa1f2"
curl -sS -H "Authorization: Bearer $($G auth print-access-token)" -H "x-goog-user-project: $P" \
  "https://firebase.googleapis.com/v1beta1/projects/$P/webApps/$APP_ID/config" | python3 -c '
import json,sys
d=json.load(sys.stdin); m={"API_KEY":"apiKey","AUTH_DOMAIN":"authDomain","PROJECT_ID":"projectId","STORAGE_BUCKET":"storageBucket","MESSAGING_SENDER_ID":"messagingSenderId","APP_ID":"appId"}
for k,v in m.items():
    if not d.get(v): sys.exit("missing "+v)
    print(f"NEXT_PUBLIC_FIREBASE_{k}={d[v]}")'
