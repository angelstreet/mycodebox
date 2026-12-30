// Cloud-first launch routing (owner 2026-12-30): a bot's coding session goes to the cloud (scripts/cloud-start or
// codex-cloud-start) unless it asks for this host with a reason; the owner's own launches stay as they were. Pure.

export const LOCAL_REASON_MAX = 200;
const CLAUDE_MODEL = /^(haiku|sonnet|opus|fable|claude-[a-z0-9.-]+)$/i;
export const CLOUD_DEFAULT_MODEL = 'sonnet';

// The owner's own launch: -O / --owner, or the dashboard. An unattributed 'cbsession' run (outside tmux, no
// CBSESSION_BY) is a bot's. An -A automation is never the owner.
export function isOwnerLaunch({ ownerFlag = false, startedBy = '', automation = false } = {}) {
  return ownerFlag || (!automation && ['owner', 'dashboard'].includes(startedBy));
}

export const cleanReason = (r) => String(r ?? '').replace(/[\x00-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, LOCAL_REASON_MAX);

// localOnly: the asked options that only exist on this host ('-S', '-B', '-b', '-R').
// -> { route: 'local', reason } | { route: 'cloud', agent: 'claude'|'codex', model } | { error }
export function decideRoute({ owner = false, local = false, reason = '', provider = 'claude', model = '', localOnly = [] } = {}) {
  const why = cleanReason(reason);
  if (owner) return { route: 'local', reason: why };
  if (local) {
    if (!why) return { error: 'a local start needs a reason: --local --local-reason "<why this work needs codebox>". Without --local the session starts in the cloud.' };
    return { route: 'local', reason: why };
  }
  if (localOnly.length) return { error: `${localOnly.join(' ')} exists only on codebox: add --local --local-reason "<why>", or drop it to start in the cloud` };
  if (provider === 'codex') return { route: 'cloud', agent: 'codex', model: '' };
  return { route: 'cloud', agent: 'claude', model: CLAUDE_MODEL.test(model) ? model : CLOUD_DEFAULT_MODEL };
}
