#!/usr/bin/env node
// The subagent limit (owner 2026-12-15, session-limits.js), called by session-limit-hook.sh before a subagent starts. Counts every
// subagent the conversation started, finished ones and those started by a subagent included (they share the session id).
// spawns/<id> holds `base <n>` (subagents already there when the count began), then `+<call>` per start and `-<call>` per refused one.
// Each call appends its own line before it reads, so subagents started in one message cannot all see the same count.
import { appendFileSync, linkSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { isEntry } from './is-entry.js';

// The subagent transcripts of the conversation; Claude Code's own helpers (compaction, side questions) are not subagents.
function transcripts(transcriptPath, sid) {
  if (!transcriptPath) return 0;
  try {
    return readdirSync(join(dirname(transcriptPath), sid, 'subagents'), { recursive: true })
      .filter((f) => /(?:^|\/)agent-(?!acompact|aside_question|aprompt_suggestion)[^/]*\.jsonl$/.test(String(f))).length;
  } catch { return 0; }
}

// -> null (it may start) | { used, cap }
export function countSpawn({ dir, sid, call, transcriptPath = '' }) {
  let caps = {};
  try { caps = JSON.parse(readFileSync(join(dir, 'caps.json'), 'utf8')); } catch { /* the server has not written it yet: the default */ }
  if (caps.off) return null;
  const cap = caps.sids?.[sid] || caps.subagents || 10;
  const file = join(dir, 'spawns', sid), seen = transcripts(transcriptPath, sid), tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `base ${seen}\n`);
  try { linkSync(tmp, file); } catch (e) { if (e.code !== 'EEXIST') throw e; } finally { rmSync(tmp, { force: true }); }   // the first call wins
  appendFileSync(file, `+${call}\n`);
  const lines = readFileSync(file, 'utf8').split('\n'), refused = new Set(lines.filter((l) => l[0] === '-').map((l) => l.slice(1)));
  const before = lines.slice(0, lines.indexOf(`+${call}`)).filter((l) => l[0] === '+' && !refused.has(l.slice(1))).length;
  const used = Math.max((Number(/^base (\d+)/.exec(lines[0])?.[1]) || 0) + before, seen);
  if (used < cap) return null;
  appendFileSync(file, `-${call}\n`);
  writeFileSync(join(dir, 'want', `${sid}.subagents`), '');
  return { used, cap };
}

if (isEntry(import.meta.url, process.argv[1])) {
  try {
    const h = JSON.parse(readFileSync(0, 'utf8'));
    const dir = join(process.env.GHOSTY_STATE_DIR || join(homedir(), '.local', 'state', 'ghosty'), 'session-limits');
    const r = countSpawn({ dir, sid: h.session_id, call: h.tool_use_id || `${process.pid}-${Date.now()}`, transcriptPath: h.transcript_path });
    if (r) {
      process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason:
        `session-limit (subagents): this session already started ${r.used} subagents and its limit is ${r.cap}. The owner was asked to approve more; every other tool still works. `
        + 'Do the rest yourself, or continue a subagent you already have with SendMessage. Only if the work cannot go on without a new one, end with '
        + `\`STATUS: needs-owner: owner approval to spend more, this session reached its limit of ${r.cap} subagents\`.` } }));
    }
  } catch (e) { process.stderr.write(`session-limit-spawn: ${e.message}\n`); }   // fails open
}
