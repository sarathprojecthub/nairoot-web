#!/usr/bin/env bash
# TIME-LIMITED public device-testing window for the production Cloud Run service, with an emergency shutdown. NOT RUN.
# Each step only PRINTS its commands unless RUN=1. Opening needs the owner's explicit approval at that moment.
#
# How the window protects genuine members (and why the service-level grant is safe):
#  * Cloud Run IAM is per SERVICE: an allUsers grant makes EVERY URL public at once - the default service URLs (both forms), every tag URL -
#    and each URL serves whatever revision it points at. So before any grant, w1_open REFUSES unless every revision that can receive a
#    request (any traffic percentage or any tag) (a) carries a non-empty TEST_WINDOW_EMAILS, (b) runs an approved image digest that contains
#    the allowlist check (WIN_DIGESTS), (c) has a TEST_WINDOW_UNTIL hard stop that ends no earlier than the window and at most 90 min after it,
#    (d) is not a "latest revision" route, and the service has IAM checking enabled;
#  * the tester list lives only in the revision environment (never committed, never printed);
#  * the grant EXPIRES by itself (IAM condition) and w1_open checks the condition attached, else closes at once; w2_close removes it early;
#  * emergency stop = ingress=internal (measured ~3-4 s) then binding removal.
# Order: w0_deploy_note / w0c_finalize (new revision, no traffic) -> w0b_route (tag + 100% traffic to it, still private) -> w3_verify (read-only)
#        -> w1_open (needs approval at that moment) -> device tests -> w2_close.
#   WIN_REV=nairoot-web-0000N-xxx WIN_DIGESTS=sha256:... TAG=rc2 ./public-window.NOT-RUN.sh w0b_route w3_verify w1_open   # the window end is the revision's TEST_WINDOW_UNTIL
set -euo pipefail
G="${GCLOUD:-$HOME/google-cloud-sdk/bin/gcloud}"
HOST=nairoot-host-prod; HOST_NUM=223850111959; REGION=asia-south1; SERVICE=nairoot-web
TAG="${TAG:-rc2}"
run() { echo "+ $*"; [ "${RUN:-0}" = 1 ] && "$@" || true; }
guard() { [ "$($G projects describe "$HOST" --format='value(projectNumber)')" = "$HOST_NUM" ] || { echo "refusing: $HOST is not $HOST_NUM"; exit 1; }; }
tagurl() { $G run services describe "$SERVICE" --project="$HOST" --region="$REGION" --format=json | python3 -c "import json,sys;t=[x for x in json.load(sys.stdin)['status']['traffic'] if x.get('tag')=='$TAG'];print(t[0]['url'] if t else '')"; }

