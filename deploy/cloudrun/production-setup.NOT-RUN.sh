#!/usr/bin/env bash
# One-time setup of the PRODUCTION Cloud Run HOST project (billing-isolated; Mumbai). NOT RUN. Same convention as staging-setup:
# each step is a function; by default a step only PRINTS its commands; RUN=1 executes that one step. Every billing/IAM/deploy step needs
# the owner's explicit approval first. The Firebase project nairoot-app stays on Spark: NEVER link billing to it (auto-upgrades to Blaze).
#
#   ./production-setup.NOT-RUN.sh                 list steps
#   ./production-setup.NOT-RUN.sh p1_preflight    read-only
set -euo pipefail
G="${GCLOUD:-$HOME/google-cloud-sdk/bin/gcloud}"
HOST="${HOST:-nairoot-host-prod}"          # NEW project, separate from nairoot-app and from nairoot-host-staging. Confirm the id is free first.
APP=nairoot-app; APP_NUM=289843251959       # Firebase production project (Spark; no billing)
REGION=asia-south1                          # Mumbai
RUNTIME_SA="web-runtime@$HOST.iam.gserviceaccount.com"
BUILD_SA="build-prod@$HOST.iam.gserviceaccount.com"
REPO=web; SRC_BUCKET="gs://$HOST-build-src"
BILLING_ACCOUNT="${BILLING_ACCOUNT:-}"      # 010F77-DA6416-394DF0 (the account that already funds nairoot-host-staging) unless you choose another

run() { echo "+ $*"; [ "${RUN:-0}" = 1 ] && "$@" || true; }
hdr() { echo; echo "== $1"; }

p1_preflight() {  # READ-ONLY
  hdr "Firebase production + staging projects must have billing OFF"
  for p in "$APP" nairroot-staging; do printf '%s billingEnabled=' "$p"; $G billing projects describe "$p" --format='value(billingEnabled)'; done
  hdr "is the host project id free? (describe fails if it does not exist or is not yours)"
  $G projects describe "$HOST" --format='value(projectId,projectNumber)' 2>&1 | head -2
}

p2_create_project() {  # no billing needed to create; creates NO billable resource
  run $G projects create "$HOST" --name="Nair Root production host"
  echo "# Record the project NUMBER and put it in deploy-production.NOT-RUN.sh (HOST_NUMBER) and in the spend-cap budget."
}

p3_link_billing_to_host_only() {  # NEEDS EXPLICIT BILLING APPROVAL. Links the HOST project only.
  [ -n "$BILLING_ACCOUNT" ] || { echo "export BILLING_ACCOUNT first"; return 1; }
  run $G billing projects link "$HOST" --billing-account="$BILLING_ACCOUNT"
  hdr "verify Firebase projects are still unbilled (must print False, False)"
  for p in "$APP" nairroot-staging; do $G billing projects describe "$p" --format='value(billingEnabled)'; done
}

p4_enable_apis() {
  # Exactly the four approved APIs (no billingbudgets here: budgets are read through the staging host's API project, see p9_budget).
  run $G services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com secretmanager.googleapis.com --project="$HOST"
}

p5_budgets() {  # budgets are created in the Console (CLI creation is possible but easy to get wrong); this prints exactly what to create and verifies after
  cat <<TXT
# Console > Billing > Budgets & alerts > Create budget  (two budgets; both INR 100, 'Credits': untick "Promotions and others" so GROSS cost counts):
#   A) "prod-cloudrun-cap-inr100": Projects = $HOST ; Services = Cloud Run ; Amount INR 100 monthly ; thresholds 50/80/100 ; email alerts to the owner.
#      Caps/alerts are not instant and a budget alone does not stop spend: see the emergency stops in deploy-production.NOT-RUN.sh (e1 = ingress internal).
#   B) "prod-host-project-alert": Projects = $HOST ; Services = all ; Amount INR 100 monthly ; thresholds 50/90/100 ; GROSS (credits excluded).
# Then verify:  BILLING_ACCOUNT=... $0 p9_budget
TXT
}

p6_artifact_registry() {
  run $G artifacts repositories create "$REPO" --repository-format=docker --location="$REGION" --project="$HOST" --description="Production web images"
  run $G artifacts repositories set-cleanup-policies "$REPO" --location="$REGION" --project="$HOST" --policy="$(dirname "$0")/production-policy.cleanup.json" --no-dry-run
}

p7_source_bucket() {
  local life; life="$(mktemp)"; echo '{"rule":[{"action":{"type":"Delete"},"condition":{"age":1}}]}' > "$life"
  run $G storage buckets create "$SRC_BUCKET" --project="$HOST" --location="$REGION" --uniform-bucket-level-access --public-access-prevention
  run $G storage buckets update "$SRC_BUCKET" --lifecycle-file="$life"
}

p8_service_accounts() {  # runtime SA: NO keys. Build SA: write images to ONE repo + logs + read source. No deploy rights, no secrets.
  run $G iam service-accounts create web-runtime --project="$HOST" --display-name="Production web runtime (no keys)"
  run $G iam service-accounts create build-prod --project="$HOST" --display-name="Production image builder"
  [ "${RUN:-0}" = 1 ] && sleep 15   # IAM propagation before the bindings below
  run $G artifacts repositories add-iam-policy-binding "$REPO" --location="$REGION" --project="$HOST" --member="serviceAccount:$BUILD_SA" --role=roles/artifactregistry.writer
  run $G projects add-iam-policy-binding "$HOST" --member="serviceAccount:$BUILD_SA" --role=roles/logging.logWriter --condition=None
  run $G storage buckets add-iam-policy-binding "$SRC_BUCKET" --member="serviceAccount:$BUILD_SA" --role=roles/storage.objectViewer
  echo "# Grants on $APP for the runtime SA come from rollout.NOT-RUN.sh r6_keyless_runtime_roles (custom roles: 8 permissions, validated in staging)."
}

