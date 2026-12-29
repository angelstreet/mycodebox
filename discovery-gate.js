// Discovery Harness 6-stage gate, locked order:
//   1 MISSING_PROOF       frontend: standalone HTML mockup (/p/...); backend: 5-line Proof Card
//   2 UNLINKED_GOAL       goal.bullet exists in the project's goal files (docs/GOALS.md, docs/goals/GOAL-*.md)
//   3 NON_GOAL_VIOLATION  title/summary hits a `## Non-goals` bullet or config nonGoals[project]
//   4 DUPLICATE_PROPOSAL  fingerprint matches an active proposal, or a declined/boss_rejected one < 30 days
//   5 BUDGET_EXCEEDED / POOL_EXHAUSTED   subscriptions-only budget (discovery-budget.js)
//   6 APPROVAL_THROTTLE   rolling approval rate (last 20, from 5 decisions) below the floor (default 60%)
// Plus DAILY_CAP_REACHED when the Boss promotes more than dailyCap proposals in one Europe/Berlin day.
import fs from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { checkBudget } from './discovery-budget.js';
import { effectiveDailyCap } from './holiday-boost.js';
import { ACTIVE_DUPLICATE_STATUSES, DUPLICATE_WINDOW_MS, berlinDayKey, fingerprintOf } from './discovery.js';

export const GATE_STAGES = Object.freeze([
  { stage: 1, code: 'MISSING_PROOF', name: 'Proof artifact' },
  { stage: 2, code: 'UNLINKED_GOAL', name: 'Linked project goal' },
  { stage: 3, code: 'NON_GOAL_VIOLATION', name: 'Respects non-goals' },
  { stage: 4, code: 'DUPLICATE_PROPOSAL', name: 'Not a duplicate' },
  { stage: 5, code: 'BUDGET_EXCEEDED', name: 'Budget available' },
  { stage: 6, code: 'APPROVAL_THROTTLE', name: 'Approval rate above floor' },
]);
export const LINKED_DECISION_WINDOW_MS = DUPLICATE_WINDOW_MS;

const nonEmptyStr = (v) => typeof v === 'string' && v.trim().length > 0;

// Frontend proof: published standalone HTML mockup page (/p/<slug>/).
// Backend proof: 5-line Proof Card: dry-run before/after, contract, blast radius, rollback, safety.
export function checkProof(proposal) {
  const kind = proposal?.kind;
  const artifact = proposal?.artifact;
  if (kind === 'frontend') {
    if (!artifact || typeof artifact !== 'object' || artifact.type !== 'mockup' || !artifact.mockup || typeof artifact.mockup !== 'object') {
      return { ok: false, error: 'frontend proposal needs a standalone HTML mockup artifact (type "mockup")' };
    }
    const m = artifact.mockup;
    if (typeof m.page !== 'string' || !/^\/p\/[A-Za-z0-9._-]+\/?$/.test(m.page.trim())) {
      return { ok: false, error: 'mockup needs a published page path (/p/<slug>/)' };
    }
    if (m.standalone !== true) return { ok: false, error: 'mockup must be standalone: true (no dashboard/server dependency)' };
    return { ok: true };
  }
  if (kind === 'backend') {
    if (!artifact || typeof artifact !== 'object' || artifact.type !== 'proof_card' || !artifact.proofCard || typeof artifact.proofCard !== 'object') {
      return { ok: false, error: 'backend proposal needs a 5-line Proof Card artifact (type "proof_card")' };
    }
    const pc = artifact.proofCard;
    const dry = pc.dryRun;
    if (!dry || typeof dry !== 'object' || !nonEmptyStr(dry.before) || !nonEmptyStr(dry.after)) {
      return { ok: false, error: 'Proof Card dry-run needs measured before and after values' };
    }
    if (dry.deltaPct !== undefined && !Number.isFinite(dry.deltaPct)) {
      return { ok: false, error: 'Proof Card dry-run deltaPct must be a finite number when given' };
    }
    if (!nonEmptyStr(pc.contract)) return { ok: false, error: 'Proof Card needs a contract line' };
    const blast = pc.blast;
    if (!blast || typeof blast !== 'object' || !Array.isArray(blast.files) || !blast.files.length || blast.files.some((f) => !nonEmptyStr(f))) {
      return { ok: false, error: 'Proof Card blast radius needs a non-empty list of files' };
    }
    if (blast.schemaChanges !== undefined && !(Number.isInteger(blast.schemaChanges) && blast.schemaChanges >= 0)) {
      return { ok: false, error: 'Proof Card blast radius schemaChanges must be a non-negative integer' };
    }
    if (!nonEmptyStr(pc.rollback)) return { ok: false, error: 'Proof Card needs a rollback line' };
    const safety = pc.safety;
    if (!safety || typeof safety !== 'object' || safety.readOnlyOrIsolated !== true) {
      return { ok: false, error: 'Proof Card safety needs readOnlyOrIsolated: true' };
    }
    return { ok: true };
  }
  return { ok: false, error: `unknown proposal kind "${kind}"` };
}

