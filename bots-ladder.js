// Which model a bot turn runs on (owner 2026-12-08: MiniMax, then Sonnet, then Codex; skip a full one before sending).
// The shared chain is read as a ladder of stages. Stage 1 is the main model with the fallbacks Hermes switches between
// inside a turn: everything up to the first `claude-code` entry. From there on each entry is a stage of its own, run by
// the dashboard: `claude-code` on the host's Claude Code (scripts/hermes/mcb_claude_turn.py), any other on Hermes.
// A chain with no `claude-code` entry is one stage, so Hermes does all the switching, as before.

export const CLAUDE_CODE = 'claude-code';
// provider -> its plan in GET /api/quota
const QUOTA_PLAN = { minimax: 'minimax', [CLAUDE_CODE]: 'claude', 'openai-codex': 'codex', 'opencode-go': 'opencode' };
const NAMES = { minimax: 'MiniMax', [CLAUDE_CODE]: 'Claude', 'openai-codex': 'Codex', 'opencode-go': 'OpenCode Go' };
export const providerName = (p) => NAMES[p] || p;

export function stagesOf(chain) {
  const list = [chain.main, ...chain.fallbacks.filter((f) => f.enabled)].map((m) => ({ provider: m.provider, model: m.model }));
  const cut = list.findIndex((m) => m.provider === CLAUDE_CODE);
  const first = cut < 0 ? list : list.slice(0, cut);
  const rest = cut < 0 ? [] : list.slice(cut);
  return [...(first.length ? [first] : []), ...rest.map((m) => [m])].map((models) => ({ kind: models[0].provider === CLAUDE_CODE ? 'claude' : 'hermes', models }));
}

// -> when the provider is usable again (epoch ms), or null when it is not known to be full. Missing or old data never
// counts as full: the turn is then tried and a failure moves it on.
export function fullUntil(provider, quota, now) {
  const plan = (quota?.plans || []).find((p) => p.plan === QUOTA_PLAN[provider]);
  if (!plan || plan.stale) return null;
  const resets = (plan.windows || []).filter((w) => w.usedPercent >= 100 && w.resetsAt * 1000 > now).map((w) => w.resetsAt * 1000);
  return resets.length ? Math.max(...resets) : null;
}

// -> {stages, full}: the stages left once the full models are taken out. `primary` marks a stage that still starts with
// the bot's main model: only that one resumes and keeps the thread's Hermes session.
export function planLadder(chain, quota, now) {
  const full = new Map(), stages = [];
  stagesOf(chain).forEach((s, i) => {
    const models = s.models.filter((m) => {
      const until = fullUntil(m.provider, quota, now);
      if (until) full.set(m.provider, until);
      return !until;
    });
    if (models.length) stages.push({ ...s, models, primary: i === 0 && s.kind === 'hermes' && models[0].model === s.models[0].model });
  });
  return { stages, full: [...full].map(([provider, until]) => ({ provider, until })) };
}

const when = (ms) => `${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
export const fullNote = (full) => full.map((f) => `${providerName(f.provider)} is full until ${when(f.until)}`).join(', ');
export function allFullReason(full) {
  const next = [...full].sort((a, b) => a.until - b.until)[0];
  return `every model is full: ${fullNote(full)}. Send again after ${when(next.until)}`;
}

const HISTORY_MESSAGES = 12;
const HISTORY_CHARS = 12000;
const CALLS = 20;
// A model that does not hold the thread's Hermes session gets the recent messages with the new one; one that takes over
// a failed turn also gets the calls already made, so it continues instead of doing them twice.
export function handoverMessage(text, { history = [], done = [] } = {}) {
  const lines = history.filter((m) => m.from !== 'system' && m.text).slice(-HISTORY_MESSAGES)
    .map((m) => `${m.from === 'bot' ? 'You' : 'Owner'}: ${m.text}`);
  const past = lines.join('\n\n').slice(-HISTORY_CHARS);
  const calls = done.slice(-CALLS).map((c) => `- ${c.tool} ${String(c.args || '').slice(0, 300)}${c.error ? ' (failed)' : ''}`);
  if (!past && !calls.length) return text;
  return [
    ...(past ? ['[Earlier in this conversation]', past, '[End of earlier messages]'] : []),
    ...(calls.length ? ['[Another model started on the message below and stopped. It already made these calls. Check what they did before acting, and do not repeat them]', ...calls] : []),
    '[The message to answer]', text,
  ].join('\n\n');
}
