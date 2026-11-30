// What an automatic check (done check, goal check, own-job and parked wakes) must not type into.
// 1. A live draft: their cached stall.draft lags the pane, so the box is read again right before the send; a failed read counts as a draft.
// 2. A throwaway `zz-` test session: a check typing into one spoils the test run (2026-11-30). GHOSTY_ZZ_CHECKS=1 turns the checks back on
//    (to test the checks themselves, on a temp server). Ordinary sends (the API, the send queue, lane results) are not checks and still arrive.
export const checksSkip = (name, env = process.env) => /^zz-/.test(String(name)) && env.GHOSTY_ZZ_CHECKS !== '1';

export async function heldByDraft(hasDraft, name) {
  try { return !!(await hasDraft(name)); } catch { return true; }
}
