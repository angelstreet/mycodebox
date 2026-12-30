// Pure helpers for the dashboard "New session" dialog (owner 2026-11-12: two clicks, model picker, prompt box, no tmp projects).
import { sep } from 'node:path';
import { OPENCODE_MODELS, resolveOpencodeModel } from './opencode-config.js';
export { OPENCODE_MODELS };

// A project the picker offers: a repo or worktree under $HOME, not a throwaway one. Test fixtures (~/tmp-tests/...), scratchpads
// (/tmp/...), lane worktrees (~/.local/state/...) and anything else in a hidden or tmp* folder are left out.
// ~/integration-lane holds the lane's own checkouts, never on a branch: the owner picked its "mycodebox" and the cloud start failed (2026-12-01).
// Also not projects (owner 2026-12-30): ~/bot-work (the bots' own checkouts), ~/esp (chip SDKs), the MiniMax test repo. A typed path still works.
const NOT_PROJECTS = new Set(['integration-lane', 'bot-work', 'esp', 'rg-minimax-test', 'rg-minimax-test-fix']);
export function pickableProject(path, home) {
  const p = String(path || '');
  if (!home || p === home) return false;
  if (!p.startsWith(home + sep)) return false;
  const parts = p.slice(home.length + 1).split(sep);
  if (NOT_PROJECTS.has(parts[0])) return false;
  return !parts.some((s) => s.startsWith('.') || /^te?mp(?:$|[-_.])/i.test(s));
}

const MODEL_RE = /^[\w.\-[\]/]{1,64}$/;
export const CLAUDE_MODELS = ['opus', 'sonnet', 'haiku', 'fable'];
export const MINIMAX_MODELS = ['MiniMax-M3', 'MiniMax-M4', 'DeepSeek-Flash'];   // M4 added 2026-12-05 (owner); M3 stays first and is the default, so picking M3 starts M3. M3.1-Flash removed (owner 2026-12-17). DeepSeek-Flash is V4.1 Flash 1214 on the MiniMax plan (2026-12-16)
export const OPENROUTER_FREE_MODELS = ['google/gemma-4-26b-a4b-it:free', 'google/gemma-4-31b-it:free', 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free', 'nvidia/nemotron-3.5-embed-8b:free'];
export const OPENROUTER_PAID_MODELS = ['deepseek/deepseek-v4.1-flash-1214', 'z-ai/glm-5.3-flash', 'moonshotai/kimi-k2.6'];   // the older deepseek/deepseek-v4.1-flash is gone (owner 2026-12-17): the 1214 model is the one we offer
export const OPENROUTER_MODELS = [...OPENROUTER_FREE_MODELS, ...OPENROUTER_PAID_MODELS];
// Preselected until the owner picks another one (owner 2026-11-12); at most 5 models per provider.
export const DEFAULT_MODELS = { claude: 'sonnet', codex: 'gpt-6.1-sol', minimax: 'MiniMax-M3', opencode: OPENCODE_MODELS[0], openrouter: 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free' };   // answers with tools; the Gemma ones are often rate-limited upstream, the Perplexity one was withdrawn (2026-12-03)
export const MAX_MODELS = 5;
const CODEX_VERIFIED_MODELS = ['gpt-6.1-sol', 'gpt-6-luna']; // always offered: newer listed models must not push luna out (2026-12-03)

// Codex models as the CLI lists them (~/.codex/models_cache.json, visibility "list"), the configured default first.
export function codexModels(cache, configToml = '') {
  const list = [...CODEX_VERIFIED_MODELS, ...(Array.isArray(cache) ? cache : cache?.models || [])
    .filter((m) => m && (m.visibility == null || m.visibility === 'list'))
    .map((m) => m.slug || m.id).filter((s) => typeof s === 'string' && MODEL_RE.test(s))];
  const conf = /^\s*model\s*=\s*"([^"]+)"/m.exec(configToml)?.[1];
  const def = list.includes(DEFAULT_MODELS.codex) ? DEFAULT_MODELS.codex : (conf && MODEL_RE.test(conf) ? conf : list[0]);
  const out = [...new Set([...(def ? [def] : []), ...list])].slice(0, MAX_MODELS);
  return { models: out, default: out[0] || null };
}