// Map of lower-case goal id -> line that defines it. Headings (`## G1. ...`, `## GOAL-03 ...`) and bold
// bullets (`- **G1** ...`) both count as goal ids.
export function parseGoalBullets(text) {
  const out = new Map();
  for (const line of String(text || '').split('\n')) {
    const h = /^\s{0,3}#{1,6}\s+([A-Za-z][A-Za-z0-9_-]*)\b/.exec(line);
    if (h) { const id = h[1].toLowerCase(); if (!out.has(id)) out.set(id, line.trim()); continue; }
    const b = /^\s*[-*+]\s+\*\*([A-Za-z][A-Za-z0-9_-]*)\*\*/.exec(line);
    if (b) { const id = b[1].toLowerCase(); if (!out.has(id)) out.set(id, line.trim()); }
  }
  return out;
}

// Bullets under a `## Non-goals` heading (until the next heading).
export function parseNonGoalsSection(text) {
  const out = [];
  let inSection = false;
  for (const line of String(text || '').split('\n')) {
    if (/^\s{0,3}#{1,6}\s+/.test(line)) {
      inSection = /^\s{0,3}#{1,6}\s+non-goals?\b/i.test(line);
      continue;
    }
    if (!inSection) continue;
    let t = line.trim();
    if (!t || t.startsWith('<!--')) continue;
    t = t.replace(/^>\s*/, '').replace(/^[-*+]\s+/, '').replace(/^\d+[.)]\s+/, '').replace(/[.;:]+$/, '').trim();
    if (t) out.push(t);
  }
  return out;
}

