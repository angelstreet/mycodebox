// Fresh, short judgement sessions for the manager's judgement calls (see manager-rules.js).
// Instead of one long conversation re-read on every wake, each call is a one-shot `claude -p` whose ONLY context is the
// event and the session's facts, each trimmed, with no tools. Pure builders + an injectable runner: no network in tests.
export const MAX_PROMPT_CHARS = 6000;   // the whole prompt; a long conversation is ~100k tokens, this is ~1.5k
const FACT_CHARS = 1200;                // per fact value
const EVENT_CHARS = 800;

// model: Haiku first for the cheap checks; Sonnet where a wrong call costs a bad merge or a wrong design.
// MANAGER_JUDGE_MODEL overrides every kind (e.g. 'haiku' to trial all of them on Haiku first);
// MANAGER_JUDGE_MODEL_<KIND> overrides one kind only (e.g. MANAGER_JUDGE_MODEL_OVER_CAP=sonnet).
export const KIND_SPEC = {
  'ask-route':        { model: 'haiku',  verdicts: ['owner', 'manager'], task: 'Decide who answers this session question: "owner" (a person-only choice, money, credentials, deleting data, publishing) or "manager" (a technical call).' },
  'diff-review':      { model: 'sonnet', verdicts: ['approve', 'reject', 'needs-owner'], task: 'Read the diff summary and decide whether the held merge or deploy may be approved. Reject on a permissions change, secrets, deletions of shared data or tests removed.' },
  'technical-answer': { model: 'sonnet', verdicts: ['answer', 'not-approved', 'needs-owner'], task: 'The session needs a technical answer. Give a short, concrete reply the session can act on.' },
  'done-return':      { model: 'sonnet', verdicts: ['accept', 'send-back'], task: 'The done check passed, but check whether the evidence proves the claim. Send back, naming the missing proof, when it does not.' },
  'design-scope':     { model: 'sonnet', verdicts: ['go', 'no-build-yet', 'needs-owner'], task: 'A design or scope call. Recommend one option; do not list all of them.' },
  // The session is over its context cap (over-cap.js): the judge names the class, the code does the action.
  'over-cap': {
    model: 'opus', verdicts: ['waste', 'guidance', 'handover', 'owner'], factChars: 2500, maxChars: 12000,
    task: 'A session is over its context cap: its last call carried a large context, so every turn re-reads it. Say which class it is now. "waste": it burns tokens without progress (it must save its state and work in short steps). "guidance": it is stuck or drifting (write the ONE concrete instruction it must follow next). "handover": the work must move to a fresh session (too long, too scattered, or in a dead end). "owner": only the owner may decide (money, credentials, customers, publishing, deleting shared data, a person-only choice). The message is what the manager sends to the session: an instruction, not a question; for "owner" it is the question for the owner.',
  },
};

export const modelFor = (kind, env = process.env) => {
  if (!KIND_SPEC[kind]) throw new Error(`unknown judgement kind: ${kind}`);
  const one = String(env[`MANAGER_JUDGE_MODEL_${kind.toUpperCase().replace(/-/g, '_')}`] || '').trim();
  return one || String(env.MANAGER_JUDGE_MODEL || '').trim() || KIND_SPEC[kind].model;
};

const clip = (v, n) => { const s = typeof v === 'string' ? v : JSON.stringify(v); return s.length > n ? `${s.slice(0, n)}…[+${s.length - n}]` : s; };
const pick = (rec) => Object.fromEntries(['kind', 'state', 'session', 'title', 'body', 'priority', 'items'].filter((k) => rec?.[k] != null && rec[k] !== '').map((k) => [k, clip(rec[k], EVENT_CHARS)]));

// -> the full prompt string: instructions + the event + the facts, nothing else.
export function buildPrompt(kind, event = {}, facts = {}) {
  const spec = KIND_SPEC[kind];
  if (!spec) throw new Error(`unknown judgement kind: ${kind}`);
  const factChars = spec.factChars || FACT_CHARS;
  const f = Object.fromEntries(Object.entries(facts || {}).filter(([, v]) => v != null && v !== '').map(([k, v]) => [k, clip(v, factChars)]));
  const p = [
    'You are one independent decision of the ghosty manager. You have no memory of earlier decisions; everything you may use is below.',
    spec.task,
    `Reply with ONE line of JSON only: {"verdict": ${spec.verdicts.map((v) => `"${v}"`).join(' | ')}, "message": "<=60 words, typed to the session when relevant", "reason": "<=25 words"}.`,
    'EVENT:', JSON.stringify(pick(event)),
    'FACTS:', JSON.stringify(f),
  ].join('\n');
  const max = spec.maxChars || MAX_PROMPT_CHARS;
  return p.length > max ? `${p.slice(0, max)}\n[truncated]` : p;
}

// -> { verdict, message, reason } or { error }. Takes the first JSON object of the reply; a verdict outside the kind's list is an error.
export function parseVerdict(kind, reply) {
  const spec = KIND_SPEC[kind];
  const m = /\{[\s\S]*?\}/.exec(String(reply || ''));
  if (!spec || !m) return { error: 'no-json' };
  try {
    const j = JSON.parse(m[0]);
    if (!spec.verdicts.includes(j.verdict)) return { error: `bad-verdict:${String(j.verdict).slice(0, 30)}` };
    return { verdict: j.verdict, message: String(j.message || '').slice(0, 500), reason: String(j.reason || '').slice(0, 200) };
  } catch { return { error: 'bad-json' }; }
}

// The argv of the one-shot call: tool-restricted read-only, same convention as scripts/mm-manager.sh (variadic --disallowedTools last).
// No saved session, no MCP servers, no settings (so no plugin hooks report it as a session): the call is the prompt and nothing else.
export const claudeArgs = (kind, prompt, env = process.env) => ['-p', prompt, '--model', modelFor(kind, env), '--output-format', 'json', '--no-session-persistence', '--strict-mcp-config', '--setting-sources', '', '--disallowedTools', 'Bash,Edit,Write,NotebookEdit,WebFetch,WebSearch,Task'];

// run({ kind, event, facts, exec }) -> { kind, model, promptChars, ...verdict, costUsd? }. exec(args) -> stdout (injected; default none: dry run).
export async function runJudgement({ kind, event, facts, exec = null, env = process.env } = {}) {
  const prompt = buildPrompt(kind, event, facts);
  const base = { kind, model: modelFor(kind, env), promptChars: prompt.length };
  if (!exec) return { ...base, dryRun: true, prompt };
  try {
    const out = await exec(claudeArgs(kind, prompt, env));
    let reply = out, costUsd;
    try { const j = JSON.parse(out); reply = j.result ?? out; costUsd = j.total_cost_usd; } catch { /* plain text */ }
    return { ...base, ...parseVerdict(kind, reply), ...(Number.isFinite(costUsd) ? { costUsd } : {}) };
  } catch (e) { return { ...base, error: String(e.message || e).slice(0, 120) }; }
}
