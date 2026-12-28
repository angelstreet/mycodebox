// Grok Bot right panel (Phase 1 + 2): the pure rules behind GET/POST /api/bots/:id/panel and the panel fields of
// POST /api/bots/:id/sync. No I/O here: payload validation for routines / needsYou / goals, the project goal parsers
// (docs/GOALS.md and docs/goals/GOAL-*.md) and the bot-scoring row mapping. bots-service.js owns the files.
import { projectName } from './public/project-names.js';

export const PANEL_FIELDS = ['routines', 'needsYou', 'goals'];
export const MAX_PANEL_ITEMS = 50;
export const NEEDS_KINDS = ['approval', 'question', 'review', 'input'];

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const clip = (s, max) => String(s).replace(/\s+/g, ' ').trim().slice(0, max);

function only(o, allowed, where) {
  for (const k of Object.keys(o)) if (!allowed.includes(k)) throw new Error(`${where}: unknown field "${k}"`);
}
function reqStr(v, where, max) {
  if (typeof v !== 'string' || !v.trim()) throw new Error(`${where}: required, a non-empty string`);
  if (v.length > max) throw new Error(`${where}: at most ${max} characters`);
  return v.trim();
}
function optStr(v, where, max) {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string') throw new Error(`${where}: must be a string`);
  if (v.length > max) throw new Error(`${where}: at most ${max} characters`);
  return v.trim() || null;
}
function optBool(v, where, fallback) {
  if (v === undefined) return fallback;
  if (typeof v !== 'boolean') throw new Error(`${where}: must be true or false`);
  return v;
}
function list(v, where) {
  if (!Array.isArray(v)) throw new Error(`${where}: must be an array`);
  if (v.length > MAX_PANEL_ITEMS) throw new Error(`${where}: at most ${MAX_PANEL_ITEMS} items`);
  return v;
}

// routines[]: [{ name, schedule?, trigger?, enabled?, note?, nextRun? }]
export function normalizeRoutines(v) {
  return list(v, 'routines').map((r, i) => {
    const w = `routines.${i}`;
    if (!isObj(r)) throw new Error(`${w}: must be an object`);
    only(r, ['name', 'schedule', 'trigger', 'enabled', 'note', 'nextRun'], w);
    return {
      name: reqStr(r.name, `${w}.name`, 120),
      schedule: optStr(r.schedule, `${w}.schedule`, 120),
      trigger: optStr(r.trigger, `${w}.trigger`, 120),
      enabled: optBool(r.enabled, `${w}.enabled`, true),
      note: optStr(r.note, `${w}.note`, 500),
      nextRun: optStr(r.nextRun, `${w}.nextRun`, 80),
    };
  });
}

// needsYou[]: [{ title (or prompt), kind?, detail?, since? }]
export function normalizeNeedsYou(v) {
  return list(v, 'needsYou').map((n, i) => {
    const w = `needsYou.${i}`;
    if (!isObj(n)) throw new Error(`${w}: must be an object`);
    only(n, ['title', 'prompt', 'kind', 'detail', 'since'], w);
    const kind = n.kind === undefined ? 'input' : n.kind;
    if (typeof kind !== 'string' || !NEEDS_KINDS.includes(kind)) throw new Error(`${w}.kind: one of ${NEEDS_KINDS.join(', ')}`);
    return {
      title: reqStr(n.title !== undefined ? n.title : n.prompt, `${w}.title`, 200),
      kind,
      detail: optStr(n.detail, `${w}.detail`, 1000),
      since: optStr(n.since, `${w}.since`, 80),
    };
  });
}

// goals[]: a string shorthand or { title, status?, done?, note? }
export function normalizeGoals(v) {
  return list(v, 'goals').map((g, i) => {
    const w = `goals.${i}`;
    if (typeof g === 'string') return { title: reqStr(g, w, 200), status: null, done: false, note: null };
    if (!isObj(g)) throw new Error(`${w}: must be a string or an object`);
    only(g, ['title', 'status', 'done', 'note'], w);
    return {
      title: reqStr(g.title, `${w}.title`, 200),
      status: optStr(g.status, `${w}.status`, 60),
      done: optBool(g.done, `${w}.done`, false),
      note: optStr(g.note, `${w}.note`, 300),
    };
  });
}

