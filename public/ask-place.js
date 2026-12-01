// Where "Open" on a Needs-you item takes the owner (owner 2026-12-01: "positioned where the question was asked to get all info"):
// the first block after the prompt that led to the question which names it; with no filed question, the start of the last reply.
import { promptBefore, newerSameAs, findPrompt } from './side-panel-model.js';

// one Open for several questions: the oldest, so reading on downwards passes the others
export const oldestAsk = (qs) => [...(qs || [])].filter((q) => q?.id).sort((a, b) => String(a.at || '').localeCompare(String(b.at || '')))[0] || null;

export const namesAsk = (text, id) => new RegExp(`(^|[^A-Za-z0-9])${String(id).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9])`).test(String(text || ''));

// prompts: the session's own, newest first, with times; blocks: the reader's owner-prompt texts, oldest first.
// -> index in blocks of the prompt the question came after; -1: none is known; null: it is older than the loaded conversation
export function promptBlockBefore(prompts, blocks, at) {
  const i = prompts?.length && at ? promptBefore(prompts, at) : -1;
  if (i < 0) return -1;
  const found = findPrompt(blocks, prompts[i].text, newerSameAs(prompts, i));
  return found < 0 ? null : found;
}
