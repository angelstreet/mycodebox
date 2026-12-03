// Read-side project of a found-bug record. The store (GET /api/bugs) stays the only source: nothing here writes it.
// A record's own `repo` wins. When that is empty, the project is derived the way the server maps a session to a
// checkout (git-info.js project name, cwd-gone.js "<checkout>-<topic>" worktrees, new-session.js Claude worktrees),
// from the endpoint text or the live session's project / cwd. Anything still unnamed is Unassigned.
// Ideas are titles whose first word is "idea" (the ledger has no class field; found-bugs.js uses the "idea:" form).

export const UNASSIGNED = 'Unassigned';

// Same names as found-bugs.js repoName, plus the checkout folder ghosty-sessions and the virtualpytest-internal alias.
const KNOWN = (v) => {
  const t = String(v ?? '').toLowerCase();
  if (!t) return '';
  if (/virtualpytest/.test(t) || /(?:^|[^a-z0-9])vpt(?:[^a-z0-9]|$)/.test(t)) return 'virtualpytest';
  if (/mycodebox|ghosty-sessions|ghosty|dashboard/.test(t)) return 'mycodebox';
  return '';
};

// A folder path -> a known project, or ''. Claude worktrees live under <repo>/.claude/worktrees/<name>;
// a removed worktree is "<checkout>-<topic>" (cwd-gone.js), so the checkout prefix is tried first.
export function projectFromPath(path) {
  let s = String(path || '').trim().replace(/ \(deleted\)$/, '');
  if (!s) return '';
  const wt = /^(.*?)\/\.claude\/worktrees\/[^/]+/.exec(s);
  if (wt) s = wt[1];
  const base = s.split('/').filter(Boolean).pop() || '';
  const named = KNOWN(base);
  if (named) return named;
  const parts = base.split('-');
  for (let k = parts.length - 1; k >= 1; k--) {
    const n = KNOWN(parts.slice(0, k).join('-'));
    if (n) return n;
  }
  return '';
}

// The filer's `repo` field: a known name, else a short token they set (kept as its own project), else ''.
export function projectFromRepo(repo) {
  const t = String(repo ?? '').trim();
  if (!t) return '';
  const known = KNOWN(t) || projectFromPath(t);
  if (known) return known;
  if (!/[/ ]/.test(t) && /^[a-z0-9][a-z0-9._-]{0,48}$/i.test(t)) return t.toLowerCase();
  return '';
}

// Endpoint (or any one field): a known project named in the text, or a path that sits in a known checkout.
export function projectInText(text) {
  const t = String(text || '');
  const known = KNOWN(t);
  if (known) return known;
  const paths = t.match(/(?:~|\/)[^\s'")\]]+/g) || [];
  for (const p of paths) {
    const n = projectFromPath(p);
    if (n) return n;
  }
  return '';
}

// sessions: live session name -> its project or cwd (the status list). Never the session name itself.
export function projectOfBug(bug, sessions = {}) {
  const b = bug && typeof bug === 'object' ? bug : {};
  const filed = projectFromRepo(b.repo);
  if (filed) return filed;
  return projectInText(b.endpoint) || projectFromRepo(b.cwdRepo) || projectFromRepo(sessions[b.session]) || UNASSIGNED;
}

export const isIdea = (b) => /^\s*idea\b/i.test(String(b?.title || ''));
export const isBlocking = (b) => b?.blocking === true || /^(?:y|yes|true|1|blocking)$/i.test(String(b?.blocking ?? ''));

const openRecord = (b) => b && b.title && !b.test && !b.resolved && (!b.state || b.state === 'open');

// bugs: the `bugs` array of GET /api/bugs (already the live records). Ideas are counted apart, so they never
// add to open or blocking. Test reports and resolved rows are left out.
export function groupBugs(bugs, { sessions = {} } = {}) {
  const buckets = new Map();
  const ensure = (name) => {
    if (!buckets.has(name)) buckets.set(name, { project: name, open: 0, blocking: 0, ideas: 0, bugs: [], ideaBugs: [] });
    return buckets.get(name);
  };
  for (const b of bugs || []) {
    if (!openRecord(b)) continue;
    const g = ensure(projectOfBug(b, sessions));
    if (isIdea(b)) { g.ideas += 1; g.ideaBugs.push(b); continue; }
    g.open += 1;
    if (isBlocking(b)) g.blocking += 1;
    g.bugs.push(b);
  }
  const byAt = (a, b) => String(b.at || '').localeCompare(String(a.at || ''));
  for (const g of buckets.values()) {
    g.bugs.sort((a, b) => (isBlocking(b) - isBlocking(a)) || byAt(a, b));
    g.ideaBugs.sort(byAt);
  }
  const projects = [...buckets.values()].sort((a, b) => b.blocking - a.blocking || b.open - a.open || a.project.localeCompare(b.project));
  const totals = projects.reduce((t, g) => ({ open: t.open + g.open, blocking: t.blocking + g.blocking, ideas: t.ideas + g.ideas }), { open: 0, blocking: 0, ideas: 0 });
  return { projects, totals };
}