export function readGoalFilesFor(root, { extraFile = null } = {}) {
  const files = [];
  const add = (file, abs) => {
    try {
      const text = fs.readFileSync(abs, 'utf8');
      files.push({ file, text });
    } catch { /* file absent: skip */ }
  };
  if (!root) return files;
  add('docs/GOALS.md', join(root, 'docs', 'GOALS.md'));
  try {
    const dir = join(root, 'docs', 'goals');
    const names = fs.readdirSync(dir).filter((n) => /^GOAL-.*\.md$/i.test(n)).sort();
    for (const n of names) add(`docs/goals/${n}`, join(dir, n));
  } catch { /* no docs/goals dir */ }
  if (extraFile) {
    // Bot-controlled goal.file: keep it inside the project root (no traversal, absolute or symlink escape).
    const raw = String(extraFile);
    const rel = raw.replace(/\\/g, '/').replace(/^\.\//, '');
    const rootAbs = resolve(root);
    const abs = resolve(rootAbs, rel);
    const inside = !raw.startsWith('/') && !/^(?:[A-Za-z]:)?[\\/]/.test(raw) && abs !== rootAbs && abs.startsWith(rootAbs + sep);
    if (inside) {
      let real = null;
      try { real = fs.realpathSync(abs); } catch { real = null; }
      let rootReal = rootAbs;
      try { rootReal = fs.realpathSync(rootAbs); } catch { /* keep rootAbs */ }
      if (real && real.startsWith(rootReal + sep)) {
        const label = rel.replace(/^\/+/, '');
        if (!files.some((f) => f.file === label)) {
          try { files.push({ file: label, text: fs.readFileSync(real, 'utf8') }); } catch { /* skip */ }
        }
      }
    }
  }
  return files;
}

// Stage 2: goal bullet linked in the project goal files.
export function checkLinkedGoal(proposal, goalFiles = []) {
  const bullet = String(proposal?.goal?.bullet ?? '').trim();
  if (!bullet) return { ok: false, error: 'goal bullet is missing' };
  const wanted = bullet.toLowerCase();
  const wantedFile = String(proposal?.goal?.file || 'docs/GOALS.md').trim().replace(/\\/g, '/').replace(/^\.\//, '');
  const list = Array.isArray(goalFiles) ? goalFiles : [];
  const where = list.length ? list.map((f) => f.file).join(', ') : '(no goal files found)';
  // The bullet must exist in the goal file named by the proposal, not merely in some other project file.
  const named = list.find((f) => String(f.file || '').replace(/\\/g, '/').replace(/^\.\//, '') === wantedFile);
  if (!named) {
    return { ok: false, error: `goal file ${wantedFile} not found in ${proposal?.project || 'project'} (looked in ${where})` };
  }
  const map = parseGoalBullets(named.text);
  if (map.has(wanted)) return { ok: true, file: named.file, line: map.get(wanted) };
  return { ok: false, error: `goal bullet ${bullet} not found in ${proposal?.project || 'project'} ${wantedFile} (looked in ${where})` };
}

function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Whole-word, case-insensitive phrase match of a non-goal over the proposal's title and summary.
export function matchNonGoal(proposal, entry) {
  const needle = String(entry || '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (needle.length < 2) return false;
  const hay = `${proposal?.title || ''}\n${proposal?.summary || ''}`.toLowerCase().replace(/\s+/g, ' ');
  const re = new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRe(needle)}($|[^\\p{L}\\p{N}])`, 'iu');
  return re.test(hay);
}

// Stage 3: non-goals from goal files' `## Non-goals` sections plus config.nonGoals[project].
export function nonGoalsFor(proposal, goalFiles = [], config = {}) {
  const out = [];
  const seen = new Set();
  const add = (s) => {
    const t = String(s || '').trim();
    if (!t) return;
    const k = t.toLowerCase();
    if (seen.has(k)) return;
    seen.add(k);
    out.push(t);
  };
  for (const f of Array.isArray(goalFiles) ? goalFiles : []) {
    for (const entry of parseNonGoalsSection(f.text)) add(entry);
  }
  const configured = config?.nonGoals?.[proposal?.project];
  if (Array.isArray(configured)) configured.forEach(add);
  return out;
}

export function checkNonGoals(proposal, goalFiles = [], config = {}) {
  for (const entry of nonGoalsFor(proposal, goalFiles, config)) {
    if (matchNonGoal(proposal, entry)) return { ok: false, error: `proposal conflicts with a non-goal: "${entry}"`, entry };
  }
  return { ok: true };
}

// Stage 4: same fingerprint as an active proposal, or a declined/boss_rejected proposal still inside 30 days.
export function checkDuplicate(proposal, proposals = [], now = Date.now()) {
  const fp = proposal.fingerprint || fingerprintOf(proposal);
  for (const p of Array.isArray(proposals) ? proposals : []) {
    if (!p || p.id === proposal.id) continue;
    if ((p.fingerprint || fingerprintOf(p)) !== fp) continue;
    if (ACTIVE_DUPLICATE_STATUSES.includes(p.status)) {
      return { ok: false, duplicateOf: p.id, error: `duplicate of ${p.id} (${p.status})` };
    }
    if (p.status === 'declined' || p.status === 'boss_rejected') {
      const at = Date.parse(p.decision?.at || p.bossReview?.at || p.updatedAt || '');
      if (Number.isFinite(at) && now - at < LINKED_DECISION_WINDOW_MS) {
        return { ok: false, duplicateOf: p.id, error: `duplicate of ${p.id} (${p.status} less than 30 days ago)` };
      }
    }
  }
  return { ok: true };
}

// Stage 6: approval throttle. `approval` is the stats object from the store; when omitted no throttle.
export function checkApprovalThrottle(approval = null) {
  if (approval?.throttled) {
    const n = (approval.approved || 0) + (approval.refused || 0);
    return { ok: false, error: `rolling approval rate ${approval.ratePct}% over the last ${n} decisions is below the ${approval.floorPct}% floor` };
  }
  return { ok: true };
}

// Full 6-stage gate in locked order; stops at the first failing stage.
// Returns {ok:true, gate, seat, seatLabel, poolPct, usd:0, fingerprint} or
// {ok:false, stage, code, error, gate, fingerprint} with only stages up to the failure present.
export function runGate({
  proposal,
  config = {},
  proposals = [],
  usedPct = 0,
  quota = null,
  claudeAccounts = null,
  stateDir = null,
  now = Date.now(),
  goalFiles = null,
  approval = null,
  claudeSeatReader = null,
  goalFilesResolver = null,
  holidayBoost = undefined,
  aiGatewayCredit = null,
} = {}) {
  const gate = [];
  const fp = proposal?.fingerprint || fingerprintOf(proposal);
  const files = Array.isArray(goalFiles)
    ? goalFiles
    : (typeof goalFiles === 'function' ? goalFiles(proposal?.project) : (typeof goalFilesResolver === 'function' ? goalFilesResolver(proposal?.project) : []));

  const stop = (stage, code, error) => {
    gate.push({ stage, code, pass: false });
    return { ok: false, stage, code, error, gate, fingerprint: fp };
  };

  // 1. Proof artifact
  const proof = checkProof(proposal);
  if (!proof.ok) return stop(1, 'MISSING_PROOF', proof.error);
  gate.push({ stage: 1, code: 'MISSING_PROOF', pass: true });

  // 2. Linked goal
  const linked = checkLinkedGoal(proposal, files);
  if (!linked.ok) return stop(2, 'UNLINKED_GOAL', linked.error);
  gate.push({ stage: 2, code: 'UNLINKED_GOAL', pass: true });

  // 3. Non-goal violation
  const nonGoal = checkNonGoals(proposal, files, config);
  if (!nonGoal.ok) return stop(3, 'NON_GOAL_VIOLATION', nonGoal.error);
  gate.push({ stage: 3, code: 'NON_GOAL_VIOLATION', pass: true });

  // 4. Duplicate
  const dup = checkDuplicate({ ...proposal, fingerprint: fp }, proposals, now);
  if (!dup.ok) return stop(4, 'DUPLICATE_PROPOSAL', dup.error);
  gate.push({ stage: 4, code: 'DUPLICATE_PROPOSAL', pass: true });

  // 5. Subscriptions-only budget
  const budget = checkBudget({ config, quota, claudeAccounts, stateDir, now, estimate: proposal?.estimate || {}, usedPct, claudeSeatReader, holidayBoost, aiGatewayCredit });
  if (!budget.ok) return stop(5, budget.code, budget.error);
  gate.push({ stage: 5, code: 'BUDGET_EXCEEDED', pass: true });

  // 6. Approval throttle
  const throttle = checkApprovalThrottle(approval);
  if (!throttle.ok) return stop(6, 'APPROVAL_THROTTLE', throttle.error);
  gate.push({ stage: 6, code: 'APPROVAL_THROTTLE', pass: true });

  return {
    ok: true,
    gate,
    seat: budget.seat,
    seatLabel: budget.seatLabel,
    poolPct: budget.poolPct,
    usd: 0,
    fingerprint: fp,
  };
}

// Daily cap check for Boss promotion (Europe/Berlin calendar day).
export function checkDailyCap({ proposals = [], config = {}, now = Date.now(), holidayBoost = undefined } = {}) {
  const cap = holidayBoost !== undefined
    ? effectiveDailyCap({ baseCap: config.dailyCap, boost: holidayBoost, now })
    : (Number.isInteger(config.effectiveDailyCap) ? config.effectiveDailyCap : effectiveDailyCap({ baseCap: config.dailyCap, boost: config.holidayBoost ?? null, now }));
  const day = berlinDayKey(now);
  const promotedToday = (Array.isArray(proposals) ? proposals : []).filter((p) => {
    const t = Date.parse(p?.promotedAt || '');
    return Number.isFinite(t) && berlinDayKey(t) === day;
  }).length;
  return { ok: promotedToday < cap, promotedToday, cap };
}

// Stages 5-6 re-check on Boss promote (stages 1-4 do not change once a card exists).
export function recheckPromoteGate({
  proposal,
  config = {},
  proposals = [],
  usedPct = 0,
  quota = null,
  claudeAccounts = null,
  stateDir = null,
  now = Date.now(),
  approval = null,
  claudeSeatReader = null,
  holidayBoost = undefined,
  aiGatewayCredit = null,
} = {}) {
  const budget = checkBudget({ config, quota, claudeAccounts, stateDir, now, estimate: proposal?.estimate || { poolPct: proposal?.poolPct, seat: proposal?.seat, usd: proposal?.usd || 0 }, usedPct, claudeSeatReader, holidayBoost, aiGatewayCredit });
  if (!budget.ok) return { ok: false, stage: 5, code: budget.code, error: budget.error };
  const throttle = checkApprovalThrottle(approval);
  if (!throttle.ok) return { ok: false, stage: 6, code: 'APPROVAL_THROTTLE', error: throttle.error };
  return { ok: true, seat: budget.seat, seatLabel: budget.seatLabel, poolPct: budget.poolPct, usd: 0 };
}
