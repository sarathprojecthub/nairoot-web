#!/usr/bin/env bash
# Builds the Cloud Build source directory from COMMITTED files only, then refuses to continue unless it passes an allowlist and a
# secret scan. Untracked and ignored files (.env.local, QA files, keystores, scratch notes) cannot enter because `git archive`
# reads the commit, not the working tree. Makes no network call and uses no credentials.
#
#   deploy/cloudrun/make-build-context.sh <new-empty-destination-dir>
set -euo pipefail

dest="${1:?usage: make-build-context.sh <destination directory that does not exist yet>}"
repo="$(git rev-parse --show-toplevel)"
here="$repo/deploy/cloudrun"
[ ! -e "$dest" ] || { echo "REFUSED: $dest already exists; choose a new path." >&2; exit 2; }

if ! git -C "$repo" diff --quiet || ! git -C "$repo" diff --cached --quiet; then
  echo "NOTE: uncommitted changes exist. They are NOT in the build context (only commit $(git -C "$repo" rev-parse --short HEAD) is)." >&2
fi

mkdir -p "$dest"
git -C "$repo" archive --format=tar HEAD | tar -x -C "$dest"
# Documentation, scripts and deploy tooling are not needed to build the image.
rm -rf "$dest/deploy" "$dest/scripts"
rm -f "$dest/vercel.json"   # Vercel-only build-skip guard, not an image input
find "$dest" -maxdepth 1 -type f -name '*.md' -delete
# Unit tests carry fixtures (fake secrets, sample keys) and are not part of the image.
find "$dest/src" -type f \( -name '*.test.ts' -o -name '*.test.tsx' \) -delete
cp "$here/gcloudignore.template" "$dest/.gcloudignore"

fail=0
say() { echo "BLOCKED: $*" >&2; fail=1; }

# 1. Allowlist: every file must be a known build input. Anything else (a stray key, notes, a new top-level file) stops the run.
allowed='^(package\.json|package-lock\.json|Dockerfile|\.dockerignore|\.gitignore|\.gcloudignore|next\.config\.ts|tsconfig\.json|eslint\.config\.mjs|postcss\.config\.mjs|next-env\.d\.ts)$|^(public|src)/[^[:space:]]+$|^contracts/member-api\.v1\.json$'
while IFS= read -r f; do
  [[ "$f" =~ $allowed ]] || say "path not on the allowlist: $f"
done < <(cd "$dest" && find . -type f | sed 's|^\./||' | sort)

# 2. Forbidden names, even inside allowlisted folders.
while IFS= read -r f; do say "forbidden file name: ${f#"$dest"/}"; done < <(find "$dest" -type f \( \
  -iname '.env*' -o -iname '*.pem' -o -iname '*.p12' -o -iname '*.pfx' -o -iname '*.jks' -o -iname '*.keystore' -o -iname '*.key' \
  -o -iname 'accounts*.json' -o -iname 'google-services*.json' -o -iname 'GoogleService-Info.plist' -o -iname '*service-account*' \
  -o -iname 'application_default_credentials*' -o -iname '*.tfstate' -o -iname 'id_rsa*' -o -iname '*.log' -o -iname '*.apk' -o -iname '*.aab' \))

# 3. Content scan. Reports file:line and the rule name only, never the matched text.
rules=(
  'private key block|-----BEGIN [A-Z ]*PRIVATE KEY-----'
  'service-account key field|"private_key"[[:space:]]*:'
  'Cloudinary secret assignment|CLOUDINARY_API_SECRET[[:space:]]*[=:][[:space:]]*["'\'']?[A-Za-z0-9_-]{8,}'
  'Cloudinary URL with credentials|cloudinary://[0-9]+:[A-Za-z0-9_-]+@'
  'photo grant key assignment|MEMBER_PHOTO_GRANT_KEY[[:space:]]*=[[:space:]]*["'\'']?[A-Za-z0-9+/_=-]{16,}'
  'dev admin secret assignment|DEV_ADMIN_SECRET[[:space:]]*=[[:space:]]*["'\'']?[A-Za-z0-9+/_=-]{8,}'
  'Firebase Admin key assignment|FIREBASE_ADMIN_PRIVATE_KEY[[:space:]]*=[[:space:]]*["'\'']?[^[:space:]]{16,}'
  'Google API key|AIza[0-9A-Za-z_-]{35}'
  'Google OAuth access token|ya29\.[0-9A-Za-z_-]{20,}'
  'Google OAuth refresh token|1//[0-9A-Za-z_-]{30,}'
  'AWS access key id|AKIA[0-9A-Z]{16}'
  'GitHub token|gh[pousr]_[A-Za-z0-9]{30,}'
  'Slack token|xox[abprs]-[A-Za-z0-9-]{10,}'
  'Stripe live key|sk_live_[A-Za-z0-9]{16,}'
  'signed JWT|eyJ[A-Za-z0-9_-]{15,}\.eyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{10,}'
  'Expo or EAS token|(EXPO|EAS)_TOKEN[[:space:]]*=[[:space:]]*[A-Za-z0-9_-]{16,}'
)
for rule in "${rules[@]}"; do
  name="${rule%%|*}"; pattern="${rule#*|}"
  hits="$(cd "$dest" && grep -rInE --exclude-dir=node_modules -e "$pattern" . 2>/dev/null | cut -d: -f1,2 | sed 's|^\./||' || true)"
  # The staging validator pins the PUBLIC Firebase web API key for nairroot-staging (a client identifier shipped in every app).
  # Exempt that single known file from that single rule; any other file with such a key still blocks.
  [ "$name" != "Google API key" ] || hits="$(grep -vE '^src/lib/server/stagingEnvironment\.ts:[0-9]+$' <<<"$hits" || true)"
  [ -z "$hits" ] || { while IFS= read -r h; do say "$name at $h"; done <<<"$hits"; }
done

# 4. The Dockerfile must never copy env files and must take only public build arguments.
grep -nE 'COPY[^#]*\.env' "$dest/Dockerfile" >/dev/null 2>&1 && say "Dockerfile copies an env file"
bad_args="$(grep -E '^ARG ' "$dest/Dockerfile" | grep -vE '^ARG NEXT_PUBLIC_[A-Z_]+$' || true)"
[ -z "$bad_args" ] || say "Dockerfile has a non-public build argument"

if [ "$fail" -ne 0 ]; then
  echo "Build context FAILED the checks. Directory kept at $dest for inspection; do not submit it." >&2
  exit 1
fi

count="$(find "$dest" -type f | wc -l | tr -d ' ')"
bytes="$(du -sk "$dest" | cut -f1)"
echo "Build context OK: commit $(git -C "$repo" rev-parse --short HEAD), $count files, ${bytes} KiB, at $dest"
( cd "$dest" && find . -type f | sed 's|^\./||' | sort | shasum -a 256 | cut -c1-16 | sed 's/^/file-list fingerprint: /' )
