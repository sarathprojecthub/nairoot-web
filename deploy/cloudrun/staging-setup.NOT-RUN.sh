#!/usr/bin/env bash
# One-time setup of the Cloud Run STAGING host project. NOT RUN. Every step is a separate function; nothing runs unless you name
# the step, and by default a step only PRINTS its commands (dry). Set RUN=1 to execute that one step.
#
#   ./staging-setup.NOT-RUN.sh                 list the steps
#   ./staging-setup.NOT-RUN.sh s1_preflight    print (dry) step 1
#   RUN=1 ./staging-setup.NOT-RUN.sh s1_preflight
#
# Prerequisite for s2 onward: the owner has explicitly approved billing on the HOST project. Never link billing to nairroot-staging
# or nairoot-app: that upgrades the Firebase project to Blaze. Nothing here touches production, Railway or Interview Copilot.
set -euo pipefail
G="${GCLOUD:-$HOME/google-cloud-sdk/bin/gcloud}"
HOST=nairoot-host-staging
APP=nairroot-staging                     # Firebase staging project: stays on Spark, never gets billing
REGION=asia-south1                       # Mumbai
RUNTIME_SA="web-runtime@$HOST.iam.gserviceaccount.com"
BUILD_SA="build-staging@$HOST.iam.gserviceaccount.com"
REPO=web
SRC_BUCKET="gs://$HOST-build-src"
BILLING_ACCOUNT="${BILLING_ACCOUNT:-}"   # export BILLING_ACCOUNT=XXXXXX-XXXXXX-XXXXXX (from `gcloud billing accounts list`)

run() { echo "+ $*"; [ "${RUN:-0}" = 1 ] && "$@" || true; }
hdr() { echo; echo "== $1"; }

s1_preflight() {  # read-only; safe any time
  hdr "billing must be OFF on both Firebase projects, and on the host until approved"
  for p in "$HOST" "$APP" nairoot-app; do printf '%s billingEnabled=' "$p"; $G billing projects describe "$p" --format='value(billingEnabled)'; done
  hdr "runtime service account has no keys"
  $G iam service-accounts keys list --iam-account="$RUNTIME_SA" --managed-by=user --format='value(name)' | wc -l
  hdr "custom roles on the app project"
  $G iam roles list --project="$APP" --format='value(name)'
}

s2_link_billing_to_host_only() {  # NEEDS EXPLICIT BILLING APPROVAL
  [ -n "$BILLING_ACCOUNT" ] || { echo "export BILLING_ACCOUNT first"; return 1; }
  run $G billing projects link "$HOST" --billing-account="$BILLING_ACCOUNT"
  hdr "verify Firebase projects are still unbilled (must print False, False)"
  for p in "$APP" nairoot-app; do $G billing projects describe "$p" --format='value(billingEnabled)'; done
}

s3_enable_host_apis() {
  run $G services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com secretmanager.googleapis.com --project="$HOST"
}

s4_artifact_registry() {
  run $G artifacts repositories create "$REPO" --repository-format=docker --location="$REGION" --project="$HOST" --description="Staging web images"
  run $G artifacts repositories set-cleanup-policies "$REPO" --location="$REGION" --project="$HOST" --policy="$(dirname "$0")/staging-policy.cleanup.json" --dry-run
  echo "# review the dry-run output, then re-run the next line without --dry-run:"
  echo "#   $G artifacts repositories set-cleanup-policies $REPO --location=$REGION --project=$HOST --policy=staging-policy.cleanup.json"
}

s5_source_bucket() {  # regional bucket for uploaded build source; objects expire after 1 day
  local life; life="$(mktemp)"; echo '{"rule":[{"action":{"type":"Delete"},"condition":{"age":1}}]}' > "$life"
  run $G storage buckets create "$SRC_BUCKET" --project="$HOST" --location="$REGION" --uniform-bucket-level-access --public-access-prevention
  run $G storage buckets update "$SRC_BUCKET" --lifecycle-file="$life"
}

