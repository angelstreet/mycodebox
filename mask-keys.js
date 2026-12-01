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

// A secret that arrives as a VALUE with no known shape: the name says what it is, the value itself tells us nothing.
// 2026-12-01: a login token of a grid script (`node /tmp/grid_all.mjs {"app": "...", "token": "..."}`) reached a health
// report through the process list. Three forms: a JSON key ("token": "x"), a flag (--api-key=x) and an env assignment
// (TOKEN=x). The name is matched case-insensitively; a longer word that merely ends in it (tokenizer=) is not a name.
const SECRET_NAME = [
  'api[-_]?key', 'apikey', 'secret[-_]?key', 'client[-_]?secret', 'access[-_]?key', 'private[-_]?key', 'ssh[-_]?key',
  'vapid[-_]?key', 'license[-_]?key', 'access[-_]?token', 'refresh[-_]?token', 'id[-_]?token', 'session[-_]?token',
  'auth[-_]?token', 'bearer[-_]?token', 'secret', 'token', 'password', 'passwd', 'passphrase', 'credential',
  'credentials', 'cookie', 'authorization',
].join('|');
// A quoted JSON key: "token": "value". The key must be quoted and be exactly that name, so prose ("the token: abc") stays
// readable. The closing quote is optional: a command line cut in half ("token": "8e73) must still lose its value.
const JSON_KV = new RegExp(`(["'])(${SECRET_NAME})\\1(\\s*:\\s*)(?:"([^"\\n\\x60]*)("?)|'([^'\\n\\x60]*)('?))`, 'gi');
// An assignment: --api-key=value, TOKEN=value, token=value. The name may not be the tail of a longer word.
const ASSIGN = new RegExp(`(?<![A-Za-z0-9])(${SECRET_NAME})(\\s*=\\s*)(?:"([^"\\n\\x60]*)("?)|'([^'\\n\\x60]*)('?)|([^\\s"'\\x60]+))`, 'gi');
// A header: Authorization: Bearer <token>. The prefix (the quote, the dash of -H, the colon) is kept, the value goes.
const HEADER = /((?:^|[\s,;"'])(?:authorization|proxy-authorization|x-api-key)\s*:\s*(?:(?:bearer|basic|token)\s+)?)([^\s,;"']+)/gi;

const maskJsonKv = (m, quote, name, sep, dq, dqEnd, sq, sqEnd) => {
  if (dq !== undefined) return `${quote}${name}${quote}${sep}"***${dqEnd || ''}`;
  if (sq !== undefined) return `${quote}${name}${quote}${sep}'***${sqEnd || ''}`;
  return m;
};
const maskAssign = (m, name, eq, dq, dqEnd, sq, sqEnd, bare) => {
  if (dq !== undefined) return `${name}${eq}"***${dqEnd || ''}`;
  if (sq !== undefined) return `${name}${eq}'***${sqEnd || ''}`;
  if (bare !== undefined) return `${name}${eq}***`;
  return m;
};

// Every secret shape in a text: the known ones by their shape, the nameless ones by the name of the field they sit in.
export const maskKeys = (text) => {
  if (typeof text !== 'string' || !text) return text;
  const shaped = KEYS.reduce((t, re) => t.replace(re, '$1***'), text);
  return shaped
    .replace(JSON_KV, maskJsonKv)
    .replace(ASSIGN, maskAssign)
    .replace(HEADER, (m, prefix) => `${prefix}***`);
};
// The same for a free text (a command line, a log line, a report): a null or a number is left alone.
export const maskSecrets = (text) => (typeof text === 'string' ? maskKeys(text) : text);
// The serialised record: the string values are masked one by one (a "\n" inside a value would hide the start of a key in
// the serialised text), then the whole text is masked again so a field NAMED like a secret ("token": "x") is masked too.
export const maskedJson = (value) => maskKeys(JSON.stringify(value, (_k, v) => (typeof v === 'string' ? maskKeys(v) : v)));
