// Companion mode by voice (owner 2026-12-31): what a spoken line asks the page to do. Pure and unit tested; companion-view.js does it.
// Only a whole command phrase counts: anything else stays an answer, an idea or a message for the session.
export const norm = (t) => String(t || '').toLowerCase().replace(/(\d)\s*[.,]\s*(?=\d)/g, '$1.').replace(/(?!(?<=\d)\.(?=\d))[^\p{L}\p{N}' ]+/gu, ' ').replace(/\s+/g, ' ').trim();

const NUMBERS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10, last: -1 };
export const numberOf = (w) => NUMBERS[w] ?? (/^\d{1,2}(?:st|nd|rd|th)?$/.test(w || '') ? parseInt(w, 10) : null);
const NUM = `(?:\\d{1,2}(?:st|nd|rd|th)?|${Object.keys(NUMBERS).join('|')})`;

const SIMPLE = [
  ['yes', /^(?:yes|yes send|yes send it|send|send it|confirm|yes confirm|ok send)$/],
  ['no', /^(?:no|no thanks|cancel|change|change it|never mind|nevermind|do not send|don't send)$/],
  ['next', /^(?:(?:go to |read )?(?:the )?next(?: one| item| card)?|skip|skip it)$/],
  ['previous', /^(?:(?:go to |read )?(?:the )?previous(?: one| item| card)?)$/],
  ['later', /^(?:later|not now|keep it for later)$/],
  ['again', /^(?:again|repeat|repeat it|replay|replay it|re ?read|re ?read it|say it again|read(?: it| that)? again|read|read it)$/],
  ['clear', /^(?:clear|clear it|got it)$/],
  ['back', /^(?:back|go back|close|close it)$/],
  ['open', /^(?:open|open it|show it|show me)$/],
  ['brainstorm', /^(?:brainstorm|let's brainstorm)$/],
  ['stop', /^(?:stop|stop listening|goodbye)$/],
  ['faster', /^(?:speed up|faster|read faster|speak faster|go faster)$/],
  ['slower', /^(?:speed down|slow down|slower|read slower|speak slower|go slower)$/],
];
const LISTS = [['need', "(?:what )?needs? (?:you|me|u)|questions"], ['run', 'running'], ['done', 'done|results|finished']];
const LIST = LISTS.map(([, re]) => `(?:${re})`).join('|');
const listOf = (w) => LISTS.find(([, re]) => new RegExp(`^(?:${re})$`).test(w))[0];
const READ = '(?:read|select|open|show|play|pick|go to|choose)(?: me)?';
const LISTING = new RegExp(`^(?:(list|show|read|go to|what is|what's)(?: me)?(?: (?:the|all|all the|what is|what's))? )?(${LIST})(?: (?:sessions?|items?|list|ones))?$`);
const IN_LIST = new RegExp(`^(?:${READ} )?(?:the )?(?:(${NUM}) (${LIST})|(${LIST}) (?:number |item )?(${NUM}))(?: (?:one|item|session))?$`);
const ITEM = [new RegExp(`^${READ} (?:the )?(?:number |item |session |card )?(${NUM})(?: (?:one|item|session|card))?$`), new RegExp(`^(?:the )?(${NUM}) (?:item|session|card)$`), new RegExp(`^(?:item|session|card) (?:number )?(${NUM})$`)];
const BARE = new RegExp(`^(?:the )?(?:number )?(${NUM})(?: one)?$`);

// What the speech model writes for these short words when said alone (heard with TinyASR, 2026-12-31).
const heardAs = (t) => t.replace(/^(?:reed|red)\b/, 'read').replace(/^we read(?= it$|$)/, 'reread').replace(/^fl(?:are|air)$/, 'clear').replace(/^re ?blast done$/, 'read last done')
  .replace(/^((?:speed|(?:read|select|open|pick)(?: number| item)?|item|number) )(won|to|too|for)$/, (_, a, w) => a + { won: 'one', to: 'two', too: 'two', for: 'four' }[w]);

const DIGITS = { zero: 0, oh: 0, ...NUMBERS };
function speedValue(t) {
  if (/^\d+(?:\.\d+)?$/.test(t)) return Number(t);
  if (t === 'normal') return 1;
  if (/^(?:one|1) and (?:a |one )?half$/.test(t)) return 1.5;
  const m = /^(\w+)(?: point ((?:\w+ ?)+))?$/.exec(t);
  if (!m) return null;
  const digit = (w) => (/^\d+$/.test(w) ? w : DIGITS[w] >= 0 ? String(DIGITS[w]) : w === 'twenty' ? '2' : w === 'fifty' ? '5' : w === 'seventy' ? '7' : null);
  const parts = [m[1], ...(m[2] || '').trim().split(' ').filter(Boolean)].map(digit);
  return parts.includes(null) ? null : Number(`${parts[0]}.${parts.slice(1).join('') || 0}`);
}

const CREATE = /^\s*(?:please\s+)?(?:(?:create|start|launch|make|add|open)\s+(?:an?\s+)?(?:new\b\s*(?:task|session|one|job)?|task|session|job)|new(?:\s+(?:task|session|job))?)(?=[\s,.:]|$)(?:[\s,.:]+(?:for|in|on)\s+(?:the\s+)?(project\s+)?(.+?))?(?:[\s,.:]+(?:(?:with\s+)?(?:the\s+|a\s+)?prompt|saying|to)\b[\s,.:]*(.+?))?[\s.,]*$/is;

// -> { do, ... } or null. do: a SIMPLE word · list|read {list} · item {n, list?} · session {name, sure} · speed {value} · create {project, text, sure}
// bare: a lone number picks an item (a list is on screen, no question whose choice it could be).
export function parseCommand(heard, { bare = false } = {}) {
  const t = heardAs(norm(heard).replace(/^(?:please|ok|okay) (?=.)|(?<=.) please$/g, ''));
  if (!t) return null;
  const simple = SIMPLE.find(([, re]) => re.test(t));
  if (simple) return { do: simple[0] };
  let m = /^(?:(?:set )?(?:the )?speed(?: to| at)? (.+)|(normal) speed)$/.exec(t);
  if (m) { const value = speedValue((m[1] || m[2]).replace(/ ?(?:x|times)$/, '')); return value ? { do: 'speed', value } : null; }
  if (t === 'list') return { do: 'list' };
  if ((m = LISTING.exec(t))) return { do: m[1] === 'list' ? 'list' : 'read', list: listOf(m[2]) };
  if ((m = IN_LIST.exec(t))) {
    const list = listOf(m[2] || m[3]), n = numberOf(m[1] || m[4]);
    return { do: 'item', list, n: n === -1 && list === 'done' ? 1 : n };   // Done is newest first: "last done" is the top one
  }
  for (const re of ITEM) if ((m = re.exec(t))) return { do: 'item', n: numberOf(m[1]) };
  if (bare && (m = BARE.exec(t))) return { do: 'item', n: numberOf(m[1]) };
  if ((m = CREATE.exec(String(heard || '')))) return { do: 'create', project: m[2] || '', text: m[3] || '', sure: !!(m[1] || m[3] || !m[2]) };
  if ((m = new RegExp(`^(?:${READ} )?(?:the )?session (?:called |named )?(.+)$`).exec(t))) return { do: 'session', name: m[1], sure: true };
  if ((m = new RegExp(`^${READ} (?:the )?(.+?)(?: session)?$`).exec(t))) return { do: 'session', name: m[1], sure: / session$/.test(t) };
  return null;
}

function distance(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}
// The name the words mean: the same letters, else every word in it, else (fuzzy) the closest one when it is clearly the closest. -> index or -1
export function matchName(names, spoken, { fuzzy = true } = {}) {
  const words = norm(spoken).split(' ').filter(Boolean), flat = words.join('');
  if (!flat) return -1;
  const flats = names.map((n) => norm(n).replace(/ /g, ''));
  const exact = flats.indexOf(flat);
  if (exact >= 0) return exact;
  const all = names.findIndex((n) => { const have = norm(n).split(' '); return words.every((w) => have.includes(w)); });
  if (all >= 0 || !fuzzy) return all;
  const ranked = flats.map((f, i) => [distance(flat, f) / Math.max(flat.length, f.length, 1), i]).sort((a, b) => a[0] - b[0]);
  return ranked.length && ranked[0][0] <= 0.3 && (ranked.length < 2 || ranked[1][0] - ranked[0][0] >= 0.05) ? ranked[0][1] : -1;
}

// A command with its session or project looked up in the page's data: session adds { list, row }, create sets project to a known one or null.
// A name that is not known is no command, unless the words were clearly one ("session ...", "with prompt ...").
export function understand(heard, data, opts) {
  const c = parseCommand(heard, opts);
  if (c?.do === 'session') {
    const all = ['need', 'run', 'done', 'later'].flatMap((list) => (data?.[list] || []).map((row) => ({ list, row })));
    const hit = all[matchName(all.map((x) => x.row.name), c.name, { fuzzy: c.sure })];
    return hit ? { ...c, ...hit } : c.sure ? c : null;
  }
  if (c?.do === 'create' && c.project) {
    const names = data?.projects || [], project = names[matchName(names, c.project)] || null;
    return project || c.sure ? { ...c, asked: c.project, project } : null;
  }
  return c;
}

export const READ_MAX = 5, LIST_MAX = 10;
// list: numbered names; read: each with its line. Capped, since a long reading cannot be talked over.
export function listSpeech(rows = [], full = false) {
  if (!rows.length) return 'Nothing.';
  const max = full ? READ_MAX : LIST_MAX;
  const parts = rows.slice(0, max).map((r, i) => `${i + 1}, ${r.name}.${full ? ` ${String(r.say).replace(/([^.?!…])$/, '$1.')}` : ''}`);
  if (rows.length > max) parts.push(`${rows.length - max} more.`);
  return parts.join(' ');
}
