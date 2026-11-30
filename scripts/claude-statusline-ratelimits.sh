#!/usr/bin/env bash
# Claude Code status-line command that also records the subscription rate limits for ghosty.
# Claude Code passes a JSON document on stdin; for Pro/Max logins it contains
# rate_limits.five_hour / seven_day {used_percentage, resets_at} after the first reply of a session.
# This script writes them to $GHOSTY_STATE_DIR/claude-rate-limits.json (atomic) and prints a short
# status line. It reads nothing but stdin; it never touches credentials.
# A session started on another Claude account (claude-accounts.js sets GHOSTY_CLAUDE_ACCOUNT=<id> next to CLAUDE_CONFIG_DIR)
# writes claude-rate-limits.<id>.json instead, so each account's windows are known.
set -u
state="${GHOSTY_STATE_DIR:-$HOME/.local/state/ghosty}"
mkdir -p "$state"
out="$state/claude-rate-limits.json"
acct="${GHOSTY_CLAUDE_ACCOUNT:-default}"
if [ "$acct" != default ] && printf '%s' "$acct" | grep -Eq '^[a-z0-9][a-z0-9_-]{0,23}$'; then out="$state/claude-rate-limits.$acct.json"; fi
in="$(cat)"
# One jq per redraw: each start costs about 25 ms and every open session redraws this line (2026-11-30: five starts, 142 ms a redraw).
# It prints the rate-limit record, the session id, the context window size and the status text (which may hold line breaks), then a
# "." line: without it $( ) would drop trailing empty lines and shift the fields. Each has its own `try`, so a field of an unexpected
# shape cannot lose the others.
parsed="$(printf '%s' "$in" | jq -r '
  (try (if .rate_limits then {at: (now * 1000 | floor), rate_limits: .rate_limits} | tojson else "" end) catch ""),
  (try (.session_id // "" | tostring | gsub("\n"; " ")) catch ""),
  (try (.context_window.context_window_size // "" | tostring | gsub("\n"; " ")) catch ""),
  (try ("\(.model.display_name // "claude")" + (if .rate_limits.five_hour then " 5h \(.rate_limits.five_hour.used_percentage | floor)%" else "" end) + (if .rate_limits.seven_day then " wk \(.rate_limits.seven_day.used_percentage | floor)%" else "" end)) catch "claude"),
  "."
' 2>/dev/null)" || parsed=$'\n\n\nclaude\n.'
rl='' sid='' win=''
if [ -n "$parsed" ]; then   # empty stdin prints nothing
  nl=$'\n'
  parsed="${parsed%"$nl."}"
  rl="${parsed%%"$nl"*}"; parsed="${parsed#*"$nl"}"
  sid="${parsed%%"$nl"*}"; parsed="${parsed#*"$nl"}"
  win="${parsed%%"$nl"*}"; text="${parsed#*"$nl"}"
fi
if [ -n "$rl" ]; then
  tmp="$(mktemp "$state/.claude-rl.XXXXXX")"
  printf '%s\n' "$rl" > "$tmp" && mv "$tmp" "$out" || rm -f "$tmp"
fi
# the context window size of this conversation, for the dashboard's usage line (session-usage.js): the conversation file does not carry it
if printf '%s' "$sid" | grep -Eq '^[0-9a-f-]{8,64}$' && printf '%s' "$win" | grep -Eq '^[1-9][0-9]*$'; then
  mkdir -p "$state/context-window"
  f="$state/context-window/$sid.json"
  [ "$(cat "$f" 2>/dev/null)" = "{\"window\":$win}" ] || printf '{"window":%s}\n' "$win" > "$f"
fi
[ -n "$parsed" ] && printf '%s\n' "$text"
exit 0