// The model a NEW session starts with: the chosen one, else the Claude default (Sonnet, owner 2026-11-28), passed explicitly because
// /model in any session rewrites the shared Claude Code default. An AGENT_CMD_CLAUDE override wins verbatim: nothing is added to it.
// Never used on resume: a conversation keeps its own model.
export function startModel(agent, model, override) {
  if (model) return model;
  if (agent === 'opencode' || agent === 'openrouter') return override === undefined ? DEFAULT_MODELS[agent] : null;
  return agent === 'claude' && override === undefined ? DEFAULT_MODELS.claude : null;
}

const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

// The agent command line with the chosen model and, when given, the first prompt read from a file (so no quoting of the text
// itself reaches the shell). An invalid model is refused rather than dropped.
// Mac sessions report the basename of their git toplevel; for a Claude worktree (<repo>/.claude/worktrees/<name>) that is the
// worktree's name, which made a sidebar group per task. The repo folder is the project.
export function projectFromCwd(cwd) {
  const m = /^(.*?)\/\.claude\/worktrees\/[^/]+/.exec(String(cwd || ''));
  return m ? m[1].split('/').filter(Boolean).pop() || null : null;
}

export function launchArgs(agent, { model, promptFile } = {}) {
  // OpenCode takes its first message and the folder differently, and only a listed model of the Go plan: the key could buy others.
  if (agent === 'opencode') {
    const resolved = resolveOpencodeModel(model);
    if (model && !resolved) throw Object.assign(new Error('invalid model: OpenCode takes only the listed models'), { status: 400 });
    return `${resolved ? ` -m ${q(resolved)}` : ''}${promptFile ? ` --prompt "$(cat ${q(promptFile)})"` : ''}`;
  }
  if (agent === 'openrouter') {
    if (model && !OPENROUTER_MODELS.includes(model)) throw Object.assign(new Error('invalid model: OpenRouter takes only the listed free models'), { status: 400 });
    return `${model ? ` -m ${q(model)}` : ''}${promptFile ? ` --prompt "$(cat ${q(promptFile)})"` : ''}`;
  }
  if (model != null && model !== '' && !MODEL_RE.test(model)) throw Object.assign(new Error('invalid model'), { status: 400 });
  let extra = '';
  if (model) {
    if (agent === 'claude') extra += ` --model ${q(model)}`;
    else if (agent === 'codex') extra += ` -m ${q(model)}`;
    else if (agent === 'minimax') extra += ` -m ${q(model.includes('/') ? model : `minimax/${model}`)}`;
  }
  if (promptFile && agent !== 'bash') extra += ` "$(cat ${q(promptFile)})"`;
  return extra;
}

// A session name from the first prompt (owner 2026-11-23: leave the name empty and the prompt names the session, as Claude does).
// aiNamePrompt is the one-shot question for a small model; cleanAiName keeps only a usable first line of its answer (a hook may
// append more lines); nameFromWords is the offline fallback: the first meaningful words, kebab-case.
const STOP = new Set('a an the and or but of to in on at for with from by is are was be been it its this that these those i we you me my our can could should would will need needs want wants please make makes so then than as if not no do does did have has had just also into about over under new add use using get set let lets how what when where which who why there their them they he she his her one some any each every more most very much many'.split(' '));
export const NAME_MAX = 28;
export const aiNamePrompt = (prompt) => `Give a short name for a coding session that will work on the request between the markers. Do NOT do the request. Reply with ONLY a lowercase kebab-case name of 2 to 4 words, max ${NAME_MAX} characters.\n<request>\n${String(prompt || '').slice(0, 1500)}\n</request>`;
const kebab = (words) => { let out = ''; for (const w of words) { const n = out ? `${out}-${w}` : w; if (n.length > NAME_MAX) break; out = n; } return out; };
export function cleanAiName(text) {
  const line = String(text || '').split('\n').map((l) => l.trim()).find(Boolean) || '';
  const s = line.replace(/^["'`*#\s]+|["'`*.\s]+$/g, '').toLowerCase();
  if (!/^[a-z0-9]+(?:-[a-z0-9]+){0,5}$/.test(s) || s.length < 3 || s.length > 40) return '';   // a sentence or a refusal is not a name
  return kebab(s.split('-')) ;
}
export function nameFromWords(prompt) {
  const words = String(prompt || '').replace(/@\S+/g, ' ').replace(/https?:\/\/\S+/g, ' ').toLowerCase().match(/[a-z][a-z0-9]{2,}(?:-[a-z0-9]+)*/g) || [];
  const keep = [];
  for (const w of words) { if (!STOP.has(w) && !keep.includes(w)) keep.push(w); if (keep.length === 4) break; }
  return kebab(keep);
}
