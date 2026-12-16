// Start-time fallback for a session that asks for the OpenCode Go seat (owner 2026-12-06): every coding agent sent to fix
// stopped on the OpenCode (DeepSeek) 5 h / weekly limit because nothing took over. The chain: OpenCode Go, then MiniMax
// (DeepSeek Flash), then Sonnet on the Claude plan. A plan is full when one of its windows is at CRIT_PCT or more and not yet
// reset; a missing, stale or unreadable reading never blocks a start (the same rule as quota-resume.js planBlock).
import { planBlock } from './quota-resume.js';

export const FALLBACK_MINIMAX_MODEL = 'DeepSeek-Flash';
export const FALLBACK_CLAUDE_MODEL = 'sonnet';

// plans: [{ plan, windows, at, stale }] (quota-windows.json or the live poll). minimaxReady: the seat can take a session.
// -> { seat, model, provider, reason } : seat null = plain Claude Code on the Claude plan.
export function chooseOpencodeFallback({ plans = [], now = Date.now(), minimaxReady = true, maxAgeMs } = {}) {
  const full = (name) => {
    const p = plans.find((x) => x.plan === name);
    const b = planBlock(p ? { ...p, at: p.at ?? now } : null, now, maxAgeMs);
    return !!(b && b.blocked.length);
  };
  if (!full('opencode')) return { seat: 'opencode-go:main', model: null, provider: 'opencode', reason: 'opencode has room' };
  if (!full('minimax') && minimaxReady) return { seat: 'minimax:main', model: FALLBACK_MINIMAX_MODEL, provider: 'minimax', reason: 'opencode is full: DeepSeek Flash on MiniMax' };
  return { seat: null, model: FALLBACK_CLAUDE_MODEL, provider: 'claude', reason: `opencode is full and ${full('minimax') ? 'minimax is full' : 'the minimax seat is not ready'}: Sonnet` };
}
