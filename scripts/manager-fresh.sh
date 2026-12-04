#!/usr/bin/env bash
# Restart the manager agent in a FRESH Claude session (short context = cheap wakes). Its state lives in files
# (manager.json, manager-actions.jsonl, manager-events.jsonl + its last-seen, MANAGER.md), so nothing that matters is lost.
# The relaunch reuses AGENT_CMD_CLAUDE (default skips permission prompts: owner decision 2026-10-11) and pre-accepts folder trust.
# Waits (up to 60 min) until the manager is idle with no draft, /exit, relaunch on Sonnet (MANAGER_MODEL overrides), send the restart kickoff.
#   scripts/manager-fresh.sh            (cron: nightly)
#   scripts/manager-fresh.sh --now      (manager-watch.sh: relaunch a dead manager without the wait and without /exit)
# Environment (manager-context-cap.js, and verifying this path on a throw-away session):
#   MANAGER_FRESH_SESSION     tmux session to restart (default manager)
#   MANAGER_FRESH_WAIT_TRIES  idle checks 30 s apart before giving up (default 120 = 60 min); the context cap passes 1
#   MANAGER_FRESH_REASON      why, named in the kickoff (default "nightly restart")
#                             Set = the caller (account switch, context cap) reports a failure; unset (nightly, watchdog) this script does
#   MANAGER_FRESH_ACCOUNT     Claude account to relaunch on (default: the active one)
#   MANAGER_FRESH_LIMIT=1     the pane is stopped on a usage limit (manager-rotation.js): no idle wait; close the limit menu, then /exit
#   MANAGER_FRESH_KICK        whole kickoff text instead of the manager's (a throw-away session must not start managing)
# Exit 3 = the session was never idle, nothing was touched (the context cap retries later); 1 = any other failure.
set -euo pipefail
S="${MANAGER_FRESH_SESSION:-manager}"; export MANAGER_FRESH_SESSION="$S"
case "$S" in *[!A-Za-z0-9._-]*|'') echo "bad session name" >&2; exit 1;; esac
TRIES="${MANAGER_FRESH_WAIT_TRIES:-120}"; case "$TRIES" in ''|*[!0-9]*) TRIES=120;; esac
REASON="${MANAGER_FRESH_REASON:-nightly restart}"
BASE="${GHOSTY_URL:-http://127.0.0.1:7777}"; H=(-H 'content-type: application/json' -H "origin: $BASE")
SCRIPT_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
. "$SCRIPT_DIR/pane-has-claude.sh"
STATE_DIR="${GHOSTY_STATE_DIR:-$HOME/.local/state/ghosty}"
# A notice to the owner (normal priority: their digest, nobody is woken at 03:30). It never fails the restart; one not sent is said in the log.
owner_notice() {   # title body tag
  local token; token=$(cat "$STATE_DIR/reporter.token" 2>/dev/null) || { echo "notice not sent (no reporter token): $1" >&2; return 0; }
  python3 -c "import json,sys;print(json.dumps(dict(title=sys.argv[1][:120],body=sys.argv[2][:1000],tag=sys.argv[3][:60],priority='default')))" "$1" "$2" "$3" |
    curl -s -m 10 -X POST "$BASE/api/alert" "${H[@]}" -H @<(printf 'x-ghosty-reporter-token: %s' "$token") -d @- | grep -q '"ok":true' || echo "notice not sent: $1" >&2
}
# A failed nightly run or dead-manager relaunch told nobody (2026-11-30). The same failure is sent once in 6 h (the watchdog retries).
WHY=
tell_failure() {
  local rc=$? stamp="$STATE_DIR/manager-fresh.$S.failed" why="${WHY:-it stopped on an unexpected error}"
  if [ "$rc" = 0 ] || [ -n "${MANAGER_FRESH_REASON:-}" ]; then return 0; fi
  [ -n "$(find "$stamp" -mmin -360 2>/dev/null)" ] && [ "$(cat "$stamp")" = "$why" ] && return 0
  { mkdir -p "$STATE_DIR" && printf '%s\n' "$why" > "$stamp"; } 2>/dev/null || true
  owner_notice "$S was not restarted" "The fresh restart of $S failed: $why (exit $rc). Details: journalctl -u ghosty-manager-fresh (nightly) or ghosty-manager-watch." "manager-fresh-failed-$S" || true
}
trap tell_failure EXIT
COPIED=()
# Esc removes the closing session's drafts from the review list: say how many went and where their copies are, or they are forgotten.
tell_set_aside() {
  local f n=0 where="$STATE_DIR/feedback-drafts"
  [ "${#COPIED[@]}" -gt 0 ] || return 0
  while IFS= read -r f; do [ -f "$f" ] || n=$((n+1)); done < <(printf '%s\n' "${COPIED[@]}" | sort -u)
  [ "$n" -gt 0 ] || return 0
  case "$where" in "$HOME"/*) where="~${where#"$HOME"}";; esac
  echo "$n feedback draft(s) set aside, copies in $where"
  owner_notice "$n feedback draft(s) set aside by the $S restart" "They left the Claude Code review list without being sent. Copies are in $where on codebox." "manager-fresh-drafts-$S" || true
}
# Copies every queued Claude Code feedback draft (any account's config dir) to the state dir; fails when there is none to copy.
keep_feedback_drafts() {
  local to="$STATE_DIR/feedback-drafts" f n=0
  mkdir -p "$to" || return 1
  for f in "$HOME"/.claude/feedback/drafts/*.json "$HOME"/.claude-accounts/*/feedback/drafts/*.json; do
    [ -f "$f" ] || continue
    cp -p "$f" "$to/" || return 1
    COPIED+=("$f")
    n=$((n+1))
  done
  [ "$n" -gt 0 ] && echo "feedback drafts panel: $n draft file(s) copied to $to, closing it with Esc"
}
# The timer's PATH may lack the user-local CLI dir the old hard-coded path used.
export PATH="$HOME/.local/bin:$PATH"
CMD=$(node "$SCRIPT_DIR/manager-command.js")
NOW=0; if [ "${1:-}" = "--now" ]; then NOW=1; fi
# Owner pause (scripts/manager-pause.sh, bug-b3fc3c48): the nightly timer and the watchdog never start a paused manager.
# Exit 0 so the timer unit does not read as failed; MANAGER_FRESH_FORCE=1 starts it anyway.
if [ "${MANAGER_FRESH_FORCE:-0}" != 1 ] && jq -e .ownerPaused "${GHOSTY_STATE_DIR:-$HOME/.local/state/ghosty}/manager.json" >/dev/null 2>&1; then echo "manager-fresh: the owner paused the manager (scripts/manager-pause.sh off to resume); not started"; exit 0; fi
# An unreachable dashboard (empty body) or a half-written one must not crash this with a traceback: report
# "unknown" and let the caller decide. "unknown" matches no restartable state, so the wait ends in "not restarted".
state() { curl -s -m 5 "$BASE/api/sessions" | python3 -c "
import json,sys
try: v=json.load(sys.stdin)['status'].get('$S',{})
except Exception: v={}
s=v.get('stall') if isinstance(v.get('stall'),dict) else {}
print(v.get('state') or 'unknown', 'draft' if s.get('draft') else 'ok')
"; }
# Abort BEFORE touching tmux if the launch command cannot run: typing it into a shell would only print "command not found",
# and the KICK text after it would then be typed into that bare shell. Skip leading VAR=value words (env prefixes).
exe=
# Also look through wrappers (env, exec, nohup, command) and their options to the real executable.
for w in $CMD; do case "$w" in *=*|env|exec|nohup|command|-*) ;; *) exe=$w; break;; esac; done
if [ -z "$exe" ] || ! command -v "$exe" >/dev/null 2>&1; then
  WHY="the manager command was not found"
  echo "manager command not found: '${exe:-<empty>}' (check AGENT_CMD_CLAUDE and that its .env is loaded); not restarted" >&2; exit 1
fi
# --now (manager-watch, manager-resume skill): a missing session is a dead manager too. Recreate the tmux session in the
# manager's own worktree (MANAGER_DIR, default ~/ghosty-sessions-manager, else ~/ghosty-sessions); it then counts as dead below.
if ! tmux has-session -t "=$S" 2>/dev/null; then
  [ "$NOW" = 1 ] || { WHY="there is no $S session"; echo "no $S session"; exit 1; }
  mdir="${MANAGER_DIR:-$HOME/ghosty-sessions-manager}"; [ -d "$mdir" ] || mdir="$HOME/ghosty-sessions"
  tmux new-session -d -s "$S" -c "$mdir" || { WHY="the $S session could not be created"; echo "could not create the $S session in $mdir" >&2; exit 1; }
  _oe=$(tmux set-option -t "=$S:" @ghosty_parent "$S" 2>&1) || echo "could not record the opener of $S: ${_oe:-tmux failed}" >&2   # the opener the tick reads; a failure is said, not hidden (bug-c4485fab, suggestion 1)
  echo "no $S session: created it in $mdir"
fi
pane=$(tmux display -p -t "=$S:" '#{pane_pid}')
# A pane with no claude process under it is a bare shell: the manager is dead (its /exit succeeded and the relaunch
# failed readiness, or the agent was killed). --now then skips BOTH the idle wait and the /exit (there is nothing to
# exit, and no point waiting for an "idle" that can never come) and goes straight to trust + launch + readiness + kick.
# With claude still alive, --now behaves exactly like the normal mode.
dead=0; pane_has_claude "$pane" || dead=1
if [ "$NOW" = 1 ] && [ "$dead" = 1 ]; then
  echo "manager pane has no claude process: relaunching now (--now)"
else
  if [ "${MANAGER_FRESH_LIMIT:-}" = 1 ]; then
    # A usage-limit stop is never "idle" on the board (a menu, an error); Escape closes the menu. Nothing clears the box: a person's
    # half-typed text stays, and the dashboard then holds the /exit below.
    tmux send-keys -t "=$S:" Escape; sleep 2
  else
  # "waiting ok" counts as restartable: the state lives in files, so a manager that ended its turn on a
  # needs-owner question keeps everything it wrote and just needs its loop restored.
  for i in $(seq 1 "$TRIES"); do case "$(state)" in "done ok"|"idle ok"|"waiting ok") break;; esac; if [ "$i" -lt "$TRIES" ]; then sleep 30; fi; done
  case "$(state)" in "done ok"|"idle ok"|"waiting ok") ;; *) WHY="it was never idle"; echo "manager never idle, not restarted"; exit 3;; esac
  fi
  # /exit must never land on a person's unsent text. The dashboard parks it then: take it back (delivered later it would end the manager
  # with nothing to relaunch it) and give up, like a manager that was never idle.
  reply=$(curl -s -X POST "$BASE/api/send/$S" "${H[@]}" -d '{"keys":"/exit","enter":true,"by":"manager-fresh"}')
  case "$reply" in
    *'"queued":true'*)
      id=$(printf '%s' "$reply" | sed -n 's/.*"id":"\([A-Za-z0-9-]*\)".*/\1/p')
      curl -s -X DELETE "$BASE/api/send-queue/$id?by=manager-fresh" "${H[@]}" >/dev/null
      WHY="unsent text is in its input box"
      echo "a person's unsent text is in the manager box: /exit not typed (queued entry cancelled), not restarted"; exit 3;;
    *'"ok":false'*) WHY="the dashboard refused /exit"; echo "/exit refused, nothing typed, not restarted: $reply"; exit 3;;
  esac
  for i in $(seq 1 30); do
    pane_has_claude "$pane" || break
    # /exit with background work (its waits, a scheduled sweep) asks first: option 1 "Exit and stop tasks" is preselected
    screen=$(tmux capture-pane -p -t "=$S:")
    case "$screen" in
      *"Exit and stop tasks"*) tmux send-keys -t "=$S:" Enter ;;
      # /exit with unsent feedback drafts asks too (2026-11-30: the nightly restart failed on it). Enter would send them outside, so never
      # that: copy the draft files aside, then Esc ("discard and exit"). No copy, no Esc.
      *"unsent feedback draft"*"Esc to discard and exit"*) keep_feedback_drafts && tmux send-keys -t "=$S:" Escape ;;
    esac
    sleep 1
  done
  tell_set_aside
  pane_has_claude "$pane" && { WHY="claude did not exit after /exit"; echo "claude did not exit"; exit 1; }
