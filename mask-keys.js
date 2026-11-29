// API keys and tokens that a session printed must not land in ghosty's own logs (owner-approved suggestion, 2026-11-29: stalls.jsonl and
// reporter-sessions.json held a full admin key, 4 copies). Known key shapes only: ids, hashes and run ids in the logs stay readable.
// Used as a JSON.stringify replacer, so it sees the raw string: in the serialised text a "\n" before a key would hide its start.
const KEYS = [
  /(?<![A-Za-z0-9])(sk-ant-)[A-Za-z0-9_-]{8,}/g,
  /(?<![A-Za-z0-9])(sk-(?:proj|svcacct|or-v1|cp)-)[A-Za-z0-9_-]{16,}/g,
  /(?<![A-Za-z0-9_-])(sk-)[A-Za-z0-9]{32,}/g,
  /(?<![A-Za-z0-9])(gh[pousr]_|github_pat_)[A-Za-z0-9_]{30,}/g,
  /(?<![A-Za-z0-9])(xox[abprs]-)[A-Za-z0-9-]{10,}/g,
  /(?<![A-Za-z0-9])(AKIA)[A-Z0-9]{16}(?![A-Z0-9])/g,
  /(?<![A-Za-z0-9])(AIza)[A-Za-z0-9_-]{35}/g,
  /(?<![A-Za-z0-9])(eyJ)[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
];
export const maskKeys = (text) => KEYS.reduce((t, re) => t.replace(re, '$1***'), text);
export const maskedJson = (value) => JSON.stringify(value, (_k, v) => (typeof v === 'string' ? maskKeys(v) : v));
