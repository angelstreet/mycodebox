// Where the owner put things: the order of the sessions, which are pinned, and the named groups. One small JSON file
// (<state dir>/layout.json) so a refresh or another device shows the same list.
//   { order: [session…], pins: [session…], botPins: [bot id…], groups: { session: groupName }, groupNames: [groupName…], groupOrder: [groupName…], collapsed: [sectionKey…], hidden: [session…], groupBy: ''|'project', favDirs: [path…], renames: { session: shownName } }
// favDirs: the starred projects of the New session picker. botPins: the pinned bots (TASK-280), their own group on top.
// groupBy 'project' = the list also sections itself by repo (manual groups still win).
// groupOrder: the order of the group sections in the list (the owner sorts them with the arrows on the header).
// renames: the names the owner typed over a session's own; a PUT carries only the changed entries (an empty name removes one).
// Section keys: "pin" or "g:<groupName>". Unknown sessions are kept (a session may be down for a while).
import { promises as fs } from 'node:fs';
import { dirname } from 'node:path';

const MAX_NAMES = 500, MAX_LEN = 80, MAX_PATH = 500;
const str = (x) => (typeof x === 'string' ? x.trim().slice(0, MAX_LEN) : '');
const uniq = (arr) => [...new Set(arr)];

export function normalizeLayout(x) {
  const list = (v) => (Array.isArray(v) ? uniq(v.map(str).filter(Boolean)).slice(0, MAX_NAMES) : []);
  // whole paths: cutting one at MAX_LEN would match no project
  const paths = (v) => (Array.isArray(v) ? uniq(v.filter((p) => typeof p === 'string' && p.startsWith('/') && p.length <= MAX_PATH)).slice(0, MAX_NAMES) : []);
  const groups = {};
  if (x && typeof x.groups === 'object' && x.groups && !Array.isArray(x.groups)) {
    for (const [k, v] of Object.entries(x.groups).slice(0, MAX_NAMES)) { const g = str(v), n = str(k); if (n && g) groups[n] = g; }
  }
  const renames = x && typeof x.renames === 'object' && x.renames && !Array.isArray(x.renames)
    ? Object.fromEntries(Object.entries(x.renames).map(([k, v]) => [str(k), str(v)]).filter(([n, v]) => n && v).slice(-MAX_NAMES)) : {};
  const groupNames = uniq([...list(x?.groupNames), ...Object.values(groups)]);
  const groupOrder = list(x?.groupOrder);
  return { order: list(x?.order), pins: list(x?.pins), botPins: list(x?.botPins), groups, groupNames, groupOrder, collapsed: list(x?.collapsed), hidden: list(x?.hidden), groupBy: x?.groupBy === 'project' ? 'project' : '', favDirs: paths(x?.favDirs), renames };
}

export function createLayoutStore({ file }) {
  let cur = normalizeLayout(null), loaded = false, writing = Promise.resolve();
  async function load() {
    if (loaded) return cur;
    try { cur = normalizeLayout(JSON.parse(await fs.readFile(file, 'utf8'))); } catch { cur = normalizeLayout(null); }
    loaded = true;
    return cur;
  }
  async function get() { return load(); }
  // a PUT may carry only some keys; the others keep their value
  async function set(patch) {
    await load();
    const p = patch && typeof patch === 'object' ? patch : {};
    cur = normalizeLayout({ ...cur, ...p, renames: { ...cur.renames, ...p.renames } });   // entry by entry: one browser never drops another's names
    const snap = JSON.stringify(cur, null, 2);
    writing = writing.then(async () => {
      await fs.mkdir(dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      await fs.writeFile(tmp, snap);
      try { await fs.copyFile(file, `${file}.bak`); } catch { /* first write */ }   // one step back, in case a bad PUT wipes it
      await fs.rename(tmp, file);
    }).catch(() => {});
    await writing;
    return cur;
  }
  return { get, set };
}