fi
# The manual checkout is the manager's: a throw-away session (MANAGER_FRESH_SESSION) must not move it. A failed update never stops the restart, but it
# is never silent (2026-11-26: an uncommitted line in the checkout would have left the manager on old rules): manager event + a warning in the kickoff.
MANUAL_WARN=
if [ "$S" = manager ] && ! MERR=$({ git -C "$HOME/vpt-manager" fetch -q origin && git -C "$HOME/vpt-manager" checkout -q --detach origin/task44-ai-manager; } 2>&1); then
  MERR=$(printf '%s' "$MERR" | tr '\n\t' '  ' | cut -c1-200)
  echo "manager manual NOT updated: $MERR" >&2
  node --input-type=module -e "import {pathToFileURL} from 'node:url'; const m=await import(pathToFileURL(process.argv[1]).href); await m.createManagerEvents({stateDir:process.argv[2]}).record({key:'manual:update-failed',title:'manager manual not updated: old rules may be in force',body:'~/vpt-manager could not move to origin/task44-ai-manager: '+process.argv[3],priority:'high'})" "$SCRIPT_DIR/../manager-events.js" "${GHOSTY_STATE_DIR:-$HOME/.local/state/ghosty}" "$MERR" || echo "manager manual: the event was not recorded" >&2
  MANUAL_WARN="WARNING: your manual in ~/vpt-manager was NOT updated to origin/task44-ai-manager and may hold old rules (git: $MERR). Fix that checkout first, keeping any uncommitted line. "
