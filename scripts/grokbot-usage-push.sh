#!/usr/bin/env bash
# Push ONE Grok Bot usage snapshot to the dashboard (on demand; there is no poller and no timer).
#   scripts/grokbot-usage-push.sh snapshot.json
#   <producer> | scripts/grokbot-usage-push.sh
# $GHOSTY_URL is the base dashboard URL (e.g. the tailnet URL); default http://127.0.0.1:$PORT (7777).
set -euo pipefail

if [ "$#" -gt 1 ]; then echo "usage: $0 [snapshot.json]  (or the JSON on stdin)" >&2; exit 2; fi
src="${1:--}"
if [ "$src" = "-" ]; then body="$(cat)"; else body="$(cat "$src")"; fi
base="${GHOSTY_URL:-http://127.0.0.1:${PORT:-7777}}"
curl -sS -X POST -H 'content-type: application/json' --data-binary "$body" "${base%/}/api/grokbot-usage"
echo
