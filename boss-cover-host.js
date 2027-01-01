// The host side of Boss cover: a one-shot model question and a queued start, both on a subscription login only.
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { envFor } from './claude-accounts.js';
import { DEFAULT_MODELS } from './new-session.js';
import { gatewayCommand, seatRefusal } from './unified-launch.js';
import { seatModelExact } from './unified-seats.js';

export const M3_MODEL = 'MiniMax-M3[1m]';
const MINIMAX_SEAT = 'minimax:main';
const MINIMAX_EXECUTORS = ['anthropic-compatible-login', 'anthropic-compatible-key'];
const MINIMAX_HOST_RE = /(^|\.)minimaxi?\.(io|com|chat)$/;
const isM3 = (m) => String(m).replace(/^minimax\//, '').replace(/\[1m\]$/, '') === 'MiniMax-M3';
const shellQuote = (v) => `'${String(v).replaceAll("'", "'\\''")}'`;

// The unified seat minimax:main, only when it can run M3 on the MiniMax subscription itself: anything else (turned off, no
// login, metered, another endpoint, M3 not listed) is a reason to try the next seat, never another MiniMax model.
export function minimaxSeat(registry) {
  const why = registry ? seatRefusal(registry, MINIMAX_SEAT) : 'no seat registry';
  if (why) return { reason: why };
  const seat = registry.seats.find((s) => s.id === MINIMAX_SEAT);
  let host = '';
  try { const u = new URL(seat.baseUrl); if (u.protocol === 'https:') host = u.hostname; } catch { /* no usable URL */ }
  if (seat.provider !== 'minimax' || seat.billing !== 'subscription' || !MINIMAX_EXECUTORS.includes(seat.executor) || !MINIMAX_HOST_RE.test(host)) return { reason: `seat ${MINIMAX_SEAT} is not the MiniMax subscription` };
  const model = seatModelExact(seat, M3_MODEL);
  return model && isM3(model) ? { seat, model } : { reason: `seat ${MINIMAX_SEAT} does not list MiniMax M3` };
}

// Anything that would move a Claude call from the plan login to a metered API.
const METERED_ENV = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX'];

export function subscriptionEnv(account, base = process.env) {
  const env = envFor(account, base);
  for (const k of METERED_ENV) delete env[k];
  return env;
}

// The login of a claude seat. A team seat without its own config dir would fall back to the default login: refused.
export function seatAccount(seat, accounts) {
  const m = /^claude:([a-z0-9_-]+)$/.exec(String(seat));
  if (!m) return null;
  const a = (accounts || []).find((x) => x.id === m[1]);
  if (m[1] === 'default') return a || { id: 'default', configDir: null };
  return a?.configDir ? a : null;
}

// No Claude login, API key or other provider's settings in the MiniMax child: gatewayCommand sets the ANTHROPIC_* it needs.
export function minimaxEnv(base = process.env) {
  return Object.fromEntries(Object.entries(base).filter(([k]) => !/^(ANTHROPIC_|CLAUDE_CODE_)|^(CLAUDE_CONFIG_DIR|GHOSTY_CLAUDE_ACCOUNT)$/.test(k)));
}

const ONE_SHOT = ['-p', '--tools', '', '--no-session-persistence', '--disable-slash-commands', '--strict-mcp-config', '--setting-sources', '', '--output-format', 'json'];

export const stripThink = (s) => String(s).replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/<think>[\s\S]*$/i, '').replace(/^[\s\S]*<\/think>/i, '').trim();

// `claude -p --output-format json` -> { text, model, models }. `model` is the one that wrote the most, as Claude Code reports it.
export function parseClaudeJson(stdout) {
  let j = null;
  try { j = JSON.parse(String(stdout).trim()); } catch { throw new Error('claude -p answered no JSON'); }
  if (!j || j.is_error || typeof j.result !== 'string') throw new Error('claude -p answered an error');
  const used = Object.entries(j.modelUsage || {}).sort((a, b) => (b[1]?.outputTokens || 0) - (a[1]?.outputTokens || 0));
  return { text: stripThink(j.result), model: used[0]?.[0] || null, models: used.map(([m]) => m) };
}

