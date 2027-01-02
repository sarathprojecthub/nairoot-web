#!/usr/bin/env bash
# PRODUCTION build, deploy, verify, rollback and emergency stop for Cloud Run (Mumbai, min 0, max 1). NOT RUN. Name a step to see its
# commands (dry); RUN=1 executes that step. Needs production-setup steps done, secrets populated, the rollout plan gates met and the owner's
# explicit approval for EACH deploy. Never run against the staging host or the Firebase staging project.
set -euo pipefail
G="${GCLOUD:-$HOME/google-cloud-sdk/bin/gcloud}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
HOST="${HOST:-nairoot-host-prod}"; HOST_NUMBER="${HOST_NUMBER:-223850111959}"  # nairoot-host-prod (verified 2026-12-30); override only for a rehearsal
REGION=asia-south1; SERVICE=nairoot-web
AR="$REGION-docker.pkg.dev/$HOST/web/nairoot-web"
RUNTIME_SA="web-runtime@$HOST.iam.gserviceaccount.com"
BUILD_SA="projects/$HOST/serviceAccounts/build-prod@$HOST.iam.gserviceaccount.com"
CTX="${CTX:-$HOME/NairRoot-build-context-prod}"; DIGEST="${DIGEST:-}"; SECRET_VERSION="${SECRET_VERSION:-1}"
CLOUD_NAME="${CLOUDINARY_CLOUD_NAME:?export CLOUDINARY_CLOUD_NAME (the PRODUCTION Cloudinary cloud)}"
run() { echo "+ $*"; [ "${RUN:-0}" = 1 ] && "$@" || true; }
hdr() { echo; echo "== $1"; }

# Gate: no build or deploy until BOTH ₹100 budgets exist for this project and EXCLUDE credits (read-only; uses the staging host as API project).
budget_gate() {
  [ "$HOST" = nairoot-host-prod ] || return 0
  $G billing budgets list --billing-account=010F77-DA6416-394DF0 --billing-project="${BUDGET_API_PROJECT:-nairoot-host-staging}" --format=json | HOSTNUM="$HOST_NUMBER" python3 -c "
import json,os,sys
n='projects/'+os.environ['HOSTNUM']; ok_cap=ok_alert=False
for b in json.load(sys.stdin):
    f=b.get('budgetFilter',{}); u=b.get('amount',{}).get('specifiedAmount',{})
    if f.get('projects')!=[n] or f.get('creditTypesTreatment')!='EXCLUDE_ALL_CREDITS' or u.get('currencyCode')!='INR' or str(u.get('units'))!='100': continue
    if f.get('services') and b.get('spendCap',{}).get('outputState')=='CONFIGURED': ok_cap=True
    else: ok_alert=True
if not (ok_cap and ok_alert): sys.exit('refusing: need BOTH budgets (Cloud Run cap WITH spend cap configured + whole-project alert), INR 100, EXCLUDE_ALL_CREDITS, filtered to '+n+' (cap=%s alert=%s)'%(ok_cap,ok_alert))
print('budget gate OK')" || exit 1
}

d1_context() { budget_gate; "$HERE/make-build-context.sh" "$CTX"; }

d2_build() {
  budget_gate
  local v; v="$("$HERE/public-build-values-production.sh")"; get() { sed -n "s/^NEXT_PUBLIC_FIREBASE_$1=//p" <<<"$v"; }
  [ "$(get PROJECT_ID)" = nairoot-app ] || { echo "refusing: public values are not for nairoot-app"; return 1; }
  run $G builds submit "$CTX" --project="$HOST" --region="$REGION" --config="$HERE/cloudbuild.yaml" \
    --service-account="$BUILD_SA" --gcs-source-staging-dir="gs://$HOST-build-src/source" --default-buckets-behavior=regional-user-owned-bucket \
    --substitutions="_IMAGE=nairoot-web,_API_KEY=$(get API_KEY),_AUTH_DOMAIN=$(get AUTH_DOMAIN),_PROJECT_ID=$(get PROJECT_ID),_STORAGE_BUCKET=$(get STORAGE_BUCKET),_SENDER_ID=$(get MESSAGING_SENDER_ID),_APP_ID=$(get APP_ID)"
  echo "# record the digest:  $G artifacts docker images list $AR --project=$HOST --include-tags --format='value(version,tags)' | head -3"
}

