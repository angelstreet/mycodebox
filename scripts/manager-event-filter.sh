#!/bin/bash
# manager event filter (owner-approved 2026-10-04), reads manager-events.jsonl lines on STDIN (manager-wait.sh feeds it from the cursor):
# drops routine deploy start/done, the deploy runner's own lease releases (manager:deploy), deploy events and lease releases Jev says "ignore" at >= 0.9 (the runner starts a waiting deploy on release itself)
# (never for asks/waiting/hold/quota/disk/credits or failed/orphan deploys), and repeats of the same stop (per run).
# Every routine lease released/expired event is dropped (bug-0809f1cc: CI sweep and dispatch leases woke the manager every 2-10 min);
# lease events that need a human (denied, stuck/overdue, narrowed by another agent, ...) still pass.
# The deploy runner's own per-host narrowing (agent manager:deploy, "deploy <id>: done on <host>") is dropped (one host deploy woke the manager ~20 times, 2026-11-03). A `system-wait` (a session waiting on a live ticket or
# a running deploy, owner 2026-10-31) is dropped too: the queue or the runner resolves it, the lease watchdog tells the session.
# Routine integration success (`int-<id>:merged` / `int-<id>:deployed`, default priority; owner 2026-11-02, wake noise): dropped here, still in
# manager-events.jsonl; manager-status-scan.sh prints the hourly count. returned / failed / blocked / cancelled / CI-red integrations pass.
# `external-result` (the result of an integration queued for a Mac/cloud session, external-result.js; owner/manager 2026-11-02): a failure (priority high) ALWAYS wakes; a routine one
# (default priority) is dropped since 2026-11-11 (TASK-239 wake economy: 66 of 80 wakes on it did nothing; the relay tells the session). test/manager-event-filter.test.js pins both.
# Also dropped at default priority (replay scripts/manager-wake-replay.js, 2026-11-11, zero lost actions): `share:*` notices, `bug found: idea:` low non-blocking bugs, session notices
# (kpi-*, pokestall-*, pokemon-daily-*, content-*, ...). They stay in manager-events.jsonl and the hourly sweep. `told` (rules-watch re-read notice) and `unseen:*` (a session's detached job) are dropped (they stay in manager-events.jsonl; the sessions are told
# directly); `orphaned-task` is deduped across runs for 6 h like asks (owner 2026-11-02, wake noise).
# Residual risk (Codex review 2026-10-22 s4, kept on purpose): the runner's own lease release is dropped even if the runner then crashes,
# so the release alone is not a wake-up. A safe "failed/blocked event of the same deploy in this batch" rule needs the whole batch
# (a streaming jq cannot see a later event), so it is not done here; the wake-up for a dead runner is the deploy's failed / orphan /
# blockedBy event (never dropped, tested) and the manager's hourly sweep.
# The key drops the STATUS meter ("· 1m 09s · 832k tok") so a re-fired stop (no meter) matches the original; first 80 chars.
# When the body has a "needs-owner:" STATUS, the key is that question only (up to its [options]): ghosty re-cuts the body differently on re-fire.
# Across runs (separate manager-wait invocations), asks / waiting / lease are also deduped for 6 h — a stop that ghosty re-emits
# for a no-new-turn ~10 min later must not wake the manager again. The seen-keys file lives at
# ${GHOSTY_STATE_DIR:-$HOME/.local/state/ghosty}/manager-reports/.seen-keys (one "<unix_seconds> <key>" per line);
# health events dedupe by their key (health:load, health:disk, ...) for 6 h too;
# deploy / hold / quota / disk / credits keep per-run dedupe only (the awk array, as before).
# Policy (owner, 2026-11-02; DeepSeek review P1): scripts/manager-event-policy.json (repo defaults) merged with
# $GHOSTY_STATE_DIR/manager-event-policy.json (the owner's copy wins per key): '<kind>' or '<kind>:<state>' -> pass | ignore | urgent.
# ignore drops the event before the built-in rules; pass keeps it even where a built-in rule would drop it; urgent marks the output line
# (`u: true`) so manager-wait.sh closes its batch window at once. An event the lane or a wake already delivered to its session
# (`handled: "session"`, integration-notify.js) is routine for the manager unless the policy says pass.
# Rules before the manager (owner 2026-11-12, TASK-239 G6; the STATUS table says nobody acts on `waiting` / `running`). Dropped at default priority:
# - a `*:manager-item` stop that is a wait ("<session> waits for a deploy: ...", case waiting_deploy): the parked wake re-checks it and the lease
#   nudge answers a free equivalent;
# - notices of a check the harness already answered itself: done-check ("said done, git disagrees"), goal-check ("done not accepted"),
#   session-closed:* (bug-unreported still passes: a test pins it);
# - disk / quota alerts under 95%: once per 5-point bucket per 6 h across runs (key `pctx|<key>|<bucket>`); 95% and over always passes.
# Deferred (`d: true`): a bug filing, blocking or not (a blocking one goes to the bug drain first and reaches the manager as `bug-drain-cannot` only when the drain cannot start it, bug-67c65223), is delivered with the next wake or after MANAGER_WAIT_DEFER (manager-wait.sh, 1 h), never a wake
# of its own. Replay: scripts/manager-wake-rules-replay.py <day>.
# 2026-11-12, second set: one stop = one event (key `stop|<session>|<text>`, deduped across runs like asks); deferred too: a stop that is a wait,
# and the notices bug-unreported / leftovers / bug-drain / orphaned-task / int-*:cancelled / lease nudge, unless the policy makes the kind urgent or pass.
# 2026-11-12, third set (the manager's field list of wakes it did nothing on): a `needs-manager` stop is keyed like an ask (`stop|<session>|nm|<first 40
# normalised chars>`, deduped across runs for 6 h: one Mac session re-sent the same unanswered question 3 times in 4 h); the low-priority notices
# (`bug drain dry: 0 started` is priority low) are deferred like the default-priority ones.
# 2026-11-29 (8 needs-manager stops of that day never woke the manager, all dropped by that key): the key also carries `stopTurn` (manager-events.js: the session's
# last finished turn, else the last send to it). Re-sends of one stop share it and stay one wake; a request made after an answer or after new work has a
# new one and wakes. Without it (Mac sessions) the 6 h rule above stands, and stop-answer.js is the 10-minute backstop. Quotes and backslashes are left
# out of stop keys: awk reads a key up to the first quote, so a quoted word near the start merged different requests into one.
# 2026-11-15 (bug-2279681a, the manager's list of wakes it did nothing on): time-box alerts (`time-box:*`) and a no-progress of a non-Claude session are deferred even though
# no-progress is urgent; a disk / quota alert under 95% never closes the batch window (policy urgent applies from 95%); the manager's own undelivered integration result
# (`int-*:*:manager:undelivered`) and the stops of the `cmtest-*` probe sessions are dropped. test/manager-event-filter.test.js pins each.
# 2026-11-26: the deploy runner's server-restart warning (`deploy` state=warning, priority high: "waiting up to 10 min", then "restarting now") is dropped: the runner
# waits and restarts by itself and there is nothing to do (3 wakes in 11 min). It stays in manager-events.jsonl and the owner views; a failed deploy still wakes urgently.
# 2026-11-28 (token audit point d): `<session>:minimax-poll` (minimax-meter.js, a MiniMax session whose calls are mostly polls) is advisory: deferred like the notices above.
# 2026-11-28 (token audit saving #2): `context-advisory` (a high-avg-context waste finding, context-advisory.js, priority low) passes and is deferred like the
# other notices: it rides with the next wake, never a wake of its own, never urgent. test/manager-event-filter.test.js pins it.
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
STATE_DIR="${GHOSTY_STATE_DIR:-$HOME/.local/state/ghosty}"
POLICY_DEFAULT="$HERE/manager-event-policy.json"
POLICY_OWNER="$STATE_DIR/manager-event-policy.json"
PD=$(jq -c . "$POLICY_DEFAULT" 2>/dev/null || echo '{}')
PO=$({ [ -f "$POLICY_OWNER" ] && jq -c . "$POLICY_OWNER" 2>/dev/null; } || echo '{}')
POLICY=$(jq -c -n --argjson d "$PD" --argjson o "$PO" '$d + $o' 2>/dev/null || echo '{}')
SEEN_FILE="$STATE_DIR/manager-reports/.seen-keys"
mkdir -p "$(dirname "$SEEN_FILE")"
NOW=$(date +%s)
THRESH=$(( NOW - 6*3600 ))
# prune entries older than 6 h on startup; if the prune fails (e.g. file vanished), leave the file alone
if [ -f "$SEEN_FILE" ]; then
  awk -v th="$THRESH" 'NF>=2 && ($1+0) >= th { print }' "$SEEN_FILE" > "$SEEN_FILE.tmp" 2>/dev/null && mv "$SEEN_FILE.tmp" "$SEEN_FILE" || rm -f "$SEEN_FILE.tmp"
