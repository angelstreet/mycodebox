// Rotate a long session (owner 2026-12-05): its conversation has grown so every turn re-reads a large context, so the
// dashboard parks it and starts a fresh session in the same folder with a handover note. The new session continues the
// work and owns it; the parked conversation is only background (resumable by hand, not the live owner).
// Pure helpers: the successor's name, the handover prompt, and what a rotate must refuse. No I/O.
import { AGENT_SEATS } from './unified-seats.js';

export const NAME_MAX = 40;                 // the tmux / dashboard session name limit
const NAME_BODY = /^[A-Za-z0-9_-]+$/;       // tmux rewrites '.' and ':' to '_': a successor never carries them
const PROMPT_MAX = 6000;                    // the first message stays small: that is the point of a rotation
const CLOSING_MAX = 2500;

// The name of the fresh session: <base>-r2, then -r3 … when a rotated name is rotated again. `taken` holds the names
// already in use (live + parked), so a rotation never collides. The base is cut to fit the 40-char limit.
export function successorName(base, taken = []) {
  const used = taken instanceof Set ? taken : new Set(taken);
  const s = String(base || '');
  const m = /^(.*)-r(\d+)$/.exec(s);
  const stem = (m ? m[1] : s).replace(/[^A-Za-z0-9_-]/g, '-').replace(/^-+|-+$/g, '') || 'session';
  let n = m ? Number(m[2]) + 1 : 2;
  for (; n < 100; n++) {
    const suffix = `-r${n}`;
    const cand = `${stem.slice(0, NAME_MAX - suffix.length)}${suffix}`;
    if (NAME_BODY.test(cand) && !used.has(cand)) return cand;
  }
  return `${stem.slice(0, NAME_MAX - 3)}-r99`;
}

// Why this session cannot be rotated, or null. A cloud / Mac session has no pane here; the manager restarts itself.
export function rotateRefusal({ exists = true, remote = false, manager = false } = {}) {
  if (!exists) return 'no such session';
  if (remote) return 'a cloud or Mac session cannot be rotated here';
  if (manager) return 'the manager restarts itself (scripts/manager-fresh.sh); rotate a worker session';
  return null;
}

// The provider word a live seat belongs to ('minimax:main' -> 'minimax'), so a rotation starts the same kind of session.
// A Claude account seat (claude:seat-a) starts as plain Claude: null.
const AGENT_OF_SEAT = Object.fromEntries(Object.entries(AGENT_SEATS).map(([agent, seat]) => [seat, agent]));
export function seatAgentOf(seatId) {
  return AGENT_OF_SEAT[String(seatId || '')] || null;
}

// A host observation during resume can record the shell before the agent starts. A shell
// has no command to receive the handover. Prefer the live seat, then a known agent.
export function rotateProvider(seatAgent, recorded, live) {
  return seatAgent || [recorded, live].find((p) => p === 'claude' || Object.hasOwn(AGENT_SEATS, p)) || 'claude';
}

// The model a Claude session's footer names ("Opus 5.5") mapped to the CLI's own word; null when it names none.
export function modelFromLabel(text) {
  const m = /(fable|opus|sonnet|haiku)/i.exec(String(text || ''));
  return m ? m[1].toLowerCase() : null;
}

// The model the fresh session starts on: the old one's recorded model when it is safe for that provider. A Claude session
// never carries a seat's model (MiniMax-M3 met a seat start and is not a Claude --model), so its footer label decides.
const CLAUDE_MODEL_RE = /^(?:fable|opus|sonnet|haiku|claude-[\w.-]+)$/i;
export function rotateModel(provider, recorded, label = '') {
  const p = String(provider || 'claude').toLowerCase();
  if (recorded && (p !== 'claude' || CLAUDE_MODEL_RE.test(String(recorded)))) return recorded;
  return p === 'claude' ? modelFromLabel(label) : null;
}

const one = (s, max) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, max);
const lines = (list, max = 5) => (Array.isArray(list) ? list : []).map((l) => one(l, 300)).filter(Boolean).slice(0, max);
// The documented box as the harness reads it (status-honesty.js timeBoxOf): "90 min", "2 h", "1.5 h".
export function timeBoxText(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n < 60e3) return '';
  const min = Math.round(n / 60e3);
  return min % 60 === 0 ? `${min / 60} h` : `${min} min`;
}

// The first message of the fresh session: everything it needs to continue without the old conversation. Its goal line, Done-when
// block and Time box use the harness's own format (goal-check.js taskPartsOf, status-honesty.js goalOf) so the fresh session's
// goal is recorded from its first prompt, not guessed from the handover prose.
export function rotatePrompt({ from, goal = '', doneWhen = [], timeBoxMs = null, status = '', question = '', closing = '', cwd = '',
  branch = '', dirty = false, taskDocs = [], leases = [], sessionId = null }) {
  const out = [`Take over the work of the session \`${from}\`. It was rotated into this fresh session because its conversation had become long: every turn re-read its whole context and burned tokens. Its conversation is parked (background only, not the live owner); this work is yours now.`, ''];
  out.push(`Goal: ${goal ? one(goal, 500) : one(`continue the work ${from} left unfinished (its task doc and the git state say what is left)`, 500)}`);
  const dw = lines(doneWhen, 8);   // the harness records at most 8 parts of a goal
  if (dw.length) out.push('Done when:', ...dw.map((l, i) => `${i + 1}. ${l}`));
  const box = timeBoxText(timeBoxMs);
  if (box) out.push(`Time box: ${box}`);
  out.push('', `## Where \`${from}\` stopped`);
  if (status) out.push(`STATUS: ${one(status, 400)}`);
  if (question) out.push(`It was stopped on: ${one(question, 600)}`);
  if (closing) {
    const tail = String(closing).trim().slice(-CLOSING_MAX);
    out.push('', 'Its closing note:', '', tail);
  }
  if (!status && !question && !closing) out.push('(no closing line was recorded: read the task doc and the git state)');
  out.push('', '## What it left behind');
  if (cwd) out.push(`- Folder: \`${cwd}\`${branch ? ` on branch \`${branch}\`` : ''}${dirty ? ', with uncommitted changes (check `git status` before adding more)' : ''}`);
  for (const d of lines(taskDocs, 3)) out.push(`- Task doc: \`${d}\` — read it first and keep its State rows current.`);
  for (const l of lines(leases, 6)) out.push(`- It held the lease \`${l}\`: confirm it is still valid (\`vpt-lease list\`) and release or reuse it per docs/LEASE-RULES.md.`);
  if (sessionId) out.push(`- The parked conversation id is \`${sessionId}\`. Read its transcript only if a fact above is missing; do not resume it as a session.`);
  out.push('', '## Rules', '- Do not start over: check the branch and worktree for what already landed.', '- Ship per the repo\'s AGENTS.md: tests for the files you touch, commit by explicit path, push your branch, `integrate request`.', '- End every turn with one STATUS line.');
  const text = out.join('\n');
  return text.length <= PROMPT_MAX ? text : `${text.slice(0, PROMPT_MAX - 20).trimEnd()}\n… (cut)`;
}
