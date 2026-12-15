#!/usr/bin/env node
// PreToolUse(Bash) guard for codebox sessions (owner 2026-11-11, harness pass 2 item 3). Refuses, with the fix printed:
//   (a) sql       a raw SQL WRITE (UPDATE/INSERT/DELETE/DROP/TRUNCATE/ALTER) through psql / pgcli: platform data is written through the
//                 platform PUT routes (kpi-web wrote navigation_edges.kpi_references by psql over the jump host, 2026-11-11 13:34 UTC)
//   (b) restart   `systemctl restart|stop` of a vpt-* unit on a lab host when a `vpt-lease claim` in the same command line is not checked
//                 (`;`, `||`, newline or a pipe between them) or when this session holds no lease on that host (fp194-opus-status restarted
//                 vpt-host after a BUSY claim, 2026-11-11 ~11:00 UTC); also another session's lease on it (restartBlocker, bug-486f0188)
//   (c) host-config  POST /host/system/config or /server/settings/host-config with no `devices` object or an empty one (web-kpi-unblock's
//                 `devices:{}` deleted every DEVICE key of a host .env, 2026-11-11 14:27 UTC, bug-591e8166)
//   (d) manager-bg  the MANAGER session starting a background command that is not its event wait: every background command wakes the manager
//                 again when it ends (61 such wakes on 2026-11-11, 53 did nothing; TASK-239 G6). Only manager-wait.sh, `integrate wait`,
//                 a `vpt-lease ... --wait` / `vpt-lease run` and cbsession may run in the background there. A second event wait while one
//                 already holds manager-wait.lock is refused too: it exits 3 and its completion notice is a full-context wake for nothing
//                 (141 in the log, all no-ops; 2026-12-03 wake audit).
//   (e) live-checkout  a branch switch in the live dashboard checkout, also through a failed `cd` (2026-11-28); override name live-checkout
//   (e2) live-checkout-write  a WRITE into the live dashboard checkout: the file tools by their target path, a shell command by the
//                 writes it names (2026-12-03: a session edited the live checkout and lost the afternoon untangling it from another
//                 session's change); override name live-checkout-write
//   (f) send-keys raw `tmux send-keys` / `paste-buffer` into another agent session (2026-11-30: such notes read as the owner's own typing);
//                 override name send-keys (scripts/send-keys-guard.js)
//   (g) kill-search `killall`, an unscoped `pkill`, and a kill of pids found by a host-wide search (`for p in $(pgrep ..); do kill $p`,
//                 `pgrep .. | xargs kill`); checked first; override name kill-search (scripts/kill-search-guard.js)
//   (h) integrate-pipe  `integrate request ... | grep|head|tail|...` or `> file`: the filter hides what the call printed after the id: a
//                 docs-only branch is merged in that same call ("end STATUS: done") and a refusal says why. gro-bot-review piped it
//                 through `grep -o "int-..." | head -1`, saw only the id, ended `STATUS: waiting` on a docs merge that had landed 22 s
//                 earlier and paid a second woken turn for it (2026-12-06). Override name integrate-pipe
//                 A plain filter is cut off and the call runs (updatedInput, 2026-12-11); a file redirect is still refused.
// A call that passes may get one line of advice (scripts/session-advice.js): unbatched small reads, a read of the lane's state files.
// Owner override:GHOSTY_GUARD_OVERRIDE=sql|restart|host-config|live-checkout|live-checkout-write|send-keys|kill-search|ledger-write|integrate-pipe|all in the SESSION's environment (the owner starts it so). An override typed
// into the command itself is refused: the agent cannot grant it to itself. Fails open when the lease registry cannot be read.
// Installed by scripts/install-guard-hooks.js into ~/.claude/settings.json (next to kill-guard.py, the backup). Pure logic in guardCommand().
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { restartBlocker } from '../routine-restart.js';
import { liveCheckoutSwitch, liveCheckoutPath, liveCheckoutWrite as writeInLive } from './live-checkout-guard.js';
import { agentPaneTyping } from './send-keys-guard.js';
import { killFromSearch } from './kill-search-guard.js';
import { isEntry } from './is-entry.js';
import { adviceFor } from './session-advice.js';

