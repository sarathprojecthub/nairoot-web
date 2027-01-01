#!/usr/bin/env bash
# Immediate administrator notification for URGENT member reports (intimate image, impersonation, minor, threats).
# The member API writes one structured log line per new urgent report: {"severity":"ALERT","event":"urgent_report","reportId","category","restricted"}
# (no names, notes or photos). This creates an email notification channel and a log-based alert policy on the production HOST project
# (nairoot-host-prod), which already has the Logging and Monitoring APIs. NOT RUN. Each step only PRINTS unless RUN=1.
# Needs the owner's approval (it creates monitoring resources in the production host project). Costs nothing at this volume.
#   EMAIL=<address that should be alerted> ./urgent-alert.NOT-RUN.sh a1_channel        then  a2_policy  then  a3_verify
set -euo pipefail
G="${GCLOUD:-$HOME/google-cloud-sdk/bin/gcloud}"
HOST=nairoot-host-prod; HOST_NUM=223850111959
EMAIL="${EMAIL:-}"
run() { echo "+ $*"; [ "${RUN:-0}" = 1 ] && "$@" || true; }
API="https://monitoring.googleapis.com/v3/projects/$HOST"
call() {  # call <METHOD> <path> [json-file]; prints only HTTP status and the resource name; token never printed
  local t; t="$($G auth print-access-token)"
  curl -sS -X "$1" "$API/$2" -H "Authorization: Bearer $t" -H "x-goog-user-project: $HOST" -H 'Content-Type: application/json' ${3:+--data-binary @"$3"} \
    | python3 -c "import json,sys;d=json.load(sys.stdin);print(d.get('name') or d.get('error',{}).get('message') or [ (x.get('name'),x.get('displayName')) for x in d.get('notificationChannels',d.get('alertPolicies',[])) ])"
}
guard() { [ "$($G projects describe "$HOST" --format='value(projectNumber)')" = "$HOST_NUM" ] || { echo "refusing: $HOST is not $HOST_NUM"; exit 1; }; }

a1_channel() {
  guard; [[ "$EMAIL" == *@*.* ]] || { echo "set EMAIL=<address to alert>"; exit 1; }
  local f; f="$(mktemp)"; trap 'rm -f "$f"' RETURN
  printf '{"type":"email","displayName":"Urgent member reports (email)","labels":{"email_address":"%s"}}' "$EMAIL" >"$f"
  echo "+ POST $API/notificationChannels (email channel for the alert address)"
  [ "${RUN:-0}" = 1 ] && call POST notificationChannels "$f" || true
}

a2_policy() {  # CHANNEL=projects/<host>/notificationChannels/<id> from a1
  guard; : "${CHANNEL:?set CHANNEL to the channel name printed by a1_channel}"
  local f; f="$(mktemp)"; trap 'rm -f "$f"' RETURN
  cat >"$f" <<JSON
{
  "displayName": "Urgent member report filed",
  "combiner": "OR",
  "conditions": [{
    "displayName": "urgent_report log line",
    "conditionMatchedLog": {
      "filter": "resource.type=\"cloud_run_revision\" AND resource.labels.service_name=\"nairoot-web\" AND (jsonPayload.event=\"urgent_report\" OR jsonPayload.event=\"urgent_report_repeat\" OR jsonPayload.event=\"data_request\")"
    }
  }],
  "alertStrategy": { "notificationRateLimit": { "period": "300s" }, "autoClose": "604800s" },
  "notificationChannels": ["$CHANNEL"],
  "documentation": { "mimeType": "text/markdown", "content": "An urgent member report was filed (category in the log line). Open the admin console Reports page, review within 2 hours, then restore or keep the restriction (see NairRoot-Compliance-Pack.md section C)." }
}
JSON
  echo "+ POST $API/alertPolicies (log match: jsonPayload.event=urgent_report on nairoot-web)"
  [ "${RUN:-0}" = 1 ] && call POST alertPolicies "$f" || true
}

a3_verify() {  # READ-ONLY
  guard
  call GET alertPolicies; call GET notificationChannels
}
if [ "$#" -eq 0 ]; then echo "Steps: a1_channel a2_policy a3_verify"; exit 0; fi
for s in "$@"; do "$s"; done
