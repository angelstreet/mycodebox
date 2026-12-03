// Which agents can take a picture. OpenCode runs text-only models (the model registry gives its runtime no
// vision capability), so a picture attached to an OpenCode session is never read: its picture controls (attach,
// drop, paste) and its voice button are hidden, in the New session dialog and in the send dock (owner, 2026-12-03).
export const TEXT_ONLY_AGENTS = Object.freeze(['opencode']);

export function isTextOnlyAgent(agent) {
  return TEXT_ONLY_AGENTS.includes(String(agent || ''));
}

// True when there is at least one target and every one of them is text-only, so a picture would reach no reader.
// An empty list (no target yet) keeps the controls, like before.
export function allTextOnly(agents) {
  const list = Array.isArray(agents) ? agents : (agents == null ? [] : [agents]);
  return list.length > 0 && list.every((a) => isTextOnlyAgent(a));
}
