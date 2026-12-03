// Who may delete a session, and what a delete is refused for (harness review 2026-11-11, item 1).
// 14 sessions were closed through DELETE /api/sessions in 5 minutes and nobody could say who: the caller is now recorded
// (`by`), and a delete of a session that still has an open owner ask, a held lease or unmerged commits is refused unless the
// caller is the owner (the dashboard sends by=owner) or the agent that spawned the session. Pure: facts are injected.
export const callerOf = (by, header) => {
  const v = String(by || header || '').trim().slice(0, 60);
  return v || 'unknown';
};

// The `by` a close is recorded and judged with (2026-11-30): a caller found in a local tmux pane cannot take another's name, the
// owner's included (the same rule as a send, sender-verify.js); with no name it is recorded as its pane's session, not 'unknown'.
// recorded: sender-verify.js recordedSender. -> { by, from?, claimed? }
export function closeCaller(claimed, found, recorded) {
  if (!found) return { by: claimed };
  const by = claimed === 'unknown' ? found.session : recorded(claimed, found);
  return { by, from: found.session, ...(by !== claimed ? { claimed } : {}) };
}

// -> { allow, reasons[] }. facts: { openAsk, leases: [ids], unmerged }. startedBy: sessionMeta.startedBy(name).
// requestedBy 'owner' (owner 2026-11-29: "if I ask manager create a session I am the one asking and I should be closing it"): nobody
// else closes it, but its own starter still may (owner 2026-11-30: "ensure the owner of a session can close it": a starter could not
// close a session it had just started by mistake).
export function deleteVerdict({ name, by, startedBy = null, requestedBy = null, facts = {} } = {}) {
  // a session with no recorded opener ('host') is the manager's to close (owner 2026-12-03), like the spawner of its own child
  const starter = (!!startedBy && by === startedBy && by !== 'unknown' && by !== 'cbsession' && by !== 'dashboard') || (startedBy === 'host' && by === 'manager');
  if (requestedBy === 'owner' && by !== 'owner' && !starter) return { allow: false, reasons: ['the owner asked for this session: only the owner or the session that started it closes it'], by, name };
  const trusted = by === 'owner' || starter;
  const reasons = [];
  if (facts.openAsk) reasons.push('an owner ask is still open');
  if (facts.leases?.length) reasons.push(`it holds lease ${facts.leases.slice(0, 3).join(', ')}`);
  if (facts.unmerged) reasons.push('it has uncommitted or unmerged work');
  if (!reasons.length || trusted) return { allow: true, reasons: trusted ? [] : reasons, by };
  return { allow: false, reasons, by, name };
}
