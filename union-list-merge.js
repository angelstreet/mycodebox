// A marked list of quoted names, one per line (scripts/health-watch.js TMP_PREFIXES). Two branches that add at the same spot
// conflict although both sides belong in the list, so the integration lane merges the marked block as a set. Only that block:
// every line in it must be a plain quoted entry on all sides, and the rest of the file must merge cleanly, else the conflict
// stays the session's. The target opts a file in by carrying the markers.
const START = '// lane:union-list', END = '// lane:union-list-end';
const ENTRY = /^\s*'([^'\\]*)',\s*$/;
const HOLE = '__lane_union_list__';

const nameOf = (line) => ENTRY.exec(line)[1];

// -> { head, block, tail } (the marker lines belong to head and tail), or null: not exactly one well-formed list
export function splitList(text) {
  const lines = String(text).split('\n');
  const at = (m) => lines.flatMap((l, i) => (l.trim() === m ? [i] : []));
  const s = at(START), e = at(END);
  if (s.length !== 1 || e.length !== 1 || e[0] < s[0]) return null;
  // the array's own opening and closing lines sit between the markers
  const a = s[0] + 1, b = e[0] - 1;
  if (!/\[\s*$/.test(lines[a] || '') || !/^\s*\];\s*$/.test(lines[b] || '') || b <= a) return null;
  const block = lines.slice(a + 1, b);
  if (!block.every((l) => ENTRY.test(l))) return null;
  return { head: lines.slice(0, a + 1), block, tail: lines.slice(b) };
}

const unique = (block) => { const seen = new Set(); return block.filter((l) => !seen.has(nameOf(l)) && seen.add(nameOf(l))); };
const join = (head, block, tail) => [...head, ...block, ...tail].join('\n');

// The text with later repeats of a name dropped; null when it carries no well-formed list.
export function dedupeList(text) {
  const p = splitList(text);
  return p ? join(p.head, unique(p.block), p.tail) : null;
}

// merge3(ours, base, theirs) -> the merged text, or null on a conflict. -> the merged file, or null (not ours to resolve).
export async function mergeUnionList(base, ours, theirs, merge3) {
  const [B, O, T] = [base, ours, theirs].map(splitList);
  if (!B || !O || !T) return null;
  const hole = (p) => join(p.head, [HOLE], p.tail);
  const rest = await merge3(hole(O), hole(B), hole(T));
  if (rest == null || rest.split('\n').filter((l) => l === HOLE).length !== 1) return null;
  const names = (p) => new Set(p.block.map(nameOf));
  const inBase = names(B), inTheirs = names(T);
  // ours, less what the branch removed; then the branch's additions, each after the entry it followed there (else on top)
  const out = unique(O.block).filter((l) => !inBase.has(nameOf(l)) || inTheirs.has(nameOf(l)));
  const have = new Set(out.map(nameOf));
  let after = -1;
  for (const l of unique(T.block)) {
    const n = nameOf(l), i = out.findIndex((x) => nameOf(x) === n);
    if (i >= 0) after = i;
    else if (!inBase.has(n) && !have.has(n)) { out.splice(++after, 0, l); have.add(n); }
  }
  return rest.split('\n').flatMap((l) => (l === HOLE ? out : [l])).join('\n');
}