s6_build_service_account() {  # minimal: write images to ONE repo, write logs, read source. No deploy, no secrets, no IAM admin.
  run $G iam service-accounts create build-staging --project="$HOST" --display-name="Staging image builder"
  run $G artifacts repositories add-iam-policy-binding "$REPO" --location="$REGION" --project="$HOST" --member="serviceAccount:$BUILD_SA" --role=roles/artifactregistry.writer
  run $G projects add-iam-policy-binding "$HOST" --member="serviceAccount:$BUILD_SA" --role=roles/logging.logWriter --condition=None
  run $G storage buckets add-iam-policy-binding "$SRC_BUCKET" --member="serviceAccount:$BUILD_SA" --role=roles/storage.objectViewer
  echo "# UNVERIFIED: Cloud Build may also need roles/cloudbuild.builds.builder-equivalent permissions for a user-specified account."
  echo "# If the first build is denied, add ONLY the permission named in the error; do not hand out roles/editor."
}

s7_runtime_secrets() {  # values come from stdin prompts, never from arguments, files or the shell history
  for name in CLOUDINARY_API_KEY CLOUDINARY_API_SECRET MEMBER_PHOTO_GRANT_KEY; do
    run $G secrets create "staging-$name" --project="$HOST" --replication-policy=user-managed --locations="$REGION"
    run $G secrets add-iam-policy-binding "staging-$name" --project="$HOST" --member="serviceAccount:$RUNTIME_SA" --role=roles/secretmanager.secretAccessor
  done
  cat <<'TXT'
# Add values (each prompt is silent; nothing is echoed or stored in history). Run these yourself:
#   read -rs V; printf %s "$V" | gcloud secrets versions add staging-CLOUDINARY_API_KEY    --project=nairoot-host-staging --data-file=-; unset V
#   read -rs V; printf %s "$V" | gcloud secrets versions add staging-CLOUDINARY_API_SECRET --project=nairoot-host-staging --data-file=-; unset V
# MEMBER_PHOTO_GRANT_KEY must be 64 hex characters; generate it without displaying it:
#   openssl rand -hex 32 | tr -d '\n' | gcloud secrets versions add staging-MEMBER_PHOTO_GRANT_KEY --project=nairoot-host-staging --data-file=-
TXT
}

s8_grant_runtime_on_app_project() {  # the same 8 permissions validated on 2026-12-29; nothing broader
  for role in nairootStagingWebAuth nairootStagingWebFirestore; do
    run $G projects add-iam-policy-binding "$APP" --member="serviceAccount:$RUNTIME_SA" --role="projects/$APP/roles/$role" --condition=None
  done
}

s9_budget() {  # READ-ONLY check of the two budgets (needs billingbudgets.googleapis.com enabled on the host; budgets themselves are made in the Console)
  : "${BILLING_ACCOUNT:?export BILLING_ACCOUNT first}"
  $G billing budgets list --billing-account="$BILLING_ACCOUNT" --billing-project="$HOST" \
    --format='table(displayName,amount.specifiedAmount.units:label=INR,budgetFilter.creditTypesTreatment:label=CREDITS,budgetFilter.projects.list():label=PROJECTS,budgetFilter.services.list():label=SERVICES,spendCap.outputState:label=SPENDCAP)'
  echo "# Expect: cap budget = 100 INR, EXCLUDE_ALL_CREDITS, your project NUMBER, services/152E-C115-5142, CONFIGURED."
  echo "# Expect: alert budget = 100 INR, EXCLUDE_ALL_CREDITS (INCLUDE_ALL_CREDITS means it stays silent while promotional credits last)."
}

if [ "$#" -eq 0 ]; then
  echo "Steps:"; declare -F | awk '{print "  "$3}' | grep -E '^  s[0-9]'
  exit 0
fi
for step in "$@"; do "$step"; done