// -> {ok, fields:{routines?, needsYou?, goals?}} | {ok:false, error}. `requireAny`: POST /panel needs one field and no
// unknown top-level flag; /sync also carries messages/threadId/title, so it only validates the panel fields it finds.
export function validatePanelPayload(body, { requireAny = false } = {}) {
  if (!isObj(body)) return { ok: false, error: 'body must be a JSON object' };
  try {
    if (requireAny) {
      const extra = Object.keys(body).filter((k) => !PANEL_FIELDS.includes(k));
      if (extra.length) return { ok: false, error: `panel: unknown field "${extra[0]}"` };
    }
    const fields = {};
    if (body.routines !== undefined) fields.routines = normalizeRoutines(body.routines);
    if (body.needsYou !== undefined) fields.needsYou = normalizeNeedsYou(body.needsYou);
    if (body.goals !== undefined) fields.goals = normalizeGoals(body.goals);
    if (requireAny && !Object.keys(fields).length) return { ok: false, error: `panel: give at least one of ${PANEL_FIELDS.join(', ')}` };
    return { ok: true, fields };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

// An empty stored panel (no panel.json yet).
export const emptyPanel = () => ({ version: 1, routines: [], needsYou: [], goals: [], updatedAt: null });
export function normalizeStoredPanel(raw) {
  if (!isObj(raw)) return emptyPanel();
  return {
    version: 1,
    routines: Array.isArray(raw.routines) ? raw.routines : [],
    needsYou: Array.isArray(raw.needsYou) ? raw.needsYou : [],
    goals: Array.isArray(raw.goals) ? raw.goals : [],
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : null,
  };
}

// ---- project goals on disk ----

const SKIP_GOAL_HEADINGS = /^(product goals|the owner'?s words|existing goals|checks|how to read|status|goals|notes?)$/i;
const cleanMd = (s) => String(s || '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/\*\*|__|`/g, '').replace(/\s+/g, ' ').trim();
const statusOfLine = (line) => {
  const s = /^\s*(?:\*\*)?Status(?:\*\*)?:?\s*(.+?)\s*$/i.exec(line);
  if (s) return clip(cleanMd(s[1]), 80) || null;
  const t = /^\|\s*\d*\s*\|?\s*[^|]*\|\s*Status\s*\|\s*(.+?)\s*\|?$/i.exec(line);
  return t ? clip(cleanMd(t[1]), 80) || null : null;
};
const META_LINE = /^(?:\*\*)?(?:status|arbitrator|owner|date|updated)(?:\*\*)?\s*:/i;
// The first prose paragraph of a goal (tooltip / expandable detail): markdown headings, tables, status/arbitrator metadata
// and the rest of the file are skipped; a blank line ends the paragraph. Quotes (>) are read as their text.
function firstParagraph(lines) {
  const para = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) { if (para.length) break; continue; }
    if (META_LINE.test(line) || /^#{1,6}\s/.test(line) || /^\|/.test(line) || /^---+$/.test(line)) {
      if (para.length) break;
      continue;
    }
    const text = cleanMd(line.replace(/^\s*>\s?/, ''));
    if (text) para.push(text);
  }
  return para.length ? clip(para.join(' '), 400) : null;
}

// docs/GOALS.md: markdown level-2 headings (`## G0. ...`, `## Goal ...`, `## ...`). When some headings carry an id
// (G0, G1, GOAL-3, Goal 2), only those are goals; otherwise every level-2 heading except generic section names.
// -> [{ id, title, status }]
export function parseGoalsMarkdown(text, { limit = MAX_PANEL_ITEMS } = {}) {
  const lines = String(text || '').split(/\r?\n/);
  const heads = [];
  let cur = null;
  let preamble = false;
  for (const line of lines) {
    const h = /^(#{2,3})\s+(.+?)\s*#*\s*$/.exec(line);
    if (h) {
      if (h[1] === '##') {
        if (cur) heads.push(cur);
        const raw = h[2].trim();
        const m = /^(?:GOAL[- ]?)?([A-Za-z]?\d+)[.):\-]?\s+(.+)$/i.exec(raw);
        cur = { id: m ? m[1] : null, title: raw, status: null, raw, lines: [] };
        preamble = true;
      } else {
        preamble = false;
      }
      continue;
    }
    if (!cur) continue;
    if (!cur.status) { const st = statusOfLine(line); if (st) cur.status = st; }
    if (preamble) cur.lines.push(line);
  }
  if (cur) heads.push(cur);
  const identified = heads.filter((g) => g.id);
  const picked = identified.length ? identified : heads.filter((g) => !SKIP_GOAL_HEADINGS.test(g.title));
  const seen = new Set();
  const out = [];
  for (const g of picked) {
    let title = g.title;
    if (g.id) {
      const m = /^(?:GOAL[- ]?)?[A-Za-z]?\d+[.):\-]?\s*(.+)$/i.exec(g.title);
      if (m && m[1]) title = m[1].trim();
    }
    const key = `${(g.id || '').toLowerCase()}|${title.toLowerCase()}`;
    if (!title || seen.has(key)) continue;
    seen.add(key);
    out.push({ id: g.id ? `G${g.id}`.replace(/^GG/i, 'G') : null, title: clip(title, 200), status: g.status || null, description: firstParagraph(g.lines) });
    if (out.length >= limit) break;
  }
  return out;
}

// docs/goals/GOAL-*.md: the first `# ` heading is the title; a frontmatter `status:` or `**Status:**` line is kept; the
// first prose paragraph before the first subheading is the description.
export function parseGoalFile(id, text) {
  const lines = String(text || '').split(/\r?\n/);
  let title = '';
  let status = null;
  let front = false;
  let body = false;
  const pre = [];
  const rawId = String(id || '');
  const code = (/(?:^|[-_])(GOAL[-_ ]?\d+[A-Za-z]?)/i.exec(rawId) || [])[1];
  const prefixes = [rawId, code].filter(Boolean).map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (i === 0 && line.trim() === '---') { front = true; continue; }
    if (front) {
      if (line.trim() === '---') { front = false; continue; }
      const s = /^\s*status:\s*(.+?)\s*$/i.exec(line);
      if (s) status = clip(cleanMd(s[1].replace(/^["']|["']$/g, '')), 80) || null;
      continue;
    }
    if (!title) {
      const h = /^#\s+(.+?)\s*#*\s*$/.exec(line);
      if (h) {
        const raw = h[1].trim();
        let t = raw;
        for (const p of prefixes) {
          const m = new RegExp(`^${p}[\\s:–—-]+(.+)$`, 'i').exec(raw);
          if (m) { t = m[1].trim(); break; }
        }
        title = t;
        continue;
      }
    }
    if (!status) { const st = statusOfLine(line); if (st) status = st; }
    if (!title) continue;
    if (body || /^#{1,6}\s/.test(line.trim())) { body = true; continue; }
    pre.push(line);
  }
  return { id: rawId, title: clip(title || rawId, 200), status, description: firstParagraph(pre) };
}

// A bot's mapped row in GET /api/bot-scoring: grokbot-<project> -> that project's bot row, else its `project`.
export function scoreRowOf(view, bot) {
  const rows = Array.isArray(view?.bots) ? view.bots : [];
  if (!rows.length || !bot) return null;
  const norm = (s) => String(s || '').toLowerCase().replace(/\(grok bot\)/g, '').replace(/[^a-z0-9]+/g, '');
  const keys = [];
  const id = String(bot.id || '');
  const m = /^grokbot-(.+)$/i.exec(id);
  if (m) keys.push(m[1]);
  if (bot.project) keys.push(projectName(bot.project));
  keys.push(projectName(id));
  const want = keys.map(norm).filter(Boolean);
  return rows.find((r) => want.includes(norm(r?.id)) || want.includes(norm(r?.name))) || null;
}
