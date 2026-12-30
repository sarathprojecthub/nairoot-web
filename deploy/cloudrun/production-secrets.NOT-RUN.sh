#!/usr/bin/env bash
# Adds the three PRODUCTION secret values to nairoot-host-prod. Run by the OWNER in their own terminal; values are typed at hidden prompts,
# never echoed, never written to disk, never passed as arguments. NOT RUN by the assistant.
#   ./production-secrets.NOT-RUN.sh
set -euo pipefail
G="${GCLOUD:-$HOME/google-cloud-sdk/bin/gcloud}"; HOST=nairoot-host-prod; CLOUD="${CLOUDINARY_CLOUD_NAME:-dxee0x4hf}"
[ "$($G projects describe "$HOST" --format='value(projectNumber)')" = 223850111959 ] || { echo "refusing: wrong project"; exit 1; }
for n in CLOUDINARY_API_KEY CLOUDINARY_API_SECRET MEMBER_PHOTO_GRANT_KEY; do
  c="$($G secrets versions list "prod-$n" --project="$HOST" --format='value(name)' | wc -l | tr -d ' ')"
  [ "$c" = 0 ] || { echo "prod-$n already has $c version(s); refusing to add another without review"; exit 1; }
done
echo "Enter the NEW production Cloudinary RUNTIME key for cloud '$CLOUD' (scoped to bandhan/; NOT the staging key, NOT an operator key)."
read -r -p "API key (digits): " K; [[ "$K" =~ ^[0-9]{10,20}$ ]] || { echo "unexpected key format"; exit 1; }
read -r -s -p "API secret (hidden): " S; echo
cl() { curl -sS -o /dev/null -w '%{http_code}' -u "$K:$S" "https://api.cloudinary.com/v1_1/$CLOUD/$1"; }
echo "ping: $(cl ping)  (expect 200)"
echo "list bandhan/ (runtime key should be allowed): $(cl 'resources/image/upload?prefix=bandhan/&max_results=1')"
echo "list nairroot-staging/ (expect 401/403 if the key is folder-scoped; 200 means NOT isolated): $(cl 'resources/image/upload?prefix=nairroot-staging/&max_results=1')"
read -r -p "Store these as prod-CLOUDINARY_API_KEY/SECRET? type 'store' to continue: " a; [ "$a" = store ] || { echo stopped; exit 1; }
printf %s "$K" | $G secrets versions add prod-CLOUDINARY_API_KEY --project="$HOST" --data-file=-
printf %s "$S" | $G secrets versions add prod-CLOUDINARY_API_SECRET --project="$HOST" --data-file=-
unset K S
openssl rand -hex 32 | tr -d '\n' | $G secrets versions add prod-MEMBER_PHOTO_GRANT_KEY --project="$HOST" --data-file=-
echo "done: 3 secrets, 1 version each. Tell the assistant 'secrets stored'."
