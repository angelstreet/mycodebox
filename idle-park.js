// Auto-park sessions that are done and idle (owner 2026-12-30): after `idleMin` minutes the pane is parked through the
// normal park path, so the worktree stays and Resume brings the conversation back. Never the owner's sessions, the
// manager, a session that waits on input, works, or still has a lane request open. parking.js then refuses a busy,
// attached or lease-holding one. manager.json `autoParkDone`: { "idleMin": 45 } or "off"; env GHOSTY_AUTO_PARK_IDLE_MIN.

export const DEFAULT_IDLE_PARK = Object.freeze({ idleMin: 45 });

const minutes = (v) => (Number.isFinite(Number(v)) && Number(v) >= 1 && Number(v) <= 10_080 ? Number(v) : null);

export function idleParkConfig(raw, env = {}) {
  if (raw === 'off' || raw === false || raw?.mode === 'off' || env.GHOSTY_AUTO_PARK_IDLE_MIN === 'off') return null;
  return { idleMin: minutes(env.GHOSTY_AUTO_PARK_IDLE_MIN) ?? minutes(raw?.idleMin) ?? DEFAULT_IDLE_PARK.idleMin };
}

// row: { name, state, statusKind, idleSince (ms), starter, ownerStarted, manager, waitingInput, working, pendingLane }
// -> why it stays ('' = park it)
export function keepReason(row, { idleMin, now }) {
  if (row.manager) return 'manager';
  if (row.ownerStarted) return 'owner session';
  if (!row.starter || row.starter === 'unknown' || row.starter === 'host') return 'no recorded starter';   // could be the owner's
  if (row.working) return 'working';
  if (row.waitingInput) return 'waiting on input';
  if (row.state !== 'done' || row.statusKind !== 'done') return 'not done';
  if (row.pendingLane) return 'lane request open';
  if (!(row.idleSince > 0) || now - row.idleSince < idleMin * 60_000) return 'not idle long enough';
  return '';
}

// The dashboard's status map -> the rows of one pass (local sessions whose turn is done). The deps are server.js's readers.
export function idleParkRows(status, { managers = [], pendingLane = [], starterOf, ownerStarted, startOf, waiting, working, statusKind }) {
  return Object.entries(status || {}).filter(([name, st]) => !name.includes(':') && st?.state === 'done').map(([name, st]) => ({
    name, state: st.state, statusKind: statusKind(st),
    // a resume or restart opens a new history instance: the idle clock starts no earlier than that
    idleSince: Math.max(Date.parse(st.doneAt) || Number(st.doneAt) || 0, Number(st.changeAt) || 0, startOf(name)),
    starter: starterOf(name), ownerStarted: ownerStarted(name), manager: managers.includes(name),
    waitingInput: waiting(name) || !!st.stall?.draft, working: working(name), pendingLane: pendingLane.includes(name),
  }));
}

// One pass. park(name) throws when parking.js refuses; the refusal is logged once per reason.
export async function idleParkPass({ rows, park, cfg, seen = new Map(), now = Date.now(), log = () => {}, parked = () => {} }) {
  const out = [];
  if (!cfg) return out;
  for (const row of rows) {
    if (keepReason(row, { idleMin: cfg.idleMin, now })) continue;
    try { await park(row.name); seen.delete(row.name); out.push(row.name); await parked(row.name); }
    catch (e) { if (seen.get(row.name) !== e.message) { seen.set(row.name, e.message); log(`[idle-park] ${row.name} not parked: ${e.message}`); } }
  }
  return out;
}
