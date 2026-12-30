// The task text of a cbsession start that goes to the cloud. The VM sees only the repository, so a handover or prompt
// file is inlined; codebox's own harness rules are left out (cloud-start adds the cloud ones, AGENTS.md is in the clone).
import { hasDoneWhen } from './goal-check.js';

const AUTO_LINE = 'The goal is reached, and the result carries evidence another party can open (a pushed commit, a report link).';

// -> { ok: true, brief } | { ok: false, error }
export function buildCloudBrief({ handover = null, prompt = null, text = '', goal = '', doneWhen = [], timeBox = '', automation = false, reviewOnly = false } = {}) {
  const body = [handover ? `Handover to read and carry out:\n\n${handover.trim()}` : '', prompt ? prompt.trim() : '', text ? text.trim() : ''].filter(Boolean).join('\n\n');
  if (!body) return { ok: false, error: 'give -H HANDOVER, -f PROMPT_FILE or -t TEXT' };
  let lines = doneWhen.filter(Boolean);
  if (!lines.length && !hasDoneWhen(body)) {
    const oneLiner = text && !handover && !prompt;
    if (!oneLiner && !automation) return { ok: false, error: "the brief has no checkable 'Done when:' line: add 1 to 5 numbered lines, or pass -D \"<line>\"" };
    lines = [AUTO_LINE];
  }
  const parts = [goal ? `Goal: ${goal.replace(/\s+/g, ' ').trim()}` : 'Task from codebox.', body];
  if (lines.length) parts.push(`Done when:\n${lines.map((l, i) => `${i + 1}. ${l}`).join('\n')}`);
  if (timeBox) parts.push(`Time box: ${timeBox}`);
  if (reviewOnly) parts.push('Review only: propose the next step and stop; change nothing.');
  return { ok: true, brief: parts.join('\n\n') };
}
