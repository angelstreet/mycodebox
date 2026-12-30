// cloudFirst from session data: the share of a bot's sessions since `from` that ran in the cloud.
// Local = session history instances, cloud = lines of <state>/cloud-sessions.jsonl. The owner's own starts never count.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export function readCloudStarts(stateDir) {
  let text = '';
  try { text = readFileSync(join(stateDir, 'cloud-sessions.jsonl'), 'utf8'); } catch { return []; }
  const out = [];
  for (const line of text.split('\n')) {
    if (!line) continue;
    try { const r = JSON.parse(line); if (r && typeof r === 'object') out.push(r); } catch { /* torn line */ }
  }
  return out;
}

// match = bot-scoring.js matchBot (passed in: bot-scoring imports this file) -> { <bot>: { cloud, total, pct } }
export function cloudShare({ instances = [], cloudStarts = [], from = 0, match }) {
  const seen = new Map();   // bot -> { local: Set(name), cloud: Set(id) }
  const of = (bot) => seen.get(bot) || seen.set(bot, { local: new Set(), cloud: new Set() }).get(bot);
  for (const i of instances) {
    if (!(Number(i?.start) >= from)) continue;
    const bot = i.bot || (i.started_by === 'dashboard' ? null : match(i.name, i.cwd));   // older records carry no bot
    if (bot && bot !== 'owner') of(bot).local.add(i.name);
  }
  for (const c of cloudStarts) {
    if (!(Date.parse(c?.at) >= from)) continue;
    const bot = c.bot || (c.by === 'dialog' ? null : match(c.by, c.label, c.repo));
    if (bot && bot !== 'owner') of(bot).cloud.add(c.id || c.url || c.at);
  }
  const out = {};
  for (const [bot, s] of seen) {
    const cloud = s.cloud.size, total = cloud + s.local.size;
    out[bot] = { cloud, total, pct: Math.round((cloud / total) * 100) };
  }
  return out;
}
