#!/usr/bin/env bash
# Staging build, deploy, verify, rollback and emergency stop for Cloud Run (Mumbai, min 0, max 1). NOT RUN. Same convention as
# staging-setup.NOT-RUN.sh: name a step to see its commands (dry); RUN=1 executes that step. Needs the setup steps done first and
# the owner's explicit approval for billing and for each deploy. Production, Railway and Interview Copilot are never referenced.
set -euo pipefail
G="${GCLOUD:-$HOME/google-cloud-sdk/bin/gcloud}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$HERE/../.." && pwd)"
HOST=nairoot-host-staging
HOST_NUMBER=906318719354
REGION=asia-south1
SERVICE=nairoot-web-staging
AR="$REGION-docker.pkg.dev/$HOST/web/nairoot-web-staging"
RUNTIME_SA="web-runtime@$HOST.iam.gserviceaccount.com"
BUILD_SA="projects/$HOST/serviceAccounts/build-staging@$HOST.iam.gserviceaccount.com"
CTX="${CTX:-$HOME/NairRoot-build-context}"          # must not exist; created by step d1
DIGEST="${DIGEST:-}"                                   # sha256:... from step d2
SECRET_VERSION="${SECRET_VERSION:-1}"                  # pinned, never "latest"

run() { echo "+ $*"; [ "${RUN:-0}" = 1 ] && "$@" || true; }
hdr() { echo; echo "== $1"; }

d1_context() {  # no network, no credentials; fails closed on any non-allowlisted file or secret pattern
  "$HERE/make-build-context.sh" "$CTX"
}

d2_build() {  # uploads the checked context and builds in Cloud Build, Mumbai, default machine type
  local v; v="$("$HERE/public-build-values.sh")"; get() { sed -n "s/^NEXT_PUBLIC_FIREBASE_$1=//p" <<<"$v"; }
  run $G builds submit "$CTX" --project="$HOST" --region="$REGION" --config="$HERE/cloudbuild.yaml" \
    --service-account="$BUILD_SA" --gcs-source-staging-dir="gs://$HOST-build-src/source" --default-buckets-behavior=regional-user-owned-bucket \
    --substitutions="_API_KEY=$(get API_KEY),_AUTH_DOMAIN=$(get AUTH_DOMAIN),_PROJECT_ID=$(get PROJECT_ID),_STORAGE_BUCKET=$(get STORAGE_BUCKET),_SENDER_ID=$(get MESSAGING_SENDER_ID),_APP_ID=$(get APP_ID)"
  echo "# Then record the image digest and pass it to d3:"
  echo "#   $G artifacts docker images list $AR --project=$HOST --include-tags --format='value(version,tags)' | head -3"
}

d3_deploy() {  # DEPLOY_EXTRA="--no-traffic --tag=next" deploys a revision that gets no traffic until you shift it (preferred)
  [ -n "$DIGEST" ] || { echo "export DIGEST=sha256:... (from d2) first"; return 1; }
  local origin="https://$SERVICE-$HOST_NUMBER.$REGION.run.app"   # expected URL form; d4 checks the real one
  run $G run deploy "$SERVICE" --project="$HOST" --region="$REGION" --image="$AR@$DIGEST" \
    --service-account="$RUNTIME_SA" --allow-unauthenticated --ingress=all \
    --min-instances=0 --max-instances=1 --concurrency=10 --cpu=1 --memory=1Gi --timeout=30 --cpu-throttling --no-cpu-boost \
    --labels=env=staging,app=nairoot-web ${DEPLOY_EXTRA:-} \
    --set-env-vars="APP_ENV=staging,FIREBASE_ADMIN_AUTH_MODE=cloud-run-adc,FIREBASE_ADMIN_PROJECT_ID=nairroot-staging,FIREBASE_ADMIN_CLIENT_EMAIL=$RUNTIME_SA,CLOUDINARY_CLOUD_NAME=dxee0x4hf,CLOUDINARY_STAGING_SHARED_CLOUD=true,CLOUDINARY_STAGING_ASSET_NAMESPACE=nairroot-staging,MEMBER_PHOTO_DELIVERY_ORIGIN=$origin,RATE_LIMIT_TRUSTED_PROXY_HOPS=1,$(sed -n 's/^\(NEXT_PUBLIC_FIREBASE_[A-Z_]*=.*\)$/\1/p' <("$HERE/public-build-values.sh") | paste -sd, -)" \
    --set-secrets="CLOUDINARY_API_KEY=staging-CLOUDINARY_API_KEY:$SECRET_VERSION,CLOUDINARY_API_SECRET=staging-CLOUDINARY_API_SECRET:$SECRET_VERSION,MEMBER_PHOTO_GRANT_KEY=staging-MEMBER_PHOTO_GRANT_KEY:$SECRET_VERSION"
}

d4_verify() {  # read-only
  hdr "URL and scaling as deployed (expect min 0, max 1, concurrency 10, SA web-runtime, region asia-south1)"
  $G run services describe "$SERVICE" --project="$HOST" --region="$REGION" \
    --format='yaml(status.url,spec.template.metadata.annotations,spec.template.spec.containerConcurrency,spec.template.spec.serviceAccountName)'
  hdr "health"; curl -sS -o /dev/null -w 'status=%{http_code} total=%{time_total}s\n' "$($G run services describe "$SERVICE" --project="$HOST" --region="$REGION" --format='value(status.url)')/api/health"
  hdr "billing stayed off on the Firebase projects (must print False, False)"
  for p in nairroot-staging nairoot-app; do $G billing projects describe "$p" --format='value(billingEnabled)'; done
}

d5_rollback() {  # PREV=<previous revision name> from: gcloud run revisions list
  [ -n "${PREV:-}" ] || { echo "export PREV=<revision name>"; return 1; }
  run $G run services update-traffic "$SERVICE" --project="$HOST" --region="$REGION" --to-revisions="$PREV=100"
}

e1_emergency_close() {  # FAST stop (measured 2026-12-29: public requests fail within ~4 s). Keeps the service, image and secrets.
  run $G run services update "$SERVICE" --project="$HOST" --region="$REGION" --ingress=internal
}
e1b_reopen() {  # undo e1 (measured: serving again within ~20 s)
  run $G run services update "$SERVICE" --project="$HOST" --region="$REGION" --ingress=all
}
e1c_remove_public_invoker() {  # SLOW backup: removing allUsers took about 12 minutes to take effect when measured. Do not rely on it alone.
  run $G run services remove-iam-policy-binding "$SERVICE" --project="$HOST" --region="$REGION" --member=allUsers --role=roles/run.invoker
}
e2_emergency_delete() {  # removes the service entirely
  run $G run services delete "$SERVICE" --project="$HOST" --region="$REGION" --quiet
}
e3_emergency_unlink_billing() {  # last resort: halts every paid service on the host (not the Firebase projects)
  run $G billing projects unlink "$HOST"
}

if [ "$#" -eq 0 ]; then echo "Steps:"; declare -F | awk '{print "  "$3}' | grep -E '^  [de][0-9]'; exit 0; fi
for step in "$@"; do "$step"; done
