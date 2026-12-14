// Three-way merge of a release note (docs/release_note/README.md) for the integration lane.
// Every session adds entries at the top of "## Unreleased > ### <section>", and main's stamping moves Unreleased entries
// into a "## build N" section, so a plain line union duplicates promoted entries or touches a shipped section (the
// "release note: ## build N differs from what tag carries" returns of 2026-11-10). Here the target's file is kept as is
// and only the entries the branch added or rewrote under "## Unreleased" are re-applied, by section (a repeat: same bug id, or same title for a TASK).
// -> { ok: true, text, added } | { ok: false, error }   (null when a stage has no "## Unreleased": the caller falls back)
// { flat: true } (docs/RELEASE-NOTES.md of mycodebox, owner 2026-11-26): one list under Unreleased, entries cite the same TASK ids, so
// they are matched by their full text only, and anything but whole new entries from the branch is an error.

const UNRELEASED = /^##\s+Unreleased\s*$/i;
const isH2 = (l) => /^##\s/.test(l) && !/^###/.test(l);

// { head: lines before Unreleased, un: lines of the Unreleased block, rest: lines from the next "## " on }
function split(text) {
  const lines = String(text).split('\n');
  const a = lines.findIndex((l) => UNRELEASED.test(l));
  if (a < 0) return null;
  let b = lines.findIndex((l, i) => i > a && isH2(l));
  if (b < 0) b = lines.length;
  return { head: lines.slice(0, a), un: lines.slice(a, b), rest: lines.slice(b) };
}