fi
# Another Claude account keeps its own .claude.json: trust the folder where the launch command will look for it.
acct_json=; case "$CMD" in "CLAUDE_CONFIG_DIR='"*) acct_dir=${CMD#"CLAUDE_CONFIG_DIR='"}; acct_json="${acct_dir%%\'*}/.claude.json";; esac
node --input-type=module -e "import {pathToFileURL} from 'node:url'; const t=await import(pathToFileURL(process.argv[1]).href); await (process.argv[3] ? t.trustClaude(process.argv[2], process.argv[3]) : t.trustFolder('claude', process.argv[2])).catch(()=>{})" "$SCRIPT_DIR/../trust.js" "$(tmux display -p -t "=$S:" '#{pane_current_path}')" "$acct_json" || true   # best effort
tmux send-keys -t "=$S:" -l "$CMD"; sleep 0.3; tmux send-keys -t "=$S:" Enter
ready=0
# Current Claude Code no longer prints "remote-control is active" under --remote-control; it prints a session link
# (https://claude.ai/code/session_...) and the normal prompt footer ("bypass permissions on"). Accept any of them,
# but only when a claude process is actually running under the pane — a bare shell that happens to show an old
# link from a previous session must not count, otherwise the kickoff would land in the wrong pane.
for i in $(seq 1 30); do sleep 2; if pane_has_claude "$pane" && tmux capture-pane -p -t "=$S:" | grep -qE "remote-control is active|claude\.ai/code/session_|bypass permissions on"; then ready=1; break; fi; done
# Never type the kickoff into a pane that is not the agent (launch failed, bare shell, login prompt).
[ "$ready" = 1 ] || { WHY="the new Claude did not become ready in 60 s"; echo "manager did not show readiness in 60s; kickoff NOT sent" >&2; exit 1; }
sleep 3
KICK='Fresh start of the AI manager ('"$REASON"', short context on purpose). Read ONLY ~/vpt-manager/docs/tasks/TASK-44-MANAGER-INDEX.md (hard floors, the STATUS words, the standing owner rules and which manual section handles each event kind); never read the whole manual: open one section only when its event arrives, with the bounded command the index gives. Lean output (owner 2026-12-03, token bleed): every command result stays in your context, so cap every Bash (| tail -40, | head -c 3000, jq the fields you need), never dump a whole pane, event list or /api/sessions; the wake summary and the status scan are compact by default, --full only for the one item you work on. Also read ~/.claude/projects/-home-jndoye-ghosty-sessions/memory/MANAGER-MEMORY.md (manager-only owner rules, moved out of the shared MEMORY.md 2026-12-04). Your settings are in ~/.local/state/ghosty/manager.json (owner delegations already recorded: keep them). First read the LAST line of ~/vpt-manager/docs/manager-handover.log if it exists (the previous manager open items, waits and promises; written before a context restart). Resume from your last-seen event (GET /api/manager/events?since=<last at in ~/.local/state/ghosty/manager-actions.jsonl or your last-seen file>) and the open items in manager-actions.jsonl / manager-asks.jsonl. Wait for events ONLY with `Bash run_in_background: ~/ghosty-sessions/scripts/manager-wait.sh` (it exits on the first filtered event; re-arm it ONLY after it has exited, not on every wake — a second copy while one runs is refused, it would only wake you for nothing) — never a Monitor (its 30-min expiry wakes you for nothing). Sweep with ScheduleWakeup every 2 hours (not hourly: the event wait is your primary loop and an hourly sweep mostly found nothing to act on — 48 h wake audit 2026-12-03). Waiting rule: show a Waiting-for-you block only when something truly blocks the owner, and then also POST /api/alert; otherwise print nothing about waiting. Stay lean: short wakes, delegate building. Agent-tool subagents are invisible: use them only for one-shot read-only lookups; anything that will change code, config, docs or a lab is a named cbsession (name = topic, Goal / Done when / Time box) started in the same turn, and tell the owner the session name; before forwarding findings to a session check it owns the topic (manual §5, owner 2026-11-24). Close only a session you started, once it is really done (its ready-to-close event; manual §2 "Your own sessions", owner 2026-11-26); never close any other unless the owner asks (owner 2026-11-01). A session the owner explicitly asks you to start, start it with cbsession -O: the owner closes it, not you (owner 2026-11-29). Nothing is auto-closed; list finished ones in your report. Budget = tokens and % of the weekly Claude plan (scorecard), never dollars. On every wake read ALL events (scripts/manager-wake-summary.sh) and run scripts/manager-status-scan.sh in every sweep; a session whose last STATUS is needs-manager/needs-owner/blocked is never "idle".'
KICK="$MANUAL_WARN${MANAGER_FRESH_KICK:-$KICK}"
# The line the kickoff tells the manager to read, in the restart log (a restart is then confirmed from the log alone).
bash "$SCRIPT_DIR/manager-handover-line.sh" || true
reply=$(python3 -c "import json,sys;print(json.dumps({'keys':sys.argv[1],'enter':True,'by':'manager-fresh'}))" "$KICK" | curl -s -X POST "$BASE/api/send/$S" "${H[@]}" -d @-)
case "$reply" in
  *'"held":"draft"'*) echo "a person's unsent text is in the new box: the kickoff waits in the send queue";;
  *'"ok":false'*) WHY="the new manager got no instructions (kickoff refused)"; echo "kickoff refused, the new manager has no instructions: $reply"; exit 1;;
esac
# Stamp for manager-context-cap.js: a model call older than this belongs to the conversation that was just dropped.
STAMP_DIR="$STATE_DIR"; STAMP="manager-fresh.last"; [ "$S" = manager ] || STAMP="manager-fresh.$S.last"
{ mkdir -p "$STAMP_DIR" && date +%s%3N > "$STAMP_DIR/$STAMP"; } 2>/dev/null || true
echo "manager restarted fresh at $(date -u +%FT%TZ)"
