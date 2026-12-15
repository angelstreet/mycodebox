#!/bin/sh
# PreToolUse hook, every tool (owner 2026-12-15, session-limits.js): refuses the call of a session over its token limit, and a new
# subagent past the subagent limit. Plain sh because it runs before every tool call: node starts only for a subagent.
# Fails open: no state folder or an unreadable id lets the call run. Installed by scripts/install-guard-hooks.js.
in=$(cat)
d="${GHOSTY_STATE_DIR:-$HOME/.local/state/ghosty}/session-limits"
[ -d "$d" ] || exit 0
case ",$GHOSTY_GUARD_OVERRIDE," in *,session-limits,*|*,all,*) exit 0 ;; esac
# the first value of a key: Claude Code writes its own fields before the tool input
first() { case "$in" in *"\"$1\":\""*) v=${in#*"\"$1\":\""}; printf '%s' "${v%%\"*}" ;; esac; }
sid=$(first session_id)
case "$sid" in ''|*[!A-Za-z0-9_-]*) exit 0 ;; esac
if [ -s "$d/over/$sid" ]; then
  : > "$d/want/$sid.tokens"
  cat "$d/over/$sid"
  exit 0
fi
case "$(first tool_name)" in
  Agent|Task|Workflow) printf '%s' "$in" | node "$(dirname "$0")/session-limit-spawn.js" ;;
  Edit|Write|MultiEdit) case "$(first file_path)" in */ghosty/session-limits/*)
    printf '%s' '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"session-limit: only the owner changes a session limit, from the dashboard."}}' ;; esac ;;
esac
exit 0
