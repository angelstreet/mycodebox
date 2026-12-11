// Advice the Bash hook adds to a call it lets run (owner 2026-12-11, stb-settings-duplicate-menu audit: 117 model calls, 12.7M
// tokens, 98% of them the conversation read again). A rule in AGENTS.md did not change the habit, so the hook says it at the
// moment it happens. Advice never blocks and never changes the command: it is one line the model reads with the tool result.
//   (1) batch        the fourth small read in a row (one or two grep / sed -n / cat / ls / git log ... per call, each within
//                    RUN_GAP_MS of the one before): every call re-reads the whole conversation, so the next reads go in one call.
//                    Then nothing for QUIET_CALLS calls: a session that keeps the habit is told again, not at every call.
//   (2) lane-state   a read of the lane's own state files to learn where a request is: `integrate status <id>` answers in one call
//                    (seven calls on 2026-12-11 went through requests.jsonl and the deploy ledger for one answer).
// State: one small JSON file per Claude session id under the temp dir; a missing or broken file is an empty state.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const RUN = 4, QUIET_CALLS = 12, RUN_GAP_MS = 45_000;
const READ_VERB = /^(?:grep|rg|sed\s+-n|cat|head|tail|ls|wc|find|file|stat|jq|cut|sort|uniq|awk|git\s+(?:log|show|diff|status|grep|blame|branch|ls-files|rev-parse))\b/;
const heredoc = /<<-?\s*['"]?\w/;

// Pure. A small read: no heredoc, at most two steps once a leading `cd <dir>` is set aside, and every step (and every stage of its pipes) a read verb.
export function isSmallRead(cmd) {
  const c = String(cmd || '').trim();
  if (!c || heredoc.test(c)) return false;
  const steps = c.split(/\n|;|&&|\|\|/).map((s) => s.trim()).filter(Boolean).filter((s) => !/^cd\s+\S+$/.test(s));
  if (!steps.length || steps.length > 2) return false;
  return steps.every((s) => s.split(/\|(?!\|)/).every((p) => READ_VERB.test(p.trim().replace(/^(?:timeout\s+\d+\s+)?/, ''))));
}

export const BATCH_NOTE = `session-guard (batch): ${RUN} small reads in a row, one per call. Every call re-reads the whole conversation, so put the next related reads in ONE call (several grep / sed -n joined with \`;\`, output capped with head or cut).`;
export const LANE_STATE_NOTE = 'session-guard (lane-state): to learn where a request or its deploy stands, run `integrate status <id>` (one call, it names the step and the deploy), or one `integrate wait <id>` in the background. The lane\'s state files are its own bookkeeping, not an interface.';
const LANE_STATE = /state\/ghosty\/(?:integration\/(?:requests\.jsonl|runs\b|after-run\b)|deploy[\w.-]*\.jsonl)/;

// Pure. state: { n (small reads in a row), quiet (calls left without advice), at (ms of the last call) } -> { state, note }
export function advise(cmd, state = {}, now = Date.now()) {
  const s = { n: Number(state.n) || 0, quiet: Number(state.quiet) || 0, at: Number(state.at) || 0 };
  const small = isSmallRead(cmd);
  const n = small ? (now - s.at <= RUN_GAP_MS ? s.n + 1 : 1) : 0;
  const quiet = Math.max(0, s.quiet - 1);
  const notes = [];
  let next = { n, quiet, at: now };
  if (n >= RUN && !s.quiet) { notes.push(BATCH_NOTE); next = { n: 0, quiet: QUIET_CALLS, at: now }; }
  if (LANE_STATE.test(String(cmd || '')) && !/test-logs\//.test(String(cmd))) notes.push(LANE_STATE_NOTE);
  return { state: next, note: notes.join('\n') || null };
}

// The hook's side: read the session's state, advise, write it back. Any error is no advice.
export function adviceFor(cmd, sessionId, { dir = join(tmpdir(), 'ghosty-session-advice'), now = Date.now() } = {}) {
  try {
    const file = join(dir, `${String(sessionId || 'unknown').replace(/[^\w.-]/g, '_').slice(0, 80)}.json`);
    let state = {};
    try { state = JSON.parse(readFileSync(file, 'utf8')); } catch { /* first call */ }
    const r = advise(cmd, state, now);
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, JSON.stringify(r.state));
    return r.note;
  } catch { return null; }
}
