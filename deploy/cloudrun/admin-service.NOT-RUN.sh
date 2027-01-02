#!/usr/bin/env bash
# PRIVATE admin console on its own Cloud Run service (SERVICE_ROLE=admin). NOT RUN. Name a step to see its commands (dry); RUN=1 executes it.
# Needs: the owner's approval of the cost estimate (~/NairRoot-Admin-Service-Cost-Estimate.md) and of the new service, the budget gate, and the
# same image digest the member service runs. The service has NO public access: no allUsers, no invoker binding except the named operators.
# Operators reach it with:  gcloud run services proxy nairoot-admin --project=nairoot-host-prod --region=asia-south1 --port=8081   (then http://localhost:8081/admin)
set -euo pipefail
G="${GCLOUD:-$HOME/google-cloud-sdk/bin/gcloud}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
HOST="${HOST:-nairoot-host-prod}"; HOST_NUMBER="${HOST_NUMBER:-223850111959}"
FIREBASE_PROJECT=nairoot-app   # the custom roles are defined and bound on the Firebase project, not the Cloud Run host
REGION=asia-south1; SERVICE=nairoot-admin; MEMBER_SERVICE=nairoot-web
AR="$REGION-docker.pkg.dev/$HOST/web/nairoot-web"
ADMIN_SA="admin-runtime@$HOST.iam.gserviceaccount.com"
DIGEST="${DIGEST:-}"; SECRET_VERSION="${SECRET_VERSION:-1}"
run() { echo "+ $*"; [ "${RUN:-0}" = 1 ] && "$@" || true; }
hdr() { echo; echo "== $1"; }

# Reuse the member service's budget gate (both INR 100 budgets, credits excluded).
a0_gate() { DEPLOY_GATE_ONLY=1 bash -c "source <(sed -n '/^budget_gate()/,/^}/p' '$HERE/deploy-production.NOT-RUN.sh'); G='$G'; HOST='$HOST'; HOST_NUMBER='$HOST_NUMBER'; budget_gate"; }

a1_service_account() {  # a separate identity: a compromise of the public member service cannot act as the admin service, and vice versa
  a0_gate
  run $G iam service-accounts create admin-runtime --project="$HOST" --display-name="Admin console runtime (private service)"
  for role in nairootProdWebAuth nairootProdWebFirestore; do   # the same two custom roles the member runtime has; no Cloudinary, no storage, no editor
    run $G projects add-iam-policy-binding "$FIREBASE_PROJECT" --member="serviceAccount:$ADMIN_SA" --role="projects/$FIREBASE_PROJECT/roles/$role" --condition=None
  done
  run $G secrets add-iam-policy-binding prod-MEMBER_PHOTO_GRANT_KEY --project="$HOST" --member="serviceAccount:$ADMIN_SA" --role=roles/secretmanager.secretAccessor
}

a2_deploy() {  # PRIVATE. Same image as the member service; SERVICE_ROLE=admin makes every member and dev path a 404.
  a0_gate
  [ -n "$DIGEST" ] || { echo "export DIGEST=sha256:... (the digest the member service runs)"; return 1; }
  local member_origin="https://$MEMBER_SERVICE-$HOST_NUMBER.$REGION.run.app"
  run $G run deploy "$SERVICE" --project="$HOST" --region="$REGION" --image="$AR@$DIGEST" \
    --service-account="$ADMIN_SA" --no-allow-unauthenticated --ingress=all \
    --min-instances=0 --max-instances=1 --concurrency=10 --cpu=1 --memory=512Mi --timeout=30 --cpu-throttling --no-cpu-boost \
    --labels=env=production,app=nairoot-admin \
    --set-env-vars="^#^SERVICE_ROLE=admin#FIREBASE_ADMIN_PROJECT_ID=nairoot-app#MEMBER_PHOTO_DELIVERY_ORIGIN=$member_origin#$(sed -n 's/^\(NEXT_PUBLIC_FIREBASE_[A-Z_]*=.*\)$/\1/p' <("$HERE/public-build-values-production.sh") | paste -sd# -)" \
    --set-secrets="MEMBER_PHOTO_GRANT_KEY=prod-MEMBER_PHOTO_GRANT_KEY:$SECRET_VERSION"
}

a3_grant_operator() {  # OPERATOR=user:someone@example.com  (one named person at a time; never allUsers / allAuthenticatedUsers)
  case "${OPERATOR:?export OPERATOR=user:<email>}" in user:*) ;; *) echo "refusing: a named user is required"; return 1;; esac
  run $G run services add-iam-policy-binding "$SERVICE" --project="$HOST" --region="$REGION" --member="$OPERATOR" --role=roles/run.invoker
}

a4_verify() {  # READ-ONLY. Anonymous must be refused; with the owner's identity the admin role must answer admin paths and 404 the rest.
  local url; url="$($G run services describe "$SERVICE" --project="$HOST" --region="$REGION" --format='value(status.url)')"
  echo "anonymous (expect 403): $(curl -s -o /dev/null -w '%{http_code}' "$url/api/health")"
  $G run services get-iam-policy "$SERVICE" --project="$HOST" --region="$REGION" --format='value(bindings.members)'
  local t; t="$($G auth print-identity-token)"
  for path in /api/health /admin /api/admin/read /login /api/member/discover /api/member-photo/x /dev/admin /api/dev /discover / ; do
    echo "owner identity $path: $(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $t" "$url$path")"
  done
  echo "# expected: /api/health 200, /admin 200, /api/admin/read 405 (POST only), /login 200, and 404 for every other path above"
}

a5_proxy() { echo "$G run services proxy $SERVICE --project=$HOST --region=$REGION --port=8081   # then open http://localhost:8081/admin (localhost is an authorized Firebase Auth domain)"; }

a6_rollback() {  # removes the admin service; the member service and all data are untouched
  run $G run services delete "$SERVICE" --project="$HOST" --region="$REGION" --quiet
  echo "# admin access returns to the existing (pre-migration) route only if the member service still serves /admin (role 'all'); see the migration plan"
}

"${1:-help}" 2>/dev/null || { echo "steps: a0_gate a1_service_account a2_deploy a3_grant_operator a4_verify a5_proxy a6_rollback"; }
