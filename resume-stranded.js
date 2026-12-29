// A Claude session whose resume failed, or whose resumed agent left again, is a bare shell with its parked record still there:
// a park closes the pane and a good resume drops the record, so the pair only happens after a failure. The account rotation
// watches Claude panes only, so nothing brought it back (owner 2026-12-27, swarm-test-coverage-plan sat as "bash" for 1 h).
const SETTLE_MS = 90_000;   // a resume in progress looks the same for a while
const RETRY_MS = 15 * 60_000;

// The pane ran the parked conversation and ends on an empty prompt: a typed, unsent command is left alone.
export function isStranded(lines, sessionId) {
  const tail = lines.map((l) => String(l).trimEnd()).filter(Boolean);
  if (!sessionId || !/\$$/.test(tail.at(-1) || '')) return false;
  return tail.join('').includes(sessionId);
}

export function createStrandedResume({ parked, screen, childless, account, resume, sendContinue, isPaused, record, now = Date.now, log = console.error }) {
  const seen = new Map();   // name -> { since, retryAt }
  async function tick(name, row) {
    const rec = row.agent === 'bash' ? await parked(name) : null;
    if (!rec || rec.agent || isPaused(name) || !isStranded(await screen(name), rec.sessionId) || !await childless(name)) { seen.delete(name); return 'none'; }
    const s = seen.get(name) || { since: now(), retryAt: 0 };
    seen.set(name, s);
    if (now() - s.since < SETTLE_MS || now() < s.retryAt) return 'wait';
    const to = await account(name);
    if (!to) return 'no-account';
    s.retryAt = now() + RETRY_MS;
    try {
      await resume(name, to);
      await sendContinue(name);
    } catch (e) { log('[resume-stranded]', name, e.message); return 'failed'; }
    seen.delete(name);
    await record(name, to);
    return 'resumed';
  }
  // The agent is back: a bare shell seen later starts its own settle time, not the one of an earlier park.
  return { tick, forget: (name) => seen.delete(name) };
}
