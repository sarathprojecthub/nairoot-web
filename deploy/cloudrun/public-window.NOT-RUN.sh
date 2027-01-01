#!/usr/bin/env bash
# TIME-LIMITED public device-testing window for the production Cloud Run service, with an emergency shutdown. NOT RUN.
# Each step only PRINTS its commands unless RUN=1. Opening needs the owner's explicit approval at that moment.
#
# How the window protects genuine members:
#  * the revision under test carries TEST_WINDOW_EMAILS: only those verified addresses pass the member API (everyone else gets 403 after token
#    verification and before any data access); set it when deploying the window revision (w0_deploy_note), never commit the list;
#  * the grant to allUsers EXPIRES by itself (IAM condition request.time < expiry), and w2_close removes it early;
#  * emergency stop = ingress=internal (measured ~4 s) and then binding removal; the service keeps min 0 / max 1 instances and the Rs 100 caps.
# Devices use the tagged URL of the revision under test (TAG), not the service URL that serves the old revision.
#   TAG=rc2 MINUTES=60 ./public-window.NOT-RUN.sh w1_open
set -euo pipefail
G="${GCLOUD:-$HOME/google-cloud-sdk/bin/gcloud}"
HOST=nairoot-host-prod; HOST_NUM=223850111959; REGION=asia-south1; SERVICE=nairoot-web
TAG="${TAG:-rc2}"; MINUTES="${MINUTES:-60}"
run() { echo "+ $*"; [ "${RUN:-0}" = 1 ] && "$@" || true; }
guard() { [ "$($G projects describe "$HOST" --format='value(projectNumber)')" = "$HOST_NUM" ] || { echo "refusing: $HOST is not $HOST_NUM"; exit 1; }; }
tagurl() { $G run services describe "$SERVICE" --project="$HOST" --region="$REGION" --format=json | python3 -c "import json,sys;t=[x for x in json.load(sys.stdin)['status']['traffic'] if x.get('tag')=='$TAG'];print(t[0]['url'] if t else '')"; }

w0_deploy_note() {
  cat <<TXT
# Deploy the window revision first (private, no traffic), with the tester list in its environment only:
#   DIGEST=sha256:... DEPLOY_EXTRA="--no-traffic --tag=$TAG --update-env-vars=TEST_WINDOW_EMAILS=tester1@...,tester2@..." deploy-production.NOT-RUN.sh d3_deploy
# (d3_deploy uses --set-env-vars; add TEST_WINDOW_EMAILS to that list for the window revision.)
TXT
}

w1_open() {
  guard; [[ "$MINUTES" =~ ^[0-9]+$ ]] && [ "$MINUTES" -ge 5 ] && [ "$MINUTES" -le 180 ] || { echo "MINUTES must be 5..180"; exit 1; }
  [ -n "$(tagurl)" ] || { echo "no revision tagged $TAG"; exit 1; }
  local expiry; expiry="$(python3 -c "import datetime;print((datetime.datetime.now(datetime.timezone.utc)+datetime.timedelta(minutes=$MINUTES)).strftime('%Y-%m-%dT%H:%M:%SZ'))")"
  echo "# window closes by itself at $expiry (IAM condition) and with w2_close"
  run $G run services add-iam-policy-binding "$SERVICE" --project="$HOST" --region="$REGION" --member=allUsers --role=roles/run.invoker \
    --condition="expression=request.time < timestamp('$expiry'),title=testwindow,description=time-limited device testing"
  echo "# devices use: $(tagurl)"
}

w2_close() {  # emergency stop AND normal close: fastest control first
  guard
  run $G run services update "$SERVICE" --project="$HOST" --region="$REGION" --ingress=internal
  run $G run services remove-iam-policy-binding "$SERVICE" --project="$HOST" --region="$REGION" --member=allUsers --role=roles/run.invoker --all
  run $G run services update "$SERVICE" --project="$HOST" --region="$REGION" --ingress=all
  echo "# ingress returns to 'all' only after the public binding is gone, so the service is private again"
}

w3_verify() {  # READ-ONLY
  guard
  echo "invoker bindings: [$($G run services get-iam-policy "$SERVICE" --project="$HOST" --region="$REGION" --format='value(bindings.members)')]"
  echo "ingress: $($G run services describe "$SERVICE" --project="$HOST" --region="$REGION" --format='value(metadata.annotations."run.googleapis.com/ingress")')"
  for u in "https://$SERVICE-$HOST_NUM.$REGION.run.app" "$(tagurl)"; do [ -n "$u" ] && echo "anonymous health $u -> $(curl -sS -o /dev/null -w '%{http_code}' --max-time 15 "$u/api/health")"; done
}

w4_drill() {  # rehearse the emergency stop on the PRIVATE service (no public binding needed): internal blocks even the IAM-authenticated caller
  guard
  local url="https://$SERVICE-$HOST_NUM.$REGION.run.app" t0 t1
  echo "before: authenticated health -> $(curl -sS -o /dev/null -w '%{http_code}' --max-time 15 -H "Authorization: Bearer $($G auth print-identity-token)" "$url/api/health")"
  t0=$(date +%s); run $G run services update "$SERVICE" --project="$HOST" --region="$REGION" --ingress=internal --quiet; t1=$(date +%s); echo "ingress=internal applied in $((t1-t0)) s"
  sleep 5; echo "during: authenticated health from the internet -> $(curl -sS -o /dev/null -w '%{http_code}' --max-time 15 -H "Authorization: Bearer $($G auth print-identity-token)" "$url/api/health") (expect 403/404, not 200)"
  run $G run services update "$SERVICE" --project="$HOST" --region="$REGION" --ingress=all --quiet
  sleep 5; echo "after: authenticated health -> $(curl -sS -o /dev/null -w '%{http_code}' --max-time 15 -H "Authorization: Bearer $($G auth print-identity-token)" "$url/api/health") (expect 200)"
}

if [ "$#" -eq 0 ]; then echo "Steps: w0_deploy_note w1_open w2_close w3_verify w4_drill"; exit 0; fi
for s in "$@"; do "$s"; done
