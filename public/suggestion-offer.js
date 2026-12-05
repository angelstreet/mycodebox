// The improvement-suggestion offer the owner reads (owner 2026-12-04): the numbered items travel with the ask, so nothing has
// to be found above by scrolling. The server sends the items (status.suggestions.items: the ones nobody answered yet, and the ones
// the Opus triage parked with the owner); the wording here is the same as the server's plainSuggestionAsk (push body).
// Pure, no DOM: the answer popup and the Needs you list share it.
export const OFFER_HEAD = 'Improvement suggestions, nothing built: yes or no for each?';

// -> [{ n, text }] the items of the offer a session shows, [] when it offers none.
export function offerItems(st) {
  const s = st?.suggestions;
  if (!s || (s.state !== 'open' && s.state !== 'parked')) return [];
  return (s.items || []).filter((i) => i && i.text).map((i) => ({ n: i.n, text: String(i.text).replace(/\s+/g, ' ').trim() }));
}

// The offer as the owner reads it: the ask, then every suggestion with its number.
export function offerText(items, { max = 300 } = {}) {
  const open = (items || []).filter((i) => i && i.text);
  if (!open.length) return '';
  const clip = (t) => (t.length > max ? `${t.slice(0, max - 1)}…` : t);
  return [OFFER_HEAD, ...open.map((i) => `${i.n}. ${clip(i.text)}`)].join('\n');
}

// The question of a session that offers suggestions: the numbered items with it, never the bare ask ("above" points nowhere).
export function offerQuestion(st, baseQ = '') {
  const text = offerText(offerItems(st));
  return text || baseQ;
}

// The suggestions a closing STATUS line names ("... nothing built — should I do 1?"), in the ledger's order; [] when the line asks
// nothing. No number named ("should I do them?") -> every item the offer shows. An item the offer no longer shows is never printed.
// (Owner 2026-12-05: the summary card prints them under the STATUS line, so the owner reads what "1" is without scrolling.)
export function askedItems(st, question) {
  const open = offerItems(st);
  if (!open.length) return [];
  const m = /\bshould\s+i\s+do\b([^?\n]*)/i.exec(String(question || ''));
  if (!m) return [];
  const nums = (m[1].match(/\d+/g) || []).map(Number);
  if (!nums.length) return open;
  const want = new Set(nums);
  return open.filter((i) => want.has(i.n));
}