// Unreleased block -> sections [{ title, at (line index of the heading, -1 for text before any), entries: [{ lines, text }] }]
function sections(un) {
  const out = [{ title: '', at: 0, entries: [] }];
  let cur = null;
  un.forEach((l, i) => {
    if (/^###\s/.test(l)) { out.push({ title: l.replace(/^###\s+/, '').trim(), at: i, entries: [] }); cur = null; return; }
    const s = out.at(-1);
    if (/^-\s/.test(l)) { cur = { lines: [l] }; s.entries.push(cur); }
    else if (cur && l.trim() && /^\s/.test(l)) cur.lines.push(l);   // an indented continuation belongs to the entry
    else cur = null;
  });
  for (const s of out) for (const e of s.entries) e.text = e.lines.join('\n');
  return out;
}

// the ids an entry cites: its first line's BUG-/TASK- numbers, or none
const ids = (e) => [...new Set(e.lines[0].match(/\b(?:BUG|TASK)-\d+\b/g) || [])].sort();
const allIds = (lines) => new Set(lines.join('\n').match(/\b(?:BUG|TASK)-\d+\b/g) || []);

// A TASK has many entries (2026-11-28: a dozen TASK-263 entries under Unreleased, so every further one was dropped without a
// word): an entry citing a TASK is a repeat only when its title is already there. A BUG-only entry is still one per bug.
const titleOf = (line) => /\*\*(.+?)\*\*/.exec(line)?.[1] ?? line.trim();
const manyPerId = (k) => k.some((i) => i.startsWith('TASK-'));

// what is left of the branch's block once its new entries are taken out must be the base's, blank lines aside
const solid = (lines) => lines.filter((l) => l.trim()).join('\n');

function mergeFlat(B, O, T) {
  const no = (why) => ({ ok: false, error: `${why}; merge the target yourself` });   // only for text above Unreleased
  if (T.head.join('\n') !== B.head.join('\n') && T.head.join('\n') !== O.head.join('\n')) return no('the branch edits the release-note text above "## Unreleased"');
  const texts = (s) => new Set(sections(s.un).flatMap((x) => x.entries.map((e) => e.text)));
  const base = texts(B), have = texts(O);
  const mine = sections(T.un).flatMap((x) => x.entries).filter((e) => !base.has(e.text));
  const left = [...T.un];
  for (const e of mine) {
    const at = left.findIndex((_, i) => e.lines.every((l, j) => left[i + j] === l));
    if (at >= 0) left.splice(at, e.lines.length);
  }
  // Not a whole new entry (an edit, a removal, a move, a stray line): main's entries are kept as they are and only the branch's new whole
  // entries are added (owner 2026-12-03: three returns "does more than add entries" cost each session a manual merge; an edited entry now
  // lands as a new entry beside main's, and the rest of the branch's edit is dropped, named in `ignored`).
  let ignored = null;
  if (solid(left) !== solid(B.un)) ignored = left.find((l) => l.trim() && !B.un.includes(l)) || B.un.find((l) => l.trim() && !left.includes(l)) || '';
  const add = [...new Map(mine.filter((e) => !have.has(e.text)).map((e) => [e.text, e])).values()];
  let at = 1;
  while (at < O.un.length && !O.un[at].trim()) at++;
  const un = [O.un[0], '', ...add.flatMap((e) => [...e.lines, '']), ...O.un.slice(at)];
  if (un.at(-1) !== '') un.push('');
  return { ok: true, text: [...O.head, ...(add.length ? un : O.un), ...O.rest].join('\n'), added: add.length, ...(ignored !== null ? { ignored: ignored.slice(0, 90) } : {}) };
}

export function mergeReleaseNote(base, ours, theirs, { flat = false } = {}) {
  const B = split(base), O = split(ours), T = split(theirs);
  if (!B || !O || !T) return flat ? { ok: false, error: 'a side of the release note has no "## Unreleased" heading; merge the target yourself' } : null;
  // the branch may not edit a shipped section (anything below Unreleased) nor the head: main's are kept byte for byte
  const rb = B.rest.join('\n'), rt = T.rest.join('\n'), ro = O.rest.join('\n');
  if (rt !== rb && rt !== ro) {
    const had = new Set(B.rest);
    const changed = [...new Set(T.rest.filter((l) => !had.has(l)))].filter((l) => l.trim()).slice(0, 3).map((l) => l.slice(0, 90));
    return { ok: false, error: `the branch edits a shipped release-note section (below "## Unreleased"): ${changed.map((l) => JSON.stringify(l)).join('; ') || 'lines removed'}; keep main's shipped sections` };
  }
  if (flat) return mergeFlat(B, O, T);
  const baseTexts = new Set(sections(B.un).flatMap((s) => s.entries.map((e) => e.text)));
  const shipped = allIds(O.rest);
  const oursSec = sections(O.un);
  const have = new Set(oursSec.flatMap((s) => s.entries.map((e) => e.text)));
  const haveIds = new Set(oursSec.flatMap((s) => s.entries.map((e) => ids(e).join(','))).filter(Boolean));
  const titles = new Set([...O.un, ...O.rest].filter((l) => /^-\s/.test(l)).map(titleOf));
  // An entry the branch edited (VPT: "one feature = one entry", a later round rewrites it): same title, the base text gone from the
  // branch. It replaces that entry when main left it as the base had it (2026-12-14: such an edit was dropped without a word).
  const theirEntries = sections(T.un).flatMap((s) => s.entries);
  const theirTexts = new Set(theirEntries.map((e) => e.text));
  const rewritten = new Map(sections(B.un).flatMap((s) => s.entries)
    .filter((e) => !theirTexts.has(e.text) && have.has(e.text)).map((e) => [titleOf(e.lines[0]), e]));
  const un = [...O.un];
  let edited = 0;
  const plan = [];   // { title, entry }
  for (const s of sections(T.un)) for (const e of s.entries) {
    if (baseTexts.has(e.text) || have.has(e.text)) continue;          // not the branch's own addition, or already there
    const old = rewritten.get(titleOf(e.lines[0]));
    if (old) {
      const at = un.findIndex((_, i) => old.lines.every((l, j) => un[i + j] === l));
      un.splice(at, old.lines.length, ...e.lines);
      rewritten.delete(titleOf(e.lines[0]));
      edited++;
      continue;
    }
    const k = ids(e);
    if (manyPerId(k)) { if (titles.has(titleOf(e.lines[0]))) continue; }
    else if (k.length && (haveIds.has(k.join(',')) || k.every((i) => shipped.has(i)))) continue;   // same bug already in Unreleased, or already shipped by main
    plan.push({ title: s.title, entry: e });
  }
  const byTitle = new Map();
  for (const p of plan) byTitle.set(p.title, [...(byTitle.get(p.title) || []), p.entry]);
  // insert at the top of each section (below its heading, blank lines kept above main's first entry); unknown sections go last
  const secs = sections(un);
  const inserts = [];
  const extra = [];
  for (const [title, list] of byTitle) {
    const sec = secs.find((s) => s.title === title && title);
    const lines = list.flatMap((e) => e.lines);
    if (sec) {
      let at = sec.at + 1;
      if (at < un.length && !un[at].trim()) at++;   // below the blank line the heading has
      inserts.push({ at, lines });
    } else extra.push(...(title ? ['', `### ${title}`, ''] : []), ...lines);
  }
  inserts.sort((x, y) => y.at - x.at).forEach((x) => un.splice(x.at, 0, ...x.lines));
  if (extra.length) {
    let end = un.length;
    while (end > 0 && !un[end - 1].trim()) end--;
    un.splice(end, 0, ...extra);
  }
  const text = [...O.head, ...un, ...O.rest].join('\n');
  return { ok: true, text, added: plan.length + edited };
}
