#!/usr/bin/env bash
# OpenCode Go status-line command that records the subscription rate limits for ghosty.
# OpenCode Go passes a JSON document on stdin; for paid logins it contains
# rate_limits.weekly / rate_limits.monthly { used_percentage, resets_at } after the first reply of a session.
# This script writes them to $GHOSTY_STATE_DIR/opencode-rate-limits.json (atomic) and prints a short
# status line. It reads nothing but stdin; it never touches credentials.
set -u
state="${GHOSTY_STATE_DIR:-$HOME/.local/state/ghosty}"
mkdir -p "$state"
out="$state/opencode-rate-limits.json"
in="$(cat)"
# One jq per redraw. Prints the rate-limit record then a "." line, each in its own `try` so a field of an
# unexpected shape cannot lose the others.
parsed="$(printf '%s' "$in" | jq -r '
  (try (if .rate_limits then {at: (now * 1000 | floor), rate_limits: .rate_limits} | tojson else "" end) catch ""),
  "."
' 2>/dev/null)" || parsed=$'\n\n.'
rl=''
if [ -n "$parsed" ]; then
  nl=$'\n'
  parsed="${parsed%"$nl."}"
  rl="${parsed%%"$nl"*}"
fi
if [ -n "$rl" ]; then
  tmp="$(mktemp "$state/.opencode-rl.XXXXXX")"
  printf '%s\n' "$rl" > "$tmp" && mv "$tmp" "$out" || rm -f "$tmp"
fi
exit 0