p8b_secrets() {  # created empty; values are typed by YOU at hidden prompts, never passed as arguments
  for name in CLOUDINARY_API_KEY CLOUDINARY_API_SECRET MEMBER_PHOTO_GRANT_KEY; do
    run $G secrets create "prod-$name" --project="$HOST" --replication-policy=user-managed --locations="$REGION"
    run $G secrets add-iam-policy-binding "prod-$name" --project="$HOST" --member="serviceAccount:$RUNTIME_SA" --role=roles/secretmanager.secretAccessor
  done
  cat <<'TXT'
# Values (run yourself; silent prompts):
#   read -rs V; printf %s "$V" | gcloud secrets versions add prod-CLOUDINARY_API_KEY    --project=$HOST --data-file=-; unset V
#   read -rs V; printf %s "$V" | gcloud secrets versions add prod-CLOUDINARY_API_SECRET --project=$HOST --data-file=-; unset V
#   openssl rand -hex 32 | tr -d '\n' | gcloud secrets versions add prod-MEMBER_PHOTO_GRANT_KEY --project=$HOST --data-file=-
# CLOUDINARY key = a NEW runtime key (Media Library User + folder Contributor on bandhan/ only), not the old shared-cloud keys.
TXT
}

p9_budget() {  # READ-ONLY
  : "${BILLING_ACCOUNT:?export BILLING_ACCOUNT first}"
  $G billing budgets list --billing-account="$BILLING_ACCOUNT" --billing-project="${BUDGET_API_PROJECT:-nairoot-host-staging}" \
    --format='table(displayName,amount.specifiedAmount.units:label=INR,budgetFilter.creditTypesTreatment:label=CREDITS,budgetFilter.projects.list():label=PROJECTS,budgetFilter.services.list():label=SERVICES)'
  echo "# Expect two budgets for this project, both EXCLUDE_ALL_CREDITS, 100 INR."
}

p10_remove_default_compute_editor() {  # Google auto-grants Editor to the default compute SA. Verified 2026-12-30: no Cloud Run service/job, no builds, no secrets, no repos, no Compute/Functions API, no log activity use it.
  local num csa; num="$($G projects describe "$HOST" --format='value(projectNumber)')"; csa="$num-compute@developer.gserviceaccount.com"
  [ "$num" = 223850111959 ] || { echo "refusing: $HOST is $num"; return 1; }
  run $G projects remove-iam-policy-binding "$HOST" --member="serviceAccount:$csa" --role=roles/editor --condition=None
  echo "# rollback: $G projects add-iam-policy-binding $HOST --member=serviceAccount:$csa --role=roles/editor --condition=None"
}

p11_verify_a3() {  # READ-ONLY. Expect: repo web (asia-south1), bucket, 2 SAs with 0 user-managed keys, 3 secrets with 0 versions, no Editor for the compute SA, billing only on the host.
  hdr "billing (host True; both Firebase projects False)"; for p in "$HOST" "$APP" nairroot-staging; do printf '%s ' "$p"; $G billing projects describe "$p" --format='value(billingEnabled)'; done
  hdr "repository"; $G artifacts repositories list --project="$HOST" --location="$REGION" --format='table(name.basename(),format,location)'
  hdr "bucket"; $G storage buckets describe "$SRC_BUCKET" --format='value(name,location,iamConfiguration.publicAccessPrevention,iamConfiguration.uniformBucketLevelAccess.enabled)'
  hdr "service accounts and user-managed keys (all must be 0)"
  for sa in "$RUNTIME_SA" "$BUILD_SA"; do echo "$sa keys=$($G iam service-accounts keys list --iam-account="$sa" --managed-by=user --format='value(name)' | wc -l | tr -d ' ')"; done
  hdr "host project IAM (no Editor/Owner for any service account; build SA = logWriter only)"
  $G projects get-iam-policy "$HOST" --format=json | python3 -c "
import json,sys
for b in json.load(sys.stdin)['bindings']:
    for m in b['members']:
        if m.startswith('serviceAccount:'): print(' ',b['role'],m.split(':')[1].split('@')[0])"
  hdr "secrets (3, versions 0 until you type values)"; for n in CLOUDINARY_API_KEY CLOUDINARY_API_SECRET MEMBER_PHOTO_GRANT_KEY; do echo "prod-$n versions=$($G secrets versions list "prod-$n" --project="$HOST" --format='value(name)' | wc -l | tr -d ' ') accessors=$($G secrets get-iam-policy "prod-$n" --project="$HOST" --format='value(bindings.members)')"; done
  hdr "cross-project roles on $APP (exactly two custom roles for the runtime SA; nothing for the build SA)"
  $G projects get-iam-policy "$APP" --format=json | RT="$RUNTIME_SA" python3 -c "
import json,os,sys
for b in json.load(sys.stdin)['bindings']:
    for m in b['members']:
        if 'nairoot-host' in m: print(' ',b['role'],m)"
  hdr "staging isolation: no host-prod principal on nairroot-staging, no staging principal on $APP"
  $G projects get-iam-policy nairroot-staging --format=json | grep -c "nairoot-host-prod" || true
  $G projects get-iam-policy "$APP" --format=json | grep -c "nairoot-host-staging" || true
}

if [ "$#" -eq 0 ]; then echo "Steps:"; declare -F | awk '{print "  "$3}' | grep -E '^  p[0-9]'; exit 0; fi
for step in "$@"; do "$step"; done
