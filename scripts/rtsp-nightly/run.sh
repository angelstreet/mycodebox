#!/bin/bash
# Nightly RTSP check + replace (owner, 2026-11-11): starts one MiniMax session that runs scripts/agent/rtsp_replace.py
# and follows docs/RTSP-NIGHTLY.md. The session starts in a ~/virtualpytest worktree (owner 2026-11-20: it checks VirtualPyTest
# streams, so the dashboard groups it under virtualpytest); the tool and doc are read from the ~/ghosty-sessions checkout. Started by ~/.config/systemd/user/rtsp-nightly.timer (systemd/rtsp-nightly.*).
#
# Mode: `dry` (report only, no writes) unless <state>/rtsp-nightly/mode says `live`. The owner/manager flips it:
#   echo live > ~/.local/state/ghosty/rtsp-nightly/mode      (back: echo dry > ...)
# Private config (server URLs, ssh aliases: never in the repo): ~/.config/rtsp-nightly/env, sourced here, e.g.
#   RTSP_CHECK_SERVERS="<label>=<server url>,<label2>=<server url2>"
#   RTSP_CHECK_SSH="<host>=<ssh alias>,..."
set -uo pipefail
export PATH=/home/jndoye/.local/bin:/usr/local/bin:/bin:/usr/bin
HERE=$(cd "$(dirname "$0")" && pwd)
STATE=${GHOSTY_STATE_DIR:-$HOME/.local/state/ghosty}/rtsp-nightly
mkdir -p "$STATE"
MODE=$(tr -d '[:space:]' < "$STATE/mode" 2>/dev/null || true)
[ "$MODE" = live ] || MODE=dry
CONF=$HOME/.config/rtsp-nightly/env
[ -r "$CONF" ] || echo "rtsp-nightly: $CONF missing: the session will report 'no servers'" >&2
# The prompt names the mode; the session sources the private config itself.
PROMPT=$(mktemp "$STATE/prompt-XXXXXX.md")
{ sed "s/__MODE__/$MODE/g" "$HERE/prompt.md"; } > "$PROMPT"
# Name with the time: a second run on one day (a retry, a manual trigger) found the morning session still open and cbsession
# refused to start ("tmux session ... already exists").
# Model (audit 2026-12-01): Flash, like coc-daily. The night runs one script and reads a report; on M3 it was 1673 calls in 7 days and the
# plan window ran out at 07:19 after 308 M3 calls, while 859 Flash calls in a window did not. RTSP_NIGHTLY_MODEL=MiniMax-M3 puts it back.
exec cbsession -n "rtsp-nightly-$(date -u +%Y%m%d-%H%M)" -d "$HOME/virtualpytest" -p minimax -m "${RTSP_NIGHTLY_MODEL:-MiniMax-M3.1-Flash}" -A --local --local-reason "the nightly run needs the RTSP devices reached from codebox" -f "$PROMPT"