function oneShot(run, file, args, options, prompt) {
  return new Promise((resolve, reject) => {
    const child = run(file, args, { maxBuffer: 1 << 20, cwd: '/', ...options },
      (err, stdout) => (err ? reject(new Error(`claude -p failed (${err.code || err.signal || 'error'})`)) : resolve(String(stdout))));
    child.stdin.end(prompt);
  });
}

// -> { text, model }, or null when this seat cannot be asked (not ready, or Codex: no one-shot runner). MiniMax M3 is started
// by the same builder as a minimax:main session, with a private throwaway config dir: no Claude login is there to fall back on.
export function createSeatQuestion({ accounts, bin, registry = () => null, stateDir = null, run = execFile, timeoutMs = 90_000, home, read, stat, base = process.env }) {
  async function minimax(prompt) {
    const ready = minimaxSeat(registry());
    if (!ready.seat) return null;
    const dir = mkdtempSync(join(tmpdir(), 'boss-m3-'));
    try {
      const built = gatewayCommand({ seat: ready.seat, name: 'boss-cover', model: ready.model, stateDir: dir, keyStateDir: stateDir,
        claudeCommand: `env -u CLAUDE_CODE_OAUTH_TOKEN CLAUDE_CONFIG_DIR=${shellQuote(dir)} ${shellQuote(bin())}`,
        extraArgs: ` ${ONE_SHOT.map(shellQuote).join(' ')}`, ...(home ? { home } : {}), ...(read ? { read } : {}), ...(stat ? { stat } : {}) });
      if (!isM3(built.model)) return null;
      const out = parseClaudeJson(await oneShot(run, '/bin/sh', ['-c', `exec ${built.cmd}`], { env: minimaxEnv(base), timeout: timeoutMs * 2 }, prompt));
      if (!out.models.every(isM3)) throw new Error('the MiniMax seat answered with another model than M3');
      return { text: out.text, model: out.model || built.model };
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
  return async ({ seat, prompt }) => {
    if (seat === 'minimax') return minimax(prompt);
    const account = seatAccount(seat, accounts());
    if (!account) return null;
    const out = parseClaudeJson(await oneShot(run, bin(), ['--model', 'haiku', ...ONE_SHOT], { env: subscriptionEnv(account, base), timeout: timeoutMs }, prompt));
    return { text: out.text, model: out.model || 'haiku' };
  };
}

// One queued item on the chosen seat: cloud by default (launch-route.js), this host when the item gave its reason.
export function createBossDispatch({ accounts, createSession, claim, checkCloudStart, startCloud, checkCodexCloudStart, startCodexCloud, cloudScript, codexScript, exec }) {
  return async ({ item, route, seat, name, model = null }) => {
    const provider = seat.split(':')[0];
    const account = provider === 'claude' ? seatAccount(seat, accounts()) : null;
    if (provider === 'claude' && !account) throw new Error(`no login for ${seat}`);
    if (route === 'local') {
      claim(name);
      const chosen = model || (provider === 'minimax' ? M3_MODEL : provider === 'claude' ? DEFAULT_MODELS.claude : null);
      const r = await createSession({ name, agent: provider, cwd: item.cwd, prompt: item.prompt, ...(chosen ? { model: chosen } : {}), ...(account ? { claudeAccount: account.id } : {}) }, { owner: false, bot: 'boss', localReason: item.localReason });
      return { model: r?.model || chosen || 'codex default' };
    }
    const codex = provider === 'codex';
    const c = (codex ? checkCodexCloudStart : checkCloudStart)({ cwd: item.cwd, prompt: item.prompt, label: name, model: 'sonnet' });
    if (!c.ok) throw new Error(c.error);
    c.bot = 'boss';
    const r = codex ? await startCodexCloud(c, { script: codexScript, run: exec })
      : await startCloud(c, { script: cloudScript, accounts: [account], run: (file, args, o) => exec(file, args, { ...o, env: Object.fromEntries(Object.entries(o.env).filter(([k]) => !METERED_ENV.includes(k))) }) });
    if (!r.ok) throw new Error(r.error);
    return { url: r.url || null, model: codex ? 'codex default' : c.model || 'sonnet' };
  };
}
