#!/bin/sh
# PostToolUse(Bash) hook: cap a large command output at about 8,000 characters and save the rest to a file (scripts/bash-output-cap.js).
# Installed by scripts/install-guard-hooks.js; the entry runs the live checkout's copy. Plain sh fast path: a hook input shorter
# than the cap cannot carry a larger output, so node starts only for a large result. Fails open: any error prints nothing and the
# tool keeps its output. Switch off: GHOSTY_OUTPUT_CAP=off in the session's environment.
case ",${GHOSTY_OUTPUT_CAP:-}," in *,off,*|*,0,*) exit 0 ;; esac
cap=${GHOSTY_OUTPUT_CAP:-8000}
case "$cap" in ''|*[!0-9]*) cap=8000 ;; esac
in=$(cat)
[ "${#in}" -gt "$cap" ] || exit 0
d=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd) || exit 0
printf '%s' "$in" | exec node "$d/bash-output-cap.js"
