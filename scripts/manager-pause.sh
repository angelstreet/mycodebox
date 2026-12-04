#!/usr/bin/env bash
# Owner pause of the AI manager that survives /exit, the watchdog and the nightly restart (bug-b3fc3c48, owner 2026-12-04).
# The dashboard pause (POST /api/session-meta/manager {paused:true}) only sends Escape: the manager's own manager-wait.sh,
# ghosty-manager-watch.timer (manager-watch.sh) and ghosty-manager-fresh.timer (manager-fresh.sh) ignored it.
# This writes ownerPaused {at, by, reason} into manager.json; manager-watch.sh then does nothing, manager-fresh.sh refuses
# (MANAGER_FRESH_FORCE=1 overrides) and manager-wait.sh holds without delivering, so a paused manager is never woken.
#   scripts/manager-pause.sh on [reason]   pause (also sets the dashboard pause flag)
#   scripts/manager-pause.sh off           resume the flag; then run scripts/manager-fresh.sh --now to start the manager
#   scripts/manager-pause.sh status        prints paused / running
set -euo pipefail
STATE_DIR="${GHOSTY_STATE_DIR:-$HOME/.local/state/ghosty}"; CFG="$STATE_DIR/manager.json"
BASE="${GHOSTY_URL:-http://127.0.0.1:7777}"; BY="${MANAGER_PAUSE_BY:-owner}"
set_flag() {   # $1 = jq filter; atomic replace, keeps every other key
  local tmp; tmp=$(mktemp "$CFG.XXXX"); jq "$1" "$CFG" >"$tmp" && mv "$tmp" "$CFG"
}
case "${1:-status}" in
  on)  set_flag ".ownerPaused = {at: \"$(date -u +%FT%TZ)\", by: \"$BY\", reason: $(jq -Rn --arg r "${2:-owner pause}" '$r')}"
       curl -s -m 5 -X POST "$BASE/api/session-meta/manager" -H 'content-type: application/json' -d "{\"paused\":true,\"by\":\"$BY\"}" >/dev/null || true
       echo "manager paused (manager.json ownerPaused set)";;
  off) set_flag 'del(.ownerPaused)'
       curl -s -m 5 -X POST "$BASE/api/session-meta/manager" -H 'content-type: application/json' -d "{\"paused\":false,\"by\":\"$BY\"}" >/dev/null || true
       echo "manager pause cleared; start it with scripts/manager-fresh.sh --now";;
  status) jq -e '.ownerPaused' "$CFG" >/dev/null 2>&1 && echo "paused: $(jq -c .ownerPaused "$CFG")" || echo running;;
  *) echo "usage: manager-pause.sh on [reason] | off | status" >&2; exit 2;;
esac
