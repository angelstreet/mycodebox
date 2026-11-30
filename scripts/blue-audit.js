#!/usr/bin/env node
// How many prompts the owner did not type still show owner-blue in the reader (owner 2026-11-30: "it is not me who sent it").
// Reads the Claude session files of the last --days days and counts the user prompts the reader would show blue (aiSenderOf null)
// although another program typed them: their text was typed with raw tmux by another session's Bash tool (found in any session file),
// or was sent through the dashboard by an AI actor (stalls.jsonl). Prints counts only, never message text.
//   node scripts/blue-audit.js [--days 3] [--sig <path to prompt-sig.js>] [--log <stalls.jsonl>] [--examples]
//   --live <url>: what a running dashboard shows instead: each live session's reader text (GET /api/transcript/<s>) matched with its own
//   sender list (GET /api/senders/<s>), as the reader does. Use the deployed checkout's prompt-sig.js with --sig.
import { readdirSync, statSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { pathToFileURL } from 'node:url';

const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const days = Number(arg('--days', 3)), since = Date.now() - days * 86400e3;
const sigFile = arg('--sig', new URL('../public/prompt-sig.js', import.meta.url).pathname);
const log = arg('--log', join(process.env.GHOSTY_STATE_DIR || join(homedir(), '.local/state/ghosty'), 'stalls.jsonl'));
const { aiSenderOf, promptSig } = await import(pathToFileURL(sigFile).href);

const roots = [join(homedir(), '.claude', 'projects')];
try { for (const a of readdirSync(join(homedir(), '.claude-accounts'))) roots.push(join(homedir(), '.claude-accounts', a, 'projects')); } catch { /* none */ }
const files = [];
for (const r of roots) {
  let dirs = []; try { dirs = readdirSync(r); } catch { continue; }
  for (const d of dirs) { let fs = []; try { fs = readdirSync(join(r, d)); } catch { continue; }
    for (const f of fs) if (f.endsWith('.jsonl')) { const p = join(r, d, f); try { if (statSync(p).mtimeMs >= since) files.push(p); } catch { /* gone */ } } }
}
const strip = (s) => String(s).replace(/<(system-reminder|task-notification|cross-session-message)[^>]*>[\s\S]*?<\/\1>/g, '').replace(/<(command-[a-z-]+|local-command-[a-z-]+)>[\s\S]*?<\/\1>/g, '').trim();
const textOf = (c) => typeof c === 'string' ? c : Array.isArray(c) ? c.filter((b) => b.type === 'text').map((b) => b.text).join('\n') : '';
// the text a Bash command typed with raw tmux: send-keys -l "..." / set-buffer "..."
const RAW = /tmux\s+(?:-\S+\s+\S+\s+)*(?:send-keys|set-buffer|load-buffer)\b[^\n]*?\s(?:-l\s+(?:--\s+)?)?(["'])((?:\\.|(?!\1)[\s\S]){8,}?)\1/g;
const raw = new Set(), ai = [];
const prompts = [];
for (const f of files) {
  for (const line of readFileSync(f, 'utf8').split('\n')) {
    if (!line.includes('"type":"user"') && !line.includes('"type":"assistant"')) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    if (o.isSidechain || o.isMeta || o.isCompactSummary) continue;
    if (o.type === 'assistant') {
      for (const b of Array.isArray(o.message?.content) ? o.message.content : []) {
        const cmd = b.type === 'tool_use' && b.name === 'Bash' ? String(b.input?.command || '') : '';
        if (!/send-keys|set-buffer/.test(cmd)) continue;
        for (const m of cmd.matchAll(RAW)) { const s = promptSig(m[2].replace(/\\(["'\\$`])/g, '$1')); if (s.length >= 16) raw.add(s); }
      }
    } else {
      if ((Date.parse(o.timestamp) || 0) < since) continue;
      const t = strip(textOf(o.message?.content));
      if (t && !t.startsWith('[Request interrupted')) prompts.push({ t, file: f });
    }
  }
}
if (existsSync(log)) for (const line of readFileSync(log, 'utf8').split('\n')) {
  if (!line.includes('"type":"send"') || !line.includes('"text"')) continue;
  try { const o = JSON.parse(line); if (o.by && o.by !== 'owner' && typeof o.text === 'string') ai.push({ sig: promptSig(o.text), by: o.by }); } catch { /* cut */ }
}
const aiList = ai.filter((x) => x.sig.length >= 8);
const live = arg('--live', '');
if (live) {
  const get = async (u) => (await fetch(live + u)).json();
  const { sessions } = await get('/api/sessions');
  let n = 0, shown = 0, bad = 0;
  const badBy = {};
  for (const { name } of sessions) {
    const [r, sd] = await Promise.all([get(`/api/transcript/${encodeURIComponent(name)}`).catch(() => ({})), get(`/api/senders/${encodeURIComponent(name)}`).catch(() => ({}))]);
    // the reader's prompt paragraphs: consecutive "> " lines
    const paras = []; let cur = null;
    for (const l of String(r.text || '').split('\n')) { if (/^> /.test(l) || l === '>') { (cur ||= []).push(l.slice(2)); } else if (cur) { paras.push(cur.join(' ')); cur = null; } }
    if (cur) paras.push(cur.join(' '));
    for (const t of paras) {
      n++;
      if (aiSenderOf(t, sd.ai || [])) continue;
      shown++;
      const s = promptSig(t);
      if (s.length >= 16 && [...raw].some((x) => s.startsWith(x) || x.startsWith(s))) { bad++; badBy[name] = (badBy[name] || 0) + 1; }
    }
  }
  console.log(JSON.stringify({ live, sessions: sessions.length, prompts: n, shownBlue: shown, notOwnerStillBlue: bad, bySession: badBy, sig: sigFile }));
} else {
  let blue = 0, notOwnerBlue = 0, rawTotal = 0;
  const ex = [];
  for (const p of prompts) {
    const s = promptSig(p.t), byRaw = s.length >= 16 && [...raw].some((r) => s.startsWith(r) || r.startsWith(s));
    if (byRaw) rawTotal++;
    if (aiSenderOf(p.t, aiList)) continue;
    blue++;
    if (byRaw) { notOwnerBlue++; ex.push(s.slice(0, 30)); }
  }
  console.log(JSON.stringify({ days, files: files.length, prompts: prompts.length, shownBlue: blue, typedRawByAnotherSession: rawTotal, notOwnerStillBlue: notOwnerBlue, sig: sigFile }));
  if (process.argv.includes('--examples')) for (const e of ex.slice(0, 40)) console.log('  ', e);
}
