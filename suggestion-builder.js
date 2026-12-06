// Who builds a suggestion Opus approved (owner 2026-12-05: "all suggestion validated by opus should prioritize opencode Deepseek-v4.1-flash
// or minimax for implementing and only fallback to claude sonnet 5.5 as last resort").
//
// A new builder session (a big-context session's approved items, a tester's approved items, an orphaned approval) is started on the first
// builder of the chain whose start succeeds: OpenCode DeepSeek-v4.1-flash, then MiniMax, then Claude Sonnet. cbsession exits non-zero when a
// seat cannot start (not ready, not configured, the cap timed out): the next builder is tried. manager.json `suggestionBuilders` may name
// another order of the same keys (e.g. ["minimax", "opencode-deepseek", "sonnet"]); unknown keys are dropped, an empty list is the default.

export const BUILDERS = Object.freeze({
  'opencode-deepseek': { key: 'opencode-deepseek', label: 'OpenCode DeepSeek-v4.1-flash', args: ['-p', 'opencode', '-m', 'opencode-go/deepseek-v4.1-flash'] },
  minimax: { key: 'minimax', label: 'MiniMax', args: ['-p', 'minimax'] },
  sonnet: { key: 'sonnet', label: 'Claude Sonnet', args: ['-p', 'claude', '-m', 'sonnet'] },
});
export const DEFAULT_ORDER = Object.freeze(['opencode-deepseek', 'minimax', 'sonnet']);

// manager.json suggestionBuilders -> the builders to try, in order. Sonnet stays the last resort unless the config names its own order.
export function builderChain(order) {
  const keys = Array.isArray(order) ? [...new Set(order.map(String).filter((k) => BUILDERS[k]))] : [];
  return (keys.length ? keys : DEFAULT_ORDER).map((k) => BUILDERS[k]);
}

// Try each builder until one starts. run(args) -> resolves on a start, rejects on a failed one (execFile semantics).
// -> { builder, tried: [{ key, error }] }; throws when every builder failed (err.tried lists why).
export async function startOnChain({ chain = builderChain(), baseArgs, run, log = () => {} }) {
  const tried = [];
  for (const b of chain) {
    try {
      await run([...baseArgs, ...b.args]);
      return { builder: b, tried };
    } catch (e) {
      const error = String(e?.stderr || e?.message || e).trim().slice(-200);
      tried.push({ key: b.key, error });
      log(`[suggestion-builder] ${b.label} did not start: ${error}`);
    }
  }
  const err = new Error(`no builder started: ${tried.map((t) => `${t.key} (${t.error})`).join('; ')}`);
  err.tried = tried;
  throw err;
}

// The line the manager reads when it must start a builder by hand (an orphaned or a tester's approved item).
export function builderHint(chain = builderChain()) {
  const cmd = (b) => `cbsession ${b.args.join(' ')}`;
  const [first, ...rest] = chain;
  return `start a builder on ${first.label} (${cmd(first)})${rest.length ? `, else ${rest.map((b) => `${b.label} (${cmd(b)})`).join(', else ')}` : ''}${chain.at(-1).key === 'sonnet' ? ' as the last resort' : ''}`;
}

// A session already running on a cheap builder (an OpenCode or MiniMax seat, or their own CLI) builds its own approved items; any other
// (Claude Opus / Sonnet / Fable, Codex) hands them to a new builder on the chain. seat: 'minimax:main' | 'opencode-go:main' | ...; agent: the pane's agent.
export function onCheapBuilder({ seat, agent } = {}) {
  return /^(opencode|minimax)/i.test(String(seat || '')) || /^(opencode|minimax|mcode)$/i.test(String(agent || ''));
}

// One builder per approved item (2026-12-06): the items are claimed before the builder starts, so a second builder is refused. The sweep
// handed map2's item 1 to two builders (map2-sug4812 and map2-sug9450), so the same suggestion was built twice.
// ledger: the suggestions ledger (claimItem); by: the builder that takes them; live: the sessions that run (a claim whose builder is gone
// is stale and may be taken over). -> { taken, busy } (busy: the item is held by another builder).
export function claimItems({ ledger, session, items, by, live = null }) {
  const taken = [], busy = [];
  for (const it of items || []) {
    const n = Number(it?.n);
    if (!Number.isInteger(n) || !ledger?.claimItem) continue;
    const r = ledger.claimItem(session, n, { by, live });
    if (r.ok) taken.push(it); else busy.push({ ...it, claimedBy: r.by });
  }
  return { taken, busy };
}