# Every revision that can receive a request, and whether each one enforces the tester list. Read-only. Prints no tester address.
assert_restricted() {
  local json; json="$($G run services describe "$SERVICE" --project="$HOST" --region="$REGION" --format=json)"
  local revs; revs="$(printf '%s' "$json" | python3 -c "
import json,sys
d=json.load(sys.stdin); a=d['metadata'].get('annotations',{}); bad=[]
if str(a.get('run.googleapis.com/invoker-iam-disabled','false')).lower()=='true': bad.append('IAM check is disabled on the service')
names=[]
for t in d['status'].get('traffic',[]):
    if t.get('latestRevision'): bad.append('a traffic entry follows the latest revision (a new deploy would go live unchecked)')
    if (t.get('percent') or 0)>0 or t.get('tag'): names.append(t.get('revisionName') or '')
print('BAD|'+'; '.join(bad) if bad else 'OK|'+' '.join(sorted(set(n for n in names if n))))")"
  [ "${revs%%|*}" = OK ] || { echo "REFUSING: ${revs#BAD|}"; return 1; }
  revs="${revs#OK|}"; [ -n "$revs" ] || { echo "REFUSING: no serving revision found"; return 1; }
  [ -n "${WIN_DIGESTS:-}" ] || { echo "REFUSING: set WIN_DIGESTS=sha256:<approved image digest>[,<digest>...] (the build that contains the tester check)"; return 1; }
  local r ok=1 ends=""
  for r in $revs; do
    local res; res="$($G run revisions describe "$r" --project="$HOST" --region="$REGION" --format=json | WIN_DIGESTS="$WIN_DIGESTS" MIN_LEFT="${MIN_LEFT_SEC:-0}" python3 -c "
import json,os,sys,time,datetime
d=json.load(sys.stdin); c=d['spec']['containers'][0]
env={e['name']:e.get('value','') for e in c.get('env',[])}
dig=c['image'].split('@')[-1]
why=[]
if not env.get('TEST_WINDOW_EMAILS','').strip(): why.append('no TEST_WINDOW_EMAILS')
u=env.get('TEST_WINDOW_UNTIL','').strip(); need=int(os.environ.get('MIN_LEFT','0'))
try: at=float(u) / 1000 if u.isdigit() else datetime.datetime.fromisoformat(u.replace('Z','+00:00')).timestamp()
except Exception: at=None
if at is None: why.append('no valid TEST_WINDOW_UNTIL (application hard stop)')
elif at <= time.time()+need: why.append('TEST_WINDOW_UNTIL has passed or leaves too little time')
elif at > time.time()+10800: why.append('TEST_WINDOW_UNTIL is more than 3 hours away')
if dig not in [x.strip() for x in os.environ['WIN_DIGESTS'].split(',') if x.strip()]: why.append('image digest not approved ('+dig[:19]+')')
print('OK until=%d'%int(at) if not why else 'NO: '+', '.join(why))")"
    echo "  reachable revision $r -> $res"; [ "${res%% *}" = OK ] || ok=0; ends="$ends ${res##*until=}"
  done
  [ "$ok" = 1 ] || { echo "REFUSING: at least one reachable revision does not enforce the tester list. Fix with w0_deploy_note + w0b_route."; return 1; }
  [ "$(printf '%s\n' $ends | sort -u | wc -l | tr -d ' ')" = 1 ] || { echo "REFUSING: the reachable revisions disagree on TEST_WINDOW_UNTIL"; return 1; }
  WINDOW_END_EPOCH="$(printf '%s\n' $ends | sort -u | head -1)"
  echo "  every reachable revision enforces the tester list and runs an approved image; application hard stop = $(date -u -r "$WINDOW_END_EPOCH" '+%Y-%m-%dT%H:%M:%SZ') (the window end)"
}

# Every URL the service answers on. Prints them; probes return only status codes.
all_urls() {
  local j; j="$($G run services describe "$SERVICE" --project="$HOST" --region="$REGION" --format=json)"
  printf '%s' "$j" | python3 -c "
import json,sys
d=json.load(sys.stdin); u={d['status'].get('url','')}
for t in d['status'].get('traffic',[]):
    if t.get('url'): u.add(t['url'])
u.add('https://$SERVICE-$HOST_NUM.$REGION.run.app')
print('\n'.join(sorted(x for x in u if x)))"
}

w0_deploy_note() {
  cat <<TXT
# 1) Deploy the window revision (private, no traffic). The tester list goes into ITS environment only:
#    DIGEST=sha256:... DEPLOY_EXTRA="--no-traffic --tag=win --set-env-vars=TEST_WINDOW_EMAILS=tester1@example,tester2@example,TEST_WINDOW_UNTIL=<ISO time = planned close + up to 30 min>" deploy-production.NOT-RUN.sh d3_deploy
#    TEST_WINDOW_UNTIL is an application-level hard stop: after it the API refuses everyone even if the IAM expiry failed. Deploy shortly before the window.
#    (d3_deploy's own --set-env-vars list must include the normal variables too: set TEST_WINDOW_EMAILS in that same list, do not add a second flag.)
# 2) Note the new revision name, then run w0b_route with WIN_REV=<that name>.
# Revisions created before this build (00001, 00002, 00003) have no TEST_WINDOW_EMAILS and must never be reachable while the grant exists.
TXT
}