fi

jq -c --unbuffered --argjson policy "$POLICY" '
  def pol: ($policy[((.kind//"")|tostring)+":"+((.state//"")|tostring)] // $policy[((.kind//"")|tostring)] // "default");
  def pct: ([(.title//"")|match("([0-9]+)%").captures[0].string|tonumber][0] // null);
  # One stop = one event (2026-11-12): a session stop reached the manager as `<s>:asks` AND `lease|deploy:...:manager-item` ("<s> asks: ..."), each again with / without
  # the "· 22s · 1.1M tok ·" segment or backticks: up to 4 wakes for one stop. The stop key is the session + the first 40 characters of the text without those.
  def stopish: (((.kind//"")|tostring|test("(^|:)asks$")) or ((((.key//"")|tostring)|test(":manager-item$")) and (((.body//"")|tostring)|test("^\\S+ asks:"))));
  def stopsess: (if (((.key//"")|tostring)|test(":asks$")) then (((.key//"")|tostring)|sub(":asks$";"")) else ((((.body//"")|tostring)|capture("^(?<s>\\S+) asks:").s) // ((.session//"")|tostring)) end);
  def stopnorm: (((.body//"")|tostring)
    | gsub("·\\s*[0-9][0-9hms ]*·\\s*[0-9.]+[kM]?\\s*tok\\s*";"")
    | sub("^\\S+ asks:\\s*";"") | sub("^STATUS:\\s*[a-z-]+\\s*[·:—-]?\\s*";"")
    | sub("^(decision for you|the topic is \"[^\"]*\")\\s*—\\s*needs you\\s*(\\[hard: [a-z ]+\\]\\s*)?";"") | sub("^lease reason:\\s*";"")
    | gsub("[`*\"\\\\]";"") | gsub("\\s";"") | ascii_downcase | .[0:40]);
  def nmish: ((.kind//"")|tostring|test("(^|:)needs-manager$"));
  def nmsess: (((.key//"")|tostring)|sub(":needs-manager$";""));
  def nmnorm: (((.body//"")|tostring)
    | gsub("·\\s*[0-9][0-9hms ]*·\\s*[0-9.]+[kM]?\\s*tok\\s*";"") | sub("^\\S+ needs the manager:\\s*";"")
    | gsub("[`*\"\\\\]";"") | gsub("\\s";"") | ascii_downcase | .[0:40]);
  # A stop that is a wait (a time, a lease held by someone, a queue, "waiting on"): the blocked check sends it back to the session; the manager reads it with its next wake.
  def waitish: (((.body//"")|tostring)|test("\\b(kept free|held|reserved|free)\\b[^.;]{0,40}\\buntil [0-9]{1,2}:[0-9]{2}|\\b(held|leased) by\\b|\\bis (held|leased)\\b|\\bwaiting on\\b|\\bwaits? (on|for)\\b|\\byielded\\b|\\bqueued (claims?|next|behind)";"i"));
  # Notices the manager left alone on 2026-11-11: they ride with the next wake, unless the policy file makes the kind urgent or pass (waiting, hold, no-progress, quota are urgent by default).
  def timebox: (((.key//"")|tostring)|test("^time-box:"));
  def noclaude: ((.kind=="no-progress") and (((.body//"")|tostring)|test("not a Claude session")));
  def notice: (timebox or noclaude or (((.kind//"")|tostring)|test("^(waiting|bug-unreported|leftovers|no-progress|hold|bug-drain|orphaned-task|minimax-poll|context-advisory|subagent-advisory|manager-restart-advisory|heavy-advisory)$|^int-[0-9a-f]+:cancelled$")) or ((.kind=="lease") and (.state=="nudge")));
  def lowdisk: (((.kind=="disk") or (.kind=="quota")) and (pct != null) and (pct < 95));
  # The lane refused a self-approval (the session asked for the merge floor to be skipped): the lane already answered the session, the manager read it and did nothing (2 of 2 wakes, replay 2026-11-11).
  def selfappr: (((.kind//"")|tostring)|test("^self-approval:"));
  def routine:
    ((.kind=="deploy") and (.state=="start" or .state=="done") and ((.blockedBy//[])|length)==0)
    or ((.kind=="deploy") and (.state=="warning"))
    or ((.jev.pick=="ignore") and ((.jev.confidence//0) >= 0.9) and (.kind=="deploy") and (.state!="failed") and (.state!="orphan"))
    or ((.jev.pick=="ignore") and ((.jev.confidence//0) >= 0.9) and (.kind=="lease") and (.state=="released"))
    or ((.kind=="lease") and (.state=="released") and (((.title//"")|test("\\((agent )?manager:deploy\\)")) or ((.body//"")|test("by manager:deploy \\(deploy-finished\\)"))))
    or ((.kind=="lease") and (.state=="narrowed") and ((.title//"")|test("\\(agent manager:deploy\\)$")) and ((.body//"")|test("by manager:deploy \\(deploy [0-9a-f]+: done on [^)]+\\)")))
    or (((.kind//"")|tostring|test("^int-[0-9a-f]+:(merged|deployed)$")) and ((.priority//"default")=="default"))
    or (((.kind//"")|tostring|test("^int-[0-9a-f]+:[a-z]+:manager:undelivered$")) and ((.priority//"default")=="default"))
    or ((((.session//"")|tostring)|test("^cmtest-")) and ((.priority//"default")=="default"))
    or ((.kind=="told") or ((.kind//"")|tostring|test("^unseen:")))
    or ((.kind=="lease") and (.state=="released" or .state=="expired" or .state=="system-wait"))
    or ((.handled//"")=="session")
    or ((.kind=="external-result") and ((.priority//"default")=="default"))
    or (((.kind//"")|tostring|test("^share:")) and ((.priority//"default")=="default"))
    or ((.kind=="bug") and ((.priority//"")=="low") and ((.bug.blocking//false)==false) and ((.title//"")|test("bug found: idea:")))
    or (((.key//"")|tostring|test(":manager-item$")) and ((.body//"")|test("^\\S+ waits for a deploy:")))
    or ((((.session//"")=="done-check") or ((.session//"")=="goal-check") or ((.kind//"")|tostring|test("^session-closed:"))) and ((.priority//"default")=="default"))
    or (((.kind//"")|tostring|test("^(kpi-|pokestall-|pokemon-daily-|mobile-orchtnet-owner$|opus-openexit$|content-|mi-bugs-|pi1-load-|task208-)")) and ((.priority//"default")=="default"));
  select(pol != "ignore") | select(pol == "pass" or (routine|not))
  | {k:(if stopish then ("stop|"+stopsess+"|"+stopnorm) elif nmish then ("stop|"+nmsess+"|nm|"+nmnorm+(if .stopTurn then "|t"+(.stopTurn|tostring) else "" end)) elif ((.kind=="disk" or .kind=="quota") and (pct != null) and (pct < 95)) then ("pctx|"+((.key//.kind)|tostring|gsub("\\s";""))+"|"+((pct/5|floor)|tostring)) else (.session//"")+"|"+.kind+"|"+(if .kind=="health" then (.key//"") else ((.body//"") as $b | (if ($b|test("needs-owner:")) then ($b|capture("needs-owner:(?<q>[^\\[]*)").q) else $b end) | gsub("·\\s*[0-9][0-9hms ]*·\\s*[0-9.]+[kM]?\\s*tok\\s*";"")|gsub("\\s";"")|.[0:80]) end) end),
     u:((.kind!="bug") and (lowdisk|not) and (selfappr|not) and (timebox|not) and (noclaude|not) and (pol=="urgent" or ((.priority//"")=="high") or ((.priority//"")=="urgent"))),
     d:(((.kind=="bug") and (pol!="urgent") and (pol!="pass"))
        or (stopish and waitish and ((((.body//"")|tostring)|test("needs-owner"))|not) and (pol!="pass"))
        or (notice and (((.priority//"default")=="default") or ((.priority//"")=="low")) and ((pol!="urgent") or timebox or noclaude) and (pol!="pass"))
        or ((lowdisk or selfappr) and (pol!="pass"))), l:.}' \
| awk -W interactive -v now="$NOW" -v seen="$SEEN_FILE" '
    function persist(k) { printf "%d %s\n", now, k >> seen; fflush(seen) }
    BEGIN {
      while ((getline line < seen) > 0) {
        nf = split(line, a, " ")
        if (nf >= 2) seenmap[a[2]] = 1
      }
      close(seen)
    }
    {
      match($0, /^\{"k":"[^"]*"/)
      k = substr($0, RSTART+6, RLENGTH-7)
      match($0, /"kind":"[^"]*"/)
      ks = substr($0, RSTART+8, RLENGTH-9)
      cross = (ks == "asks" || ks == "orphaned-task" || ks == "waiting" || ks == "lease" || ks == "health" || k ~ /^pctx\|/ || k ~ /^stop\|/)
      if (cross && (k in seenmap)) next
      if (!(k in runmap)) {
        runmap[k] = 1
        if (cross) persist(k)
        print $0
      }
    }'