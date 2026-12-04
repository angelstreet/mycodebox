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
