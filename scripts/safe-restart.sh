#!/usr/bin/env bash
# A fresh idle snapshot is required twice; this is a guard, not an atomic deploy lease.
#   scripts/safe-restart.sh            refuse while work can run
#   scripts/safe-restart.sh --wait 15  wait up to 15 minutes for work to finish
# A running lane UI review (not one still queued for the machine) is waited for too, GHOSTY_REVIEW_WAIT_MIN minutes at most (default 10,
# 0 = do not wait). A running lane merge or test is waited for GHOSTY_LANE_WAIT_MIN minutes at most (default: the longest lane test
# timeout in integration.json + 5, so a restart never discards a served test that can still finish; 0 = do not wait). A lane test
# started less than GHOSTY_LANE_YOUNG_S seconds ago (default 60, 0 = wait for every one) is not waited for: it just starts over.
set -euo pipefail
WAIT_MIN=0
if [ "$#" -gt 0 ]; then
  if [ "$1" != '--wait' ] || [ "$#" -gt 2 ]; then
    echo 'usage: scripts/safe-restart.sh [--wait [minutes]]' >&2; exit 2
  fi
  WAIT_MIN="${2-10}"
  # Bound arithmetic input before expansion; one day is the maximum wait.
  if ! [[ "$WAIT_MIN" =~ ^[0-9]{1,4}$ ]] || [ "$((10#$WAIT_MIN))" -gt 1440 ]; then
    echo 'wait minutes must be an integer from 0 to 1440' >&2; exit 2
  fi
  WAIT_MIN=$((10#$WAIT_MIN))
fi
BASE="${GHOSTY_URL:-http://localhost:7777}"
REVIEW_WAIT="${GHOSTY_REVIEW_WAIT_MIN:-10}"
if ! [[ "$REVIEW_WAIT" =~ ^[0-9]{1,2}$ ]] || [ "$((10#$REVIEW_WAIT))" -gt 60 ]; then
  echo 'GHOSTY_REVIEW_WAIT_MIN must be an integer from 0 to 60' >&2; exit 2
fi
REVIEW_WAIT=$((10#$REVIEW_WAIT))
# The lane kills a test at its repo's testTimeoutMin (default 30): waiting that long + 5 is bounded and outlasts every served test
# (a VirtualPyTest test of ~20 min was cut by five self-deploy restarts at a 10 min cap, 2026-11-29). GHOSTY_REVIEW_WAIT_MIN=0 alone
# still means do not wait at all.
LANE_WAIT="${GHOSTY_LANE_WAIT_MIN-}"
if [ -z "$LANE_WAIT" ]; then
  if [ "$REVIEW_WAIT" -eq 0 ]; then LANE_WAIT=0; else
    LANE_WAIT=$(python3 -c '
import json, sys
try: repos = json.load(open(sys.argv[1])).get("repos") or {}
except Exception: repos = {}
ok = lambda v: isinstance(v, (int, float)) and not isinstance(v, bool) and v > 0
m = [r.get("testTimeoutMin") if ok(r.get("testTimeoutMin")) else 30 for r in repos.values() if isinstance(r, dict)] or [30]
print(min(120, int(max(m)) + 5))
' "${GHOSTY_STATE_DIR:-${HOME:-}/.local/state/ghosty}/integration.json" 2>/dev/null || echo 35)
  fi
fi
if ! [[ "$LANE_WAIT" =~ ^[0-9]{1,3}$ ]] || [ "$((10#$LANE_WAIT))" -gt 120 ]; then
  echo 'GHOSTY_LANE_WAIT_MIN must be an integer from 0 to 120' >&2; exit 2
fi
LANE_WAIT=$((10#$LANE_WAIT))
LANE_YOUNG="${GHOSTY_LANE_YOUNG_S-60}"
if ! [[ "$LANE_YOUNG" =~ ^[0-9]{1,3}$ ]] || [ "$((10#$LANE_YOUNG))" -gt 600 ]; then
  echo 'GHOSTY_LANE_YOUNG_S must be an integer from 0 to 600' >&2; exit 2
fi
LANE_YOUNG=$((10#$LANE_YOUNG))
REVIEWS="${GHOSTY_STATE_DIR:-${HOME:-}/.local/state/ghosty}/integration/ui-review/"
STATE="${GHOSTY_STATE_DIR:-${HOME:-}/.local/state/ghosty}"
# Lane hold (manager 2026-11-29: five self-deploy restarts in 23 min each cut one VirtualPyTest turn's UI review). The lane writes
# <state>/integration/restart-hold.json: the in-turn UI reviews running now, also while they still wait for the machine lock
# (review_running below sees only the holder), and the self-deploy requests still queued or running. Two more waits, each bounded:
#   turn:   an in-turn lane UI review, GHOSTY_TURN_REVIEW_WAIT_MIN (else integration.json restartTurnReviewWaitMin, default 8)
#   gather: more self deploys queued close behind, GHOSTY_RESTART_GATHER_MIN (else restartGatherMin, default 10): they share one restart
# 0 turns either off. GHOSTY_REVIEW_WAIT_MIN=0 turns every lane wait off: the way to restart at once (a broken dashboard); the deploy
# guard below still applies to every restart.
hold_cfg() {
  python3 -c '
import json, sys
try: v = json.load(open(sys.argv[1])).get(sys.argv[2])
except Exception: v = None
print(v if isinstance(v, int) and not isinstance(v, bool) and 0 <= v <= 60 else sys.argv[3])
' "$STATE/integration.json" "$1" "$2" 2>/dev/null || echo "$2"
}
if [ "$REVIEW_WAIT" -eq 0 ]; then TURN_WAIT=0; GATHER_WAIT=0; else
  TURN_WAIT="${GHOSTY_TURN_REVIEW_WAIT_MIN-$(hold_cfg restartTurnReviewWaitMin 8)}"
  GATHER_WAIT="${GHOSTY_RESTART_GATHER_MIN-$(hold_cfg restartGatherMin 10)}"
fi
for v in "$TURN_WAIT" "$GATHER_WAIT"; do
  if ! [[ "$v" =~ ^[0-9]{1,2}$ ]] || [ "$((10#$v))" -gt 60 ]; then echo 'GHOSTY_TURN_REVIEW_WAIT_MIN / GHOSTY_RESTART_GATHER_MIN must be an integer from 0 to 60' >&2; exit 2; fi
done
TURN_WAIT=$((10#$TURN_WAIT)); GATHER_WAIT=$((10#$GATHER_WAIT))
# -> "turn <ids>" | "gather <ids>" | "" from the lane hold file of the RUNNING server (its pid alive and a server.js process). Cannot
# tell = nothing to wait for: never blocks. $1 = which kinds to look at (turn, gather or both).
lane_hold() {
  python3 -c '
import json, os, sys, time
try:
    h = json.load(open(sys.argv[1]))
    pid = int(h["pid"])
    if "server.js" not in open("/proc/%d/cmdline" % pid, "rb").read().decode(errors="replace"): sys.exit(0)
except Exception: sys.exit(0)
kinds = sys.argv[2].split(",")
fresh = lambda x: isinstance(x, dict) and isinstance(x.get("id"), str)
turn = [x["id"] for x in h.get("turnReviews") or [] if fresh(x)]
ahead = [x for x in h.get("selfAhead") or [] if isinstance(x, str)]
if "turn" in kinds and turn: print("turn " + " ".join(turn[:5]))
elif "gather" in kinds and ahead: print("gather " + " ".join(ahead[:5]))
' "$STATE/integration/restart-hold.json" "$1" 2>/dev/null || true
}

# A restart throws a running review away and the resumed request starts it over (one review restarted 5 times, 2026-11-28).
# Read-only look at /proc: the reviewer writing under THIS install's state dir that HOLDS the machine's review lock (one only
# queued for it, or reviewing a still-queued request, has nothing to lose: every restart waited 10 min on those, 2026-11-29). Cannot tell = no review: never blocks.
review_running() {
  python3 -c '
import os, sys
lane = set()
for pid in os.listdir("/proc"):
    if not pid.isdigit(): continue
    try: a = open("/proc/" + pid + "/cmdline", "rb").read().decode(errors="replace").split("\0")
    except OSError: continue
    # a review of a still-queued request (<id>-q) is redone at its turn: nothing to lose, never waited for
    if any(os.path.basename(v) == "ui_review_gate.py" for v in a) and any(v == "--out" and n.startswith(sys.argv[1]) and not n[len(sys.argv[1]):].split("/")[0].endswith("-q") for v, n in zip(a, a[1:])):
        lane.add(pid)
try:
    inode = str(os.stat(sys.argv[2]).st_ino)
    locks = [l.split() for l in open("/proc/locks")]
except OSError: sys.exit(1)
# "1: FLOCK ADVISORY WRITE <pid> <major>:<minor>:<inode> 0 EOF"; a blocked waiter has "->" second and does not match
sys.exit(0 if any(len(f) > 5 and f[1] == "FLOCK" and f[4] in lane and f[5].split(":")[-1] == inode for f in locks) else 1)
' "$REVIEWS" "${UI_REVIEW_STATE_DIR:-${HOME:-}/.local/state/ui-review}/gate.lock"
}

# A restart also kills a lane merge or test running in <state>/integration/wt/<id> (another repo's: the resumed request starts the
# test over; a VirtualPyTest test lost ~3 min to a self-deploy restart, 2026-11-29). Read-only /proc look: a process whose cwd is
# a request's own tree (wt/int-<hex>, not the -q / -live review trees: the UI review check above covers those). Cannot tell = none.
# Waiting for every test starved the restart (2026-11-30: one mycodebox test after the next, merged code not loaded for over 1 h,
# each retry waiter starting its limits again). So a tree whose oldest process is younger than LANE_YOUNG s is not busy: the
# boundary between two tests then lasts long enough for a 15 s poll to see it. A git command (merge, push) is waited for at any age.
# Exit 0 = busy; exit 1 = free, and the young trees a restart would start over are printed.
lane_test_running() {
  python3 -c '
import os, re, sys
wt = os.path.realpath(sys.argv[1]); young = int(sys.argv[2]); age = {}
up = float(open("/proc/uptime").read().split()[0]); hz = os.sysconf("SC_CLK_TCK")
for pid in os.listdir("/proc"):
    if not pid.isdigit(): continue
    try: cwd = os.readlink("/proc/" + pid + "/cwd")
    except OSError: continue
    rel = os.path.relpath(cwd, wt)
    tree = rel.split(os.sep)[0]
    if rel.startswith(".") or not re.fullmatch(r"int-[0-9a-f]+", tree): continue
    try:
        comm, rest = open("/proc/" + pid + "/stat").read().split("(", 1)[1].rsplit(") ", 1)
        old = up - int(rest.split()[19]) / hz
    except (OSError, ValueError, IndexError): sys.exit(0)   # it is there and its age is unknown: wait
    if comm == "git": sys.exit(0)
    age[tree] = max(age.get(tree, 0), old)
if any(a >= young for a in age.values()): sys.exit(0)
for tree, a in age.items(): print("%s (%d s)" % (tree, a))
sys.exit(1)
' "${GHOSTY_STATE_DIR:-${HOME:-}/.local/state/ghosty}/integration/wt" "$LANE_YOUNG"
}
# -> the lane work a restart would throw away and that is still waited for ("" = none); each kind has its own limit
work_running() {
  local kinds='' h
  if [ "$REVIEW_WAIT" -gt 0 ] && review_running; then echo 'review'; return; fi
  if [ "$LANE_WAIT" -gt 0 ] && lane_test_running >/dev/null; then echo 'lane'; return; fi
  [ "$TURN_WAIT" -gt 0 ] && kinds='turn'
  [ "$GATHER_WAIT" -gt 0 ] && kinds="${kinds:+$kinds,}gather"
  [ -n "$kinds" ] || return 0
  h=$(lane_hold "$kinds")
  [ -n "$h" ] && echo "${h%% *}"
  return 0
}

check_idle() {
  local response now
  if ! response=$(curl --fail --silent --show-error --max-time 5 --write-out '\n%{http_code}' "$BASE/api/deploys"); then
    echo 'NOT restarting: deploy API unavailable' >&2; return 4
  fi
  answered=1; misses=0
  now=$(date +%s%3N)
  # Exit 1 means known busy; exit 3 means the registry is unavailable (retried under --wait, never idle); exit 2 means unknown.
  printf '%s' "$response" | python3 -c '
import json, math, sys
try:
    raw, status = sys.stdin.read().rsplit("\n", 1)
    if len(status) != 3 or not status.isdecimal() or not 200 <= int(status) < 300:
        raise ValueError()
    def unique(pairs):
        result = {}
        for key, value in pairs:
            if key in result: raise ValueError()
            result[key] = value
        return result
    d = json.loads(raw, object_pairs_hook=unique)
    # The runner could not read the lease registry (service down, mid-deploy): a transient unknown. Name the cause and let
    # --wait retry (exit 3); it is never read as idle. A stale timestamp or a missing error text stays a plain refusal.
    if isinstance(d, dict) and d.get("ok") is False and isinstance(d.get("error"), str) and d["error"] and type(d.get("at")) in (int, float) and 0 <= int(sys.argv[1]) - d["at"] <= 60000:
        print("NOT restarting: lease registry unavailable (" + d["error"][:200].replace("\n", " ") + ")", file=sys.stderr)
        sys.exit(3)
    if not isinstance(d, dict) or d.get("ok") is not True or d.get("error") != "": raise ValueError()
    at = d.get("at")
    if type(at) not in (int, float) or not math.isfinite(at) or not 0 <= int(sys.argv[1]) - at <= 60000: raise ValueError()
    if type(d.get("enabled")) is not bool or not isinstance(d.get("running"), dict): raise ValueError()
    if not isinstance(d.get("deploys"), list): raise ValueError()
    if not isinstance(d.get("envs"), list) or any(not isinstance(e, str) or not e for e in d["envs"]): raise ValueError()
    if any(not key or not isinstance(value, str) or not value for key, value in d["running"].items()): raise ValueError()
    states = {"awaiting-approval", "queued", "approved", "running", "done", "failed", "cancelled"}
    ids = set()
    busy = bool(d["running"])
    for item in d["deploys"]:
        if not isinstance(item, dict) or item.get("state") not in states: raise ValueError()
        if any(not isinstance(item.get(k), str) or not item[k] for k in ("id", "env")): raise ValueError()
        if "blocked" in item and type(item["blocked"]) is not bool: raise ValueError()
        if item["id"] in ids: raise ValueError()
        ids.add(item["id"])
        # awaiting-approval does NOT block: it can only be approved after the restart (it would deadlock the restart)
        # approved = owner said yes, the runner starts it as soon as its leases are free: busy whether or not the runner is on
        # `blocked` (runner Q199) = the last start attempt for the deploy was refused (a held lease or a ticket): it
        # cannot start before the restart, so it is not pending work. An older server without the field keeps the safe rule.
        blocked = item.get("blocked", False)
        busy |= item["state"] == "running" or (not blocked and (item["state"] == "approved" or (d["enabled"] and item["state"] == "queued")))
except Exception:
    print("NOT restarting: invalid, unsuccessful, or stale deploy snapshot", file=sys.stderr)
    sys.exit(2)
sys.exit(1 if busy else 0)
' "$now"
}

deadline=$(( $(date +%s) + WAIT_MIN * 60 ))
review_deadline=''; lane_deadline=''; turn_deadline=''; gather_deadline=''
# One slow answer must not end a wait: a 5 s timeout killed a waiter after 8.5 min on a loaded host (2026-11-30). Only after the API
# has answered in this run, only under --wait, MISS_MAX times in a row at most, never read as idle. Never answered = refuse at once.
answered=0; misses=0; MISS_MAX=3
started=$(date +%s)
# Each in-turn review gets its own TURN_WAIT (a turn that starts while an earlier one was waited for did not get 2 min of its
# 8 on 11-29 22:15Z), and at most TURN_MAX turns are waited for in a row: TURN_WAIT x TURN_MAX minutes at most in all.
turn_ids=''; turn_n=0; TURN_MAX=2
while :; do
  if check_idle; then
    HOLD_IDS=''
    kind=$(work_running)
    [ "$kind" = turn ] || [ "$kind" = gather ] && HOLD_IDS=$(lane_hold "$kind" | cut -d' ' -f2-)
    if [ -n "$kind" ]; then
      now=$(date +%s)
      case "$kind" in
        review) work='a UI review'; cap=$REVIEW_WAIT ;;
        lane) work='a lane merge or test'; cap=$LANE_WAIT ;;
        turn) work="the in-turn UI review of $HOLD_IDS"; cap=$TURN_WAIT ;;
        gather) work="the self deploy of $HOLD_IDS (queued close behind: one restart for both)"; cap=$GATHER_WAIT ;;
      esac
      dl_var="${kind}_deadline"
      if [ "$kind" = turn ] && [ "$HOLD_IDS" != "$turn_ids" ] && [ "$turn_n" -lt "$TURN_MAX" ]; then turn_deadline=""; turn_ids=$HOLD_IDS; turn_n=$((turn_n + 1)); fi
      if [ -z "${!dl_var}" ]; then printf -v "$dl_var" '%s' $(( now + cap * 60 )); echo "$(date -u +%H:%M:%SZ) $work is running, waiting up to $cap min for it (restart pending, not live yet)..." >&2; fi
      if [ "$now" -lt "${!dl_var}" ]; then
        sleep 15
        deadline=$(( deadline + 15 ))   # time spent on lane work does not use up the deploy wait
        continue                        # the deploy guard is read again from the start
      fi
      case "$kind" in
        review) echo "$work is still running after $cap min: going ahead (the resumed request runs it again)" >&2
          REVIEW_WAIT=0; [ -n "$(work_running)" ] && continue ;;
        lane) echo "$work is still running after $cap min: going ahead (the resumed request runs it again)" >&2; LANE_WAIT=0 ;;   # a lane test keeps its own limit
        turn) echo "$(date -u +%H:%M:%SZ) CUT A TURN: $work is still running after $cap min: restarting (the resumed request reviews again)" >&2
          printf '{"at":"%s","kind":"turn-review-cut","ids":"%s","waitedMin":%s}\n' "$(date -u +%FT%TZ)" "$HOLD_IDS" "$cap" >>"$STATE/integration/restart-cuts.jsonl" 2>/dev/null || true
          TURN_WAIT=0; continue ;;
        gather) echo "$(date -u +%H:%M:%SZ) $work still not deployed after $cap min: restarting without it" >&2; GATHER_WAIT=0; continue ;;
      esac
    fi
    # Recheck immediately before the operation; a subsequent deploy race still requires a lease to prevent.
    if check_idle; then break; else status=$?; fi
  else
    status=$?
  fi
  if [ "$status" -eq 4 ]; then
    { [ "$WAIT_MIN" -gt 0 ] && [ "$answered" -eq 1 ] && [ "$misses" -lt "$MISS_MAX" ] && [ "$(date +%s)" -lt "$deadline" ]; } || exit 2
    misses=$(( misses + 1 ))
    echo "$(date -u +%H:%M:%SZ) the deploy API did not answer, trying again ($misses of $MISS_MAX)..." >&2
    sleep 15
    continue
  fi
  { [ "$status" -eq 1 ] || { [ "$status" -eq 3 ] && [ "$WAIT_MIN" -gt 0 ]; }; } || exit 2
  if [ "$(date +%s)" -ge "$deadline" ]; then
    if [ "$status" -eq 3 ]; then echo 'NOT restarting: the lease registry stayed unavailable for the whole wait' >&2; exit 2; fi
    echo 'NOT restarting: deploy work is running or can start automatically' >&2
    echo 'wait for completion, or use: scripts/safe-restart.sh --wait 15' >&2
    exit 1
  fi
  [ "$status" -eq 3 ] && what='lease registry unavailable' || what='deploy work pending'
  echo "$(date -u +%H:%M:%SZ) $what, waiting..." >&2
  sleep 15
done

echo "$(date -u +%H:%M:%SZ) waited $(( ($(date +%s) - started) / 60 )) min in all before the restart" >&2
young=''
[ "$LANE_WAIT" -gt 0 ] && young=$(lane_test_running | tr '\n' ' ' || true)
[ -n "$young" ] && echo "$(date -u +%H:%M:%SZ) not waiting for a lane test just started (it starts over): $young" >&2
if sudo -n systemctl restart ghosty-sessions; then
  echo 'restarted via systemctl'
else
  echo 'restart failed; no PID fallback attempted' >&2
  exit 2
fi
# The usage tailer (usage/*.js: ledger, waste, loops) is its own unit: without this a merged usage/ change stayed dormant until a
# reboot (token audit 2026-11-28: two loop fixes merged and "deployed", the summary still showed old counts). It keeps offsets on
# disk and its ids are deterministic, so a restart loses nothing. try-restart: only if it runs here; best effort, never fails the restart.
sudo -n systemctl try-restart ghosty-usage || echo 'usage tailer restart failed (ghosty-sessions was restarted)' >&2
