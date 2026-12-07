// HTML escaping for every page and view (one place, no DOM). The variants differ on purpose: each caller keeps the output it had.
const ENT = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
// all five characters; null / undefined -> ''
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ENT[c]);
// all five characters; null / undefined show as the words "null" / "undefined"
export const escStr = (s) => String(s).replace(/[&<>"']/g, (c) => ENT[c]);
// leaves ' as it is: only for text and double-quoted attributes
export const escNoApos = (s) => String(s).replace(/[&<>"]/g, (c) => ENT[c]);
// numeric entities (&#38;); null / undefined -> ''
export const escNumeric = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