const deny = (rule, why) => ({ rule, why: `session-guard (${rule}): ${why}` });
// 2026-12-09 (vpt-player4-1080p30): a README edit, a commit and a piped `integrate request` sent as one call were refused together. The agent
// read only the integrate advice, requested again, and got a "nothing new" because the edit had never been written. That cost a second
// request and two extra woken turns. A refusal of a call with several steps now says plainly that none of them ran.
export function wholeCallNote(cmd) {
  const c = withoutHeredocs(String(cmd || '')).trim();
  return /\n|;|&&|\|\|/.test(c) ? ' This whole call was refused: NONE of its commands ran (file edits, commits and pushes included). Run the other steps again, then the corrected command.' : '';
}

// What the hook prints for a guard result. A result with `rewrite` lets the call run with the corrected command (`updatedInput`
// replaces the whole tool input, so every other field is passed back) and tells the model what was changed; anything else is a refusal.
export function hookAnswer(r, input, cmd) {
  if (r.rewrite && input && typeof input === 'object') return { hookSpecificOutput: { hookEventName: 'PreToolUse', updatedInput: { ...input, command: r.rewrite }, additionalContext: r.note } };
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: r.why + wholeCallNote(cmd) } };
}

// ---- (a) raw SQL writes ----
const SQL_CLIENT = /(?:^|[\s;&|('"`])(?:\S*\/)?(?:psql|pgcli)(?=\s|$)/;
const SQL_WRITE = /\b(?:UPDATE\s+[\w."]+\s+SET|INSERT\s+INTO|DELETE\s+FROM|DROP\s+(?:TABLE|SCHEMA|DATABASE|INDEX|VIEW|COLUMN|FUNCTION|TRIGGER)|TRUNCATE(?:\s+TABLE)?\s+[\w."]+|ALTER\s+TABLE)\b/i;
const LOCAL_TEST_DB = /(?:-h\s*|host=|@)(?:localhost|127\.0\.0\.1)\b[^;&|]*\b\w*test\w*\b|\bpostgres(?:ql)?:\/\/[^\s/]*@(?:localhost|127\.0\.0\.1)(?::\d+)?\/\w*test\w*/i;
// heredoc bodies: a file being written (a test, a .sql to review) is not a client call; the client must appear outside them
export const withoutHeredocs = (cmd) => String(cmd).replace(/<<-?\s*(['"]?)(\w+)\1[^\n]*\n[\s\S]*?\n[ \t]*\2[ \t]*(?=\n|$)/g, '<<heredoc');
export function sqlWrite(cmd, { readFile = (p) => readFileSync(p, 'utf8') } = {}) {
  if (!SQL_CLIENT.test(withoutHeredocs(cmd))) return null;
  let text = cmd;
  for (const m of cmd.matchAll(/(?:^|\s)(?:-f|--file(?:=|\s))\s*['"]?([^\s'"]+)/g)) { try { text += '\n' + readFile(m[1]); } catch { /* unreadable: the inline text decides */ } }
  const w = SQL_WRITE.exec(text);
  if (!w || LOCAL_TEST_DB.test(cmd)) return null;
  return deny('sql', `\`${w[0]}\` through psql writes the platform database behind the platform's back (no version history, no cache invalidation, no tree lock). `
    + 'Write through the platform routes instead: a tree node / edge with its PUT route (the save the editor uses), host settings with the settings routes, '
    + 'a KPI reference with the edge PUT. Reads (SELECT) are fine. If no route exists, say so in a STATUS: blocked line with the exact statement and its rollback; '
    + 'the owner can allow it with GHOSTY_GUARD_OVERRIDE=sql in the session environment.');
}

// ---- (h) a filtered `integrate request` ----
// a pipe out of `integrate request` (not `||`, not into `tee`), or its stdout sent to a file
const INTEGRATE_REQ = /(?:^|[\s;&|('"`])(?:\S*\/)?integrate\s+request\b((?:>&|&>|\|&|[^;&\n])*)/;
// A quoted string is words, not a command: a commit message or a grep pattern that mentions `integrate request ... | x` was refused
// as if it were the call (2026-12-11). Same length, so a position in the masked text is a position in the command.
const maskQuoted = (cmd) => String(cmd).replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, (q) => 'Q'.repeat(q.length));
const INTEGRATE_NOTE = 'A docs-only branch is merged in this same call and the output says so (end STATUS: done, never waiting); a refusal or an approval hold says what to do.';
export function integratePipe(cmd) {
  const plain = withoutHeredocs(cmd), masked = maskQuoted(plain);
  const m = INTEGRATE_REQ.exec(masked);
  if (!m) return null;
  const rest = m[1].replace(/\|\|.*$/, '');
  const pipe = /\|&?\s*(\S+)/.exec(rest);
  const piped = pipe && pipe[1] !== 'tee';
  const redirect = /(?<![0-9&])>{1,2}\s*(?!&)(?!\/dev\/(?:stdout|stderr)\b)\S/.test(rest);
  if (!piped && !redirect) return null;
  const r = deny('integrate-pipe', `\`integrate request\` ${piped ? `piped into \`${pipe[1]}\`` : 'sent to a file'} hides the lines after the id. ${INTEGRATE_NOTE} `
    + 'Its output is a few lines: run it without a filter (`2>&1` is fine) and read all of it.');
  // A plain filter is cut off and the call runs (2026-12-09 and 2026-12-11: refusing a call of several steps dropped a file edit
  // that the session then believed it had committed, and the missing release note cost a second merge request). Only the simple
  // case is rewritten: no heredoc (positions would not match), no `||`, no file redirect anywhere in the filtered part.
  if (piped && !redirect && plain === String(cmd) && rest === m[1]) {
    const start = m.index + m[0].length - m[1].length, cut = start + pipe.index;
    const filter = String(cmd).slice(cut, start + m[1].length).trim();
    r.rewrite = `${String(cmd).slice(0, cut).trimEnd()}${/^\|&/.test(filter) ? ' 2>&1' : ''}${String(cmd).slice(start + m[1].length)}`;
    r.note = `session-guard (integrate-pipe): the filter \`${filter}\` after \`integrate request\` was removed and the call ran, every other step unchanged, so all of its output is above. ${INTEGRATE_NOTE} Next time run it without a filter.`;
  }
  return r;
}

// ---- (g) kill of searched pids ----
export function killOfSearchedPids(cmd, opts = {}) {
  const k = killFromSearch(cmd, opts);
  if (!k) return null;
  const broad = k.killall || k.pkill;
  const what = broad ? `\`${broad.slice(0, 120)}\` matches processes of every session` : `\`${k.kill}\` kills pids found by a host-wide search (\`${k.search}\`)`;
  return deny('kill-search', `${what}: on this shared host that ends other sessions' processes (it did on 2026-10-20, and on 2026-11-30 past a folder check inside the loop). `
    + 'Kill what you started: `cmd & pid=$!; ... kill $pid`, `pkill -P <your pid>`, or a pattern with your own worktree path. For anything else: list it '
    + '(`pgrep -af <pattern>`), check each pid is yours (parent, command line, folder), then in a SEPARATE command `kill <pid> <pid>` by number. '
    + 'A folder in a variable counts only written `${W:?}` and set by a plain statement in the same command: `W=/home/<user>/<worktree>; pkill -f "${W:?}/server.js"` '
    + '(not plain `$W`; nothing may unset or change it, or set a variable by a computed name). `$PWD` counts while the command does not change it or `cd` outside your folders. '
    + 'After a `cd`, set the variable only where a failed `cd` cannot leave it empty: `cd <folder> || exit 1; W=$PWD; pkill -f "${W:?}/server.js"`.');
}

// ---- (b) restart / stop of a vpt-* unit ----
const RESTART = /\bsystemctl\s+(?:-{1,2}[\w=-]+\s+)*(restart|stop)\s+(?:-{1,2}[\w=-]+\s+)*([^;&|\n'"]*?\bvpt-[\w@.*-]+)/i;
const UNIT_NAME = /^vpt-(?:host|monitor[\w-]*|stream[\w@-]*|grabber[\w@-]*|kpi|avq|archiver|timeline|audio[\w-]*|mediamtx|ble-remote@.*|server|vnc|websockify)(?:\.service)?$/;
const mineLease = (l, session) => !!session && [l.session, l.agent].some((x) => { const v = String(x || '').toLowerCase(); return v === session || v.endsWith(`:${session}`); });
const resOf = (l) => [...(l.resources || []), l.resource, ...(l.legacy || [])].filter(Boolean).map((x) => String(x).toLowerCase());
const SSH_HOST = /\bssh\s+(?:-[bcDEeFIiJLlmOoPpQRSWw]\s*\S+\s+|-\S+\s+)*(?:[\w.-]+@)?([\w.-]+)/g;
const TEXT_ARG = /\bfound-bug\b|--(?:title|reason|repro|error|workaround)\b|\/api\/send\b|"keys"/;
export function restartWithoutLease(raw, { leases, session = '' } = {}) {
  const cmd = withoutHeredocs(raw);   // a script or doc being written that mentions a restart is not a restart
  const m = RESTART.exec(cmd);
  if (!m) return null;
  const at = m.index, verb = m[1].toLowerCase(), unit = m[2].trim().split(/\s+/).pop();
  const before = cmd.slice(0, at);
  // `vpt-lease run <claim args> -- ... systemctl restart ...`: the run holds the lease for the command, nothing else to check
  if (/\bvpt-lease\s+run\b[^;\n]*\s--\s/.test(before)) return null;
  const claimAt = before.lastIndexOf('vpt-lease claim');
  if (claimAt >= 0) {
    const between = before.slice(claimAt);
    if (/;|\n|\|\||(?<!\|)\|(?!\|)/.test(between)) return deny('restart', `the \`vpt-lease claim\` before \`systemctl ${verb} ${unit}\` is not checked (\`;\`, \`||\` or a pipe between them): a BUSY claim still runs the ${verb}. `
      + `Chain it with \`&&\` (\`vpt-lease claim <env>/<host> --kind host --wait && ssh <host> sudo systemctl ${verb} ${unit}\`) or use \`vpt-lease run <env>/<host> --kind host -- ssh <host> sudo systemctl ${verb} ${unit}\`.`);
    return null;   // `claim ... && systemctl ...`: the restart runs only on a granted claim
  }
  // lab hosts are named vpt-* too (vpt-mf1, vpt-pi1): drop only unit names (2026-11-12: every real host was dropped, the rule never fired)
  // the host is the nearest `ssh <host>` before the systemctl, with no bug report / message text in between (2026-11-12 replay: found-bug
  // reasons and manager messages that mention a restart). Lab hosts are named vpt-* too: only unit names are dropped (every real host was).
  const ssh = [...before.matchAll(SSH_HOST)].pop();
  if (!ssh || TEXT_ARG.test(before.slice(ssh.index)) || TEXT_ARG.test(before.slice(0, ssh.index))) return null;
  const hosts = [ssh[1].toLowerCase()].filter((h) => !UNIT_NAME.test(h) && !/^(?:sudo|systemctl)$/.test(h));
  if (!hosts.length || !Array.isArray(leases)) return null;   // a local unit, or the registry is unreadable: not decidable here
  const s = String(session || '').toLowerCase();
  const own = leases.filter((l) => (l.mode || 'exclusive') === 'exclusive' && mineLease(l, s));
  const missing = hosts.filter((h) => !own.some((l) => resOf(l).some((x) => x === '*' || x === h || x.startsWith(`${h}/`) || x.endsWith(`:${h}`) || x.includes(`/${h}/`) || x.endsWith(`/${h}`))));
  if (!missing.length) return null;
  return deny('restart', `this session holds no lease on ${missing.join(', ')}, so \`systemctl ${verb} ${unit}\` there may break someone's run. `
    + `Claim it first and chain the result: \`vpt-lease claim <env>/${missing[0]} --kind host --wait && ssh ${missing[0]} sudo systemctl ${verb} ${unit}\`, or \`vpt-lease run <env>/${missing[0]} --kind host -- ssh ${missing[0]} sudo systemctl ${verb} ${unit}\`. `
    + 'A per-device unit needs that device\'s lease (or the host lease). Never ask the owner about a lease.');
}

// ---- (c) host config saves without devices ----
// the curl TARGET is the route (a URL or a $VAR-prefixed path), not a message that mentions it (the manager's /api/send text did)
const HOST_CONFIG = /(?:https?:\/\/|\$\{?\w+\}?)[^\s'"]*\/(?:host\/system\/config|server\/settings\/host-config)(?![\w/-])/;
export function hostConfigWithoutDevices(cmd, { readFile = (p) => readFileSync(p, 'utf8') } = {}) {
  const outer = withoutHeredocs(cmd);   // a script being written that mentions the route is not a call
  if (!HOST_CONFIG.test(outer) || !/\bcurl\b/.test(outer)) return null;
  const posts = /-X\s*['"]?(?:POST|PUT|PATCH)\b|--request\s+['"]?(?:POST|PUT|PATCH)\b|\s(?:-d|--data(?:-raw|-binary|-urlencode)?|--json|-F|--form)(?=[\s=]|['"@{])/i.test(cmd);
  if (!posts) return null;
  const bodies = [];
  for (const m of cmd.matchAll(/(?:\s-d|--data(?:-raw|-binary)?|--json)(?:\s+|=)?\s*(?:'([^']*)'|"((?:[^"\\]|\\.)*)"|(@\S+)|(\{\S*))/g)) {
    const b = m[1] ?? m[2] ?? m[4] ?? '';
    if (m[3]) { const p = m[3].slice(1).replace(/^['"]|['"]$/g, ''); if (p === '-') { bodies.push(null); continue; } try { bodies.push(readFile(p)); } catch { bodies.push(null); } }
    else bodies.push(m[2] !== undefined ? b.replace(/\\"/g, '"') : b);
  }
  const fix = 'Read the current config first (GET the same route), change only your key, and send the whole object back with its `devices` filled in; an empty or missing `devices` deletes every DEVICE key of that host (bug-591e8166).';
  if (!bodies.length) return deny('host-config', `a save to the host config with no body I can read. ${fix}`);
  for (const b of bodies) {
    if (b === null) return deny('host-config', `the body comes from stdin or an unreadable file, so its \`devices\` cannot be checked. Pass it inline or as a readable @file. ${fix}`);
    if (!/"devices"\s*:/.test(b)) return deny('host-config', `the body has no \`devices\` object. ${fix}`);
    if (/"devices"\s*:\s*(?:\{\s*\}|\[\s*\]|null)/.test(b)) return deny('host-config', `the body sends \`devices\` empty. ${fix}`);
  }
  return null;
}

// ---- (d) the manager's own background commands ----
const MANAGER_BG_OK = /manager-wait\.sh|\bintegrate\s+wait\b|\bvpt-lease\b[^;&|\n]*(?:--wait|\brun\b)|\bcbsession\b/;
const EVENT_WAIT = /\bmanager-wait\.sh\b/;
// The event wait is a singleton (scripts/manager-wait.sh holds manager-wait.lock for its whole life). A second copy loses the lock,
// exits 3, and its "failed with exit code 3" completion notice wakes the manager with the whole context for nothing: 141 such wakes
// in the log, every one a no-op, and the 2026-12-03 wake audit names the racing waiters. So a background event wait is refused while
// one already holds the lock; the running one wakes the manager on the next event. `waitBusy` is injectable for tests.
export function eventWaitBusy(stateDir = process.env.GHOSTY_STATE_DIR || join(homedir(), '.local', 'state', 'ghosty')) {
  const lock = join(stateDir, 'manager-wait.lock');
  try {
    execFileSync('flock', ['-n', lock, '-c', 'true'], { stdio: 'ignore', timeout: 2000 });   // exit 0 = free (flock also creates the lock file)
    return null;
  } catch (e) {
    if (e && e.code === 'ENOENT') return null;                            // no flock on this host: cannot tell, do not block the manager
    try { return readFileSync(lock, 'utf8').trim() || 'another'; } catch { return 'another'; }   // held: name the holder pid when it is readable
  }
}
export function managerBackground(cmd, { background = false, session = '', managers = [], waitBusy = undefined } = {}) {
  if (!background || !session || !managers.map((m) => String(m).toLowerCase()).includes(String(session).toLowerCase())) return null;
  const c = String(cmd);
  if (EVENT_WAIT.test(c)) {
    const busy = waitBusy === undefined ? eventWaitBusy() : waitBusy;
    if (busy) return deny('manager-bg', `the event wait is already running (pid ${busy}); a second copy exits 3 and its "failed" notice wakes you with the whole context for nothing. `
      + 'Do not re-arm while one is running: it wakes you on the next event. Re-arm only once it has exited.');
    return null;
  }
  if (MANAGER_BG_OK.test(c)) return null;
  return deny('manager-bg', 'a background command wakes you again when it ends, for nothing (61 such wakes on 2026-11-11, 53 did nothing). Run this command in the '
    + 'foreground (Bash timeout up to 600000 ms). Only the event wait (scripts/manager-wait.sh), `integrate wait`, a `vpt-lease ... --wait` / `vpt-lease run` and '
    + 'cbsession run in the background.');
}

// ---- (e) a branch switch in the live dashboard checkout (scripts/live-checkout-guard.js) ----
export function liveCheckout(cmd, opts) {
  const hit = liveCheckoutSwitch(withoutHeredocs(cmd), opts);
  return hit && deny('live-checkout', `\`${hit.slice(0, 120)}\` would switch the branch of the LIVE dashboard checkout, which serves the running dashboard (a failed \`cd\` did this on 2026-11-28). `
    + 'Work in your own worktree and write `cd <worktree> || exit 1` before git commands (`git worktree add -b <branch> <dir> origin/main` makes one). `git switch main` is allowed. '
    + 'A rollback the integration lane printed runs as `git -C <live checkout> checkout --detach <sha>`.');
}

// ---- (e2) a write into the live dashboard checkout (scripts/live-checkout-guard.js) ----
// 2026-12-03: a session edited the live checkout by mistake and lost the afternoon untangling it from another session's change.
export function liveCheckoutWrite(paths, opts) {
  const hit = liveCheckoutPath(paths, opts);
  return hit && deny('live-checkout-write', `\`${String(hit).slice(0, 120)}\` is inside the LIVE dashboard checkout, which serves the running dashboard. `
    + 'Work in your own worktree: `git worktree add -b <branch> ~/wt/<name> origin/main` makes one, then write `cd ~/wt/<name> || exit 1` first. '
    + 'The live checkout is the lane\'s: a change there blocks the deploys and risks committing what is in it.');
}

// The file tools that write (Edit, Write, MultiEdit, NotebookEdit): their target is a path, not a command. A read is not a write.
export const WRITE_TOOLS = ['edit', 'write', 'multiedit', 'notebookedit', 'apply_patch', 'str_replace_editor', 'update'];
export function guardToolPath(paths, { cwd = '', live = '', tool = '', override = '' } = {}) {
  if (tool && !WRITE_TOOLS.includes(String(tool).toLowerCase())) return null;
  const off = new Set(String(override || '').toLowerCase().split(/[\s,]+/).filter(Boolean));
  if (off.has('live-checkout-write') || off.has('all')) return null;
  return liveCheckoutWrite(paths, { cwd, live });
}

export function liveCheckoutWriteCmd(cmd, opts) {
  const hit = writeInLive(withoutHeredocs(cmd), opts);
  return hit && deny('live-checkout-write', `\`${String(hit).slice(0, 120)}\` writes inside the LIVE dashboard checkout, which serves the running dashboard. `
    + 'Work in your own worktree: `git worktree add -b <branch> ~/wt/<name> origin/main` makes one, then write `cd ~/wt/<name> || exit 1` first. '
    + 'The live checkout is the lane\'s: a change there blocks the deploys and risks committing what is in it.');
}

// ---- (f) raw typing into another agent session (scripts/send-keys-guard.js) ----
export function sendKeysToAgent(cmd, { session = '', env = {}, panesOf } = {}) {
  let hit = null;
  // a failure here (`ps` timing out on a loaded box) must skip only this rule: thrown, it would reach the hook's catch and drop every rule
  try { hit = agentPaneTyping(cmd, { self: session, env, ...(panesOf ? { panesOf } : {}) }); } catch { return null; }
  if (!hit) return null;
  const me = session || '<your session name>', to = hit.target || '<session>';
  const what = hit.why === 'unreadable'
    ? `\`${hit.text.slice(0, 120)}\` has a target that cannot be read before the command runs, so it may be another agent session. For a pane of your own, write its name out, use a private tmux server (\`tmux -L <name>\`) or name it \`zz-...\`. To reach another session,`
    : `\`${hit.text.slice(0, 120)}\` types into the agent session "${to}". Typed this way your note reads there as the OWNER's own typing and names no sender. Instead,`;
  return deny('send-keys', `${what} send it through the dashboard, which records who sent it: \`curl -sS -X POST http://127.0.0.1:7777/api/send/${to} -H 'Content-Type: application/json' -d '{"by":"${me}","keys":"[note from ${me}] <text>"}'\` `
    + `(a menu key: \`{"by":"${me}","key":"Escape"}\`; Enter, Up, Down, C-c, 1-9, y and n work the same), or use the SendMessage tool. Put your own name in \`by\`, never "owner".`);
}

// A raw shell write to a JSONL ledger (`>>` / `tee -a` into manager-actions.jsonl and its siblings) skips the JSON check: plain
// text and a bad `\$` escape got in on 2026-10-27 and 2026-11-26 and broke every `jq` read of the log (2026-12-04).
const LEDGERS = /(?:manager-actions|manager-asks|suggestions|accepted-final)\.jsonl\b/;
export function rawLedgerWrite(cmd) {
  const c = String(cmd || '');
  const m = c.match(/(?:>>?|\btee\b(?:\s+-\w+)*)\s*["']?([^\s"';|&]+\.jsonl)\b/g);
  const hit = m && m.find((x) => LEDGERS.test(x));
  if (!hit) return null;
  return deny('ledger-write', `\`${hit.slice(0, 100)}\` appends to a JSONL ledger with no JSON check (a plain-text line broke every jq read of it). `
    + 'Use `node ~/ghosty-sessions/scripts/manager-action-append.js \'{"decision":"..."}\'` for manager-actions.jsonl, or the dashboard API.');
}

// The session limits are the owner's (session-limits.js, 2026-12-15): a shell write to their files would be an agent approving itself.
export function limitsWrite(cmd) {
  const c = String(cmd || '');
  if (!/ghosty\/session-limits\b/.test(c) || !/>(?!\s*(?:&|\/dev\/null))|\b(?:rm|mv|cp|ln|dd|tee|touch|truncate|unlink|python3?|node|perl)\b|\bsed\s+(?:-\S+\s+)*-i/.test(c)) return null;
  return deny('session-limits', 'only the owner changes a session limit, from the dashboard. Reading these files is fine.');
}

// -> { rule, why } | null. override: the session environment's GHOSTY_GUARD_OVERRIDE (never the command's).
export function guardCommand(cmd, { leases = undefined, session = '', override = '', readFile, background = false, managers = [], cwd = '', live = '', env = {}, panesOf = undefined, waitBusy = undefined } = {}) {
  const c = String(cmd || '');
  if (!c.trim()) return null;
  if (/\bGHOSTY_GUARD_OVERRIDE\s*=/.test(c)) return deny('override', 'GHOSTY_GUARD_OVERRIDE is the owner\'s switch, read from the session environment; it cannot be set inside a command. Use the route / lease the refusal named, or end STATUS: blocked and say why.');
  const off = new Set(String(override || '').toLowerCase().split(/[\s,]+/).filter(Boolean));
  const on = (r) => !off.has(r) && !off.has('all');
  const opts = readFile ? { readFile } : {};
  if (on('kill-search')) { const r = killOfSearchedPids(c, { cwd }); if (r) return r; }   // first: a throw in a later rule cannot drop it
  if (on('manager-bg')) { const r = managerBackground(c, { background, session, managers, waitBusy }); if (r) return r; }
  if (on('live-checkout')) { const r = liveCheckout(c, { cwd, live }); if (r) return r; }
  if (on('live-checkout-write')) { const w = liveCheckoutWriteCmd(c, { cwd, live }); if (w) return w; }
  if (on('send-keys')) { const r = sendKeysToAgent(c, { session, env, panesOf }); if (r) return r; }
  if (on('ledger-write')) { const r = rawLedgerWrite(c); if (r) return r; }
  if (on('session-limits')) { const r = limitsWrite(c); if (r) return r; }
  if (on('integrate-pipe')) { const r = integratePipe(c); if (r) return r; }
  if (on('sql')) { const r = sqlWrite(c, opts); if (r) return r; }
  if (on('host-config')) { const r = hostConfigWithoutDevices(c, opts); if (r) return r; }
  if (on('restart') && RESTART.test(c)) {
    const ls = typeof leases === 'function' ? leases() : leases;
    const r = restartWithoutLease(c, { leases: ls, session });
    if (r) return r;
    if (/systemctl\s+restart/.test(c)) { const b = restartBlocker({ text: c, leases: ls, session }); if (b) return { rule: 'restart', why: b }; }   // another session's lease (bug-486f0188)
  }
  return null;
}

const sessionName = () => {
  const a = process.env.VPT_LEASE_AGENT;
  if (a) return a.replace(/^codebox:/, '').toLowerCase();
  try { return execFileSync('tmux', ['display-message', '-p', '#S'], { encoding: 'utf8', timeout: 2000 }).trim().toLowerCase(); } catch { return ''; }
};
const liveLeases = () => { try { return JSON.parse(execFileSync('vpt-lease', ['list', '--json'], { encoding: 'utf8', timeout: 10000 })).leases; } catch { return null; } };

if (isEntry(import.meta.url, process.argv[1])) {
  let raw = '';
  process.stdin.on('data', (d) => { raw += d; }).on('end', () => {
    let cmd = '', background = false, cwd = '', paths = [], tool = '', input = null, sessionId = '';
    try {
      const j = JSON.parse(raw), ti = j?.tool_input;
      input = ti;
      sessionId = j?.session_id || '';
      cwd = j?.cwd || ''; cmd = ti?.command || ''; background = ti?.run_in_background === true; tool = j?.tool_name || '';
      // the file tools (Edit, Write, NotebookEdit): their target is a path
      for (const k of ['file_path', 'path', 'notebook_path']) if (ti?.[k]) paths.push(ti[k]);
    } catch { /* not a hook call */ }
    let managers = ['manager'];
    try { const j = JSON.parse(readFileSync(`${process.env.GHOSTY_STATE_DIR || `${process.env.HOME}/.local/state/ghosty`}/manager.json`, 'utf8')); if (Array.isArray(j?.managerSessions) && j.managerSessions.length) managers = j.managerSessions; } catch { /* default */ }
    const live = process.env.GHOSTY_LIVE_CHECKOUT || join(homedir(), 'ghosty-sessions');
    let r = null;
    try { r = guardToolPath(paths, { cwd, live, tool, override: process.env.GHOSTY_GUARD_OVERRIDE || '' }); } catch { r = null; }   // a guard bug never blocks a session
    if (!r) { try { r = guardCommand(cmd, { leases: liveLeases, session: sessionName(), override: process.env.GHOSTY_GUARD_OVERRIDE || '', background, managers, cwd, live, env: process.env }); } catch { r = null; } }
    if (r) console.log(JSON.stringify(hookAnswer(r, input, cmd)));
    else if (tool === 'Bash' && cmd && !/^(?:off|0)$/.test(process.env.GHOSTY_SESSION_ADVICE || '')) { const note = adviceFor(cmd, sessionId); if (note) console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: note } })); }
  });
}