w0c_finalize() {   # no image rebuild: a NEW revision from the sealed revision's image, carrying the REAL tester list and the hard-stop time. 0% traffic, private.
  guard; [ -n "${WINDOW_EMAILS:-}" ] && [ -n "${WINDOW_UNTIL:-}" ] || { echo "set WINDOW_EMAILS=a@x,b@y and WINDOW_UNTIL=<ISO time, planned close + up to 30 min>"; exit 1; }
  run $G run services update "$SERVICE" --project="$HOST" --region="$REGION" --no-traffic --tag=win \
    --update-env-vars="^#^TEST_WINDOW_EMAILS=$WINDOW_EMAILS#TEST_WINDOW_UNTIL=$WINDOW_UNTIL"
  echo "# now: WIN_REV=<the new revision name> and WIN_DIGESTS=<image digest> for w0b_route / w1_open"
}

w0b_route() {   # still private: point the default URLs and the test tag at the restricted revision; drop every other tag
  guard; [ -n "${WIN_REV:-}" ] || { echo "set WIN_REV=<restricted revision name>"; exit 1; }
  run $G run services update-traffic "$SERVICE" --project="$HOST" --region="$REGION" --set-tags="$TAG=$WIN_REV"     # replaces ALL tags: rc1 is removed, $TAG now points at the restricted revision
  run $G run services update-traffic "$SERVICE" --project="$HOST" --region="$REGION" --to-revisions="$WIN_REV=100"  # default URLs now serve it too
  echo "# the test APK keeps working: its baked-in origin is the $TAG URL, which now serves the restricted revision"
}

anon_denied() {   # 0 when every URL answers an anonymous request with 403/404 (IAM or ingress refusal)
  local u bad=0 code; for u in $(all_urls); do
    code="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 15 "$u/api/health" || echo 000)"
    case "$code" in 403|404) ;; *) bad=1;; esac; echo "  anonymous $u -> $code"
  done; return $bad
}

w1_open() {   # the window ends at the revision's own hard-stop time: IAM expiry, automatic close and the application hard stop all use it
  guard; [ -n "$(tagurl)" ] || { echo "no revision tagged $TAG"; exit 1; }
  MIN_LEFT_SEC=300 assert_restricted || exit 1
  local expiry; expiry="$(date -u -r "$WINDOW_END_EPOCH" '+%Y-%m-%dT%H:%M:%SZ')"
  echo "# window closes by itself at $expiry (IAM condition, automatic close, application hard stop) and with w2_close"
  run $G run services add-iam-policy-binding "$SERVICE" --project="$HOST" --region="$REGION" --member=allUsers --role=roles/run.invoker \
    --condition="expression=request.time < timestamp('$expiry'),title=testwindow,description=time-limited device testing"
  if [ "${RUN:-0}" = 1 ]; then   # a grant without an expiry condition is not acceptable: close it at once
    $G run services get-iam-policy "$SERVICE" --project="$HOST" --region="$REGION" --format=json | python3 -c "
import json,sys
b=[x for x in json.load(sys.stdin).get('bindings',[]) if 'allUsers' in x.get('members',[])]
sys.exit(0 if b and all(x.get('condition',{}).get('expression') for x in b) else 1)" || { echo "binding has no expiry condition - closing"; w2_close; exit 1; }
  fi
  echo "# devices use: $(tagurl)   (any other URL of this service also serves the restricted revision)"
}

w2_close() {  # normal close: remove the grant, then WAIT until anonymous requests are actually refused. Never re-opens ingress on a guess.
  guard
  run $G run services remove-iam-policy-binding "$SERVICE" --project="$HOST" --region="$REGION" --member=allUsers --role=roles/run.invoker --all
  [ "${RUN:-0}" = 1 ] || return 0
  local t0=$SECONDS
  while ! anon_denied >/dev/null 2>&1; do
    if [ $((SECONDS-t0)) -ge "${CLOSE_WAIT_SEC:-240}" ]; then
      echo "anonymous access still allowed after $((SECONDS-t0)) s - applying the emergency stop (ingress=internal); it STAYS internal until w2b_restore"
      $G run services update "$SERVICE" --project="$HOST" --region="$REGION" --ingress=internal; return 2
    fi; sleep 5
  done
  echo "anonymous requests refused on every URL after $((SECONDS-t0)) s"; anon_denied
}

w2_emergency() {  # fastest control first: ~3 s. Ingress stays internal until you run w2b_restore.
  guard
  run $G run services update "$SERVICE" --project="$HOST" --region="$REGION" --ingress=internal
  run $G run services remove-iam-policy-binding "$SERVICE" --project="$HOST" --region="$REGION" --member=allUsers --role=roles/run.invoker --all
  echo "# service is unreachable from the internet now; run w2b_restore when you want the private service back"
}

w2b_restore() {   # only when no public grant exists; re-checks anonymous refusal and re-seals at once if anything is allowed
  guard
  [ -z "$($G run services get-iam-policy "$SERVICE" --project="$HOST" --region="$REGION" --format='value(bindings.members)')" ] || { echo "REFUSING: an invoker binding still exists"; return 1; }
  run $G run services update "$SERVICE" --project="$HOST" --region="$REGION" --ingress=all
  [ "${RUN:-0}" = 1 ] || return 0
  sleep 10; anon_denied || { echo "anonymous access allowed - sealing again"; $G run services update "$SERVICE" --project="$HOST" --region="$REGION" --ingress=internal; return 1; }
}

w5_autoclose() {   # run in the background when the window opens; sleeps until the hard-stop time, then PROVES the IAM expiry and closes
  guard; MIN_LEFT_SEC=0 assert_restricted >/dev/null || { echo "cannot read the window end"; exit 1; }
  local out="${REPORT:-$HOME/NairRoot-window/close-$(date -u +%Y%m%dT%H%M%SZ).txt}"; mkdir -p "$(dirname "$out")"
  {
    echo "window end (hard stop): $(date -u -r "$WINDOW_END_EPOCH" '+%Y-%m-%dT%H:%M:%SZ')"
    local wait=$((WINDOW_END_EPOCH + ${EXPIRY_GRACE_SEC:-30} - $(date +%s))); [ "$wait" -gt 0 ] && sleep "$wait"
    echo "== at close +${EXPIRY_GRACE_SEC:-30}s, BEFORE any action: did the IAM expiry fire on its own?"
    if anon_denied; then echo "IAM_EXPIRY_FIRED=yes"; else echo "IAM_EXPIRY_FIRED=no (the application hard stop still refuses members)"; fi
    echo "== closing (RUN=1)"; RUN=1 w2_close || echo "close returned $?"
    echo "== final state"; w3_verify
  } 2>&1 | tee "$out"; echo "report: $out"
}

w3_verify() {  # READ-ONLY (PROBE=1 additionally sends ONE request per URL with a non-listed account's ID token typed at a hidden prompt; expect 403)
  guard
  echo "invoker bindings: [$($G run services get-iam-policy "$SERVICE" --project="$HOST" --region="$REGION" --format='value(bindings.members)')]"
  echo "ingress: $($G run services describe "$SERVICE" --project="$HOST" --region="$REGION" --format='value(metadata.annotations."run.googleapis.com/ingress")')"
  assert_restricted || true
  local tok=""; [ "${PROBE:-0}" = 1 ] && { read -rs -p "ID token of an account that is NOT on the tester list: " tok; echo; }
  local u; for u in $(all_urls); do
    echo "anonymous health $u -> $(curl -sS -o /dev/null -w '%{http_code}' --max-time 15 "$u/api/health")  | anonymous API -> $(curl -sS -o /dev/null -w '%{http_code}' --max-time 15 -X POST "$u/api/member/profile")"
    [ -n "$tok" ] && echo "   non-listed account API -> $(curl -sS -o /dev/null -w '%{http_code}' --max-time 15 -X POST -H "Authorization: Bearer $tok" -H 'Content-Type: application/json' -d '{}' "$u/api/member/profile") (expect 403)"
  done
  tok=""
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

if [ "$#" -eq 0 ]; then echo "Steps: w0_deploy_note w0c_finalize w0b_route w1_open w2_close w2_emergency w2b_restore w5_autoclose w3_verify w4_drill"; exit 0; fi
for s in "$@"; do "$s"; done