d3_deploy() {  # WINDOW_ENV="TEST_WINDOW_EMAILS=a@x,b@y#TEST_WINDOW_UNTIL=<ISO>" adds the tester restriction ('#' separates variables so the list may contain commas). PRIVATE by default (Invoker IAM check on; DEPLOY_ACCESS=--allow-unauthenticated only after acceptance is approved). DEPLOY_EXTRA="--no-traffic --tag=next" first; shift traffic only after d4 + the hosted acceptance suite pass on the tag URL
  budget_gate
  [ -n "$DIGEST" ] || { echo "export DIGEST=sha256:... (from d2) first"; return 1; }
  local origin="https://$SERVICE-$HOST_NUMBER.$REGION.run.app"
  run $G run deploy "$SERVICE" --project="$HOST" --region="$REGION" --image="$AR@$DIGEST" \
    --service-account="$RUNTIME_SA" ${DEPLOY_ACCESS:---no-allow-unauthenticated} --ingress=all \
    --min-instances=0 --max-instances=1 --concurrency=10 --cpu=1 --memory=1Gi --timeout=30 --cpu-throttling --no-cpu-boost \
    --labels=env=production,app=nairoot-web ${DEPLOY_EXTRA:-} \
    --set-env-vars="^#^FIREBASE_ADMIN_PROJECT_ID=nairoot-app#CLOUDINARY_CLOUD_NAME=$CLOUD_NAME#MEMBER_PHOTO_DELIVERY_ORIGIN=$origin#RATE_LIMIT_TRUSTED_PROXY_HOPS=1#SERVICE_ROLE=member#MEMBER_API_ALLOWED_ORIGINS=${ALLOWED_ORIGINS:?export ALLOWED_ORIGINS (exact https origins of the website, comma separated; e.g. https://nairoot-web.vercel.app)}#$(sed -n 's/^\(NEXT_PUBLIC_FIREBASE_[A-Z_]*=.*\)$/\1/p' <("$HERE/public-build-values-production.sh") | paste -sd# -)${WINDOW_ENV:+#$WINDOW_ENV}" \
    --set-secrets="CLOUDINARY_API_KEY=prod-CLOUDINARY_API_KEY:$SECRET_VERSION,CLOUDINARY_API_SECRET=prod-CLOUDINARY_API_SECRET:$SECRET_VERSION,MEMBER_PHOTO_GRANT_KEY=prod-MEMBER_PHOTO_GRANT_KEY:$SECRET_VERSION"
  echo "# NOTE: no FIREBASE_ADMIN_PRIVATE_KEY/CLIENT_EMAIL here: the server refuses keys on Cloud Run and uses the attached service account."
}

d4_verify() {  # READ-ONLY (plus two GETs of /api/health: one anonymous, one with the owner's identity token)
  $G run services describe "$SERVICE" --project="$HOST" --region="$REGION" --format='yaml(status.url,status.latestReadyRevisionName,spec.template.metadata.annotations,spec.template.spec.containerConcurrency,spec.template.spec.serviceAccountName)'
  local url; url="$($G run services describe "$SERVICE" --project="$HOST" --region="$REGION" --format='value(status.url)')"
  curl -sS -o /dev/null -w 'anonymous health status=%{http_code} (expect 403 while private)\n' "$url/api/health"
  curl -sS -o /dev/null -w 'authenticated health status=%{http_code} total=%{time_total}s (expect 200)\n' -H "Authorization: Bearer $($G auth print-identity-token --audiences="$url" 2>/dev/null || $G auth print-identity-token)" "$url/api/health"
  echo "invoker bindings:"; $G run services get-iam-policy "$SERVICE" --project="$HOST" --region="$REGION" --format='value(bindings.role,bindings.members)'
  for p in nairoot-app nairroot-staging; do printf '%s billingEnabled=' "$p"; $G billing projects describe "$p" --format='value(billingEnabled)'; done
}

d5_rollback() { [ -n "${PREV:-}" ] || { echo "export PREV=<revision name>"; return 1; }; run $G run services update-traffic "$SERVICE" --project="$HOST" --region="$REGION" --to-revisions="$PREV=100"; }
e1_emergency_close() { run $G run services update "$SERVICE" --project="$HOST" --region="$REGION" --ingress=internal; }     # ~4 s (measured on staging)
e1b_reopen() { run $G run services update "$SERVICE" --project="$HOST" --region="$REGION" --ingress=all; }
e1c_remove_public_invoker() { run $G run services remove-iam-policy-binding "$SERVICE" --project="$HOST" --region="$REGION" --member=allUsers --role=roles/run.invoker; }  # slow (~12 min)
e2_emergency_delete() { run $G run services delete "$SERVICE" --project="$HOST" --region="$REGION" --quiet; }
e3_emergency_unlink_billing() { run $G billing projects unlink "$HOST"; }   # last resort; affects only the host project

if [ "$#" -eq 0 ]; then echo "Steps:"; declare -F | awk '{print "  "$3}' | grep -E '^  [de][0-9]'; exit 0; fi
for step in "$@"; do "$step"; done
