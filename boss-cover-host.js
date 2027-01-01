// The host side of Boss cover: a one-shot model question and a queued start, both on a subscription login only.
import { execFile } from 'node:child_process';
import { envFor } from './claude-accounts.js';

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

// -> text, or null when this seat has no one-shot runner here (MiniMax, Codex: the next seat or the local question).
export function createSeatQuestion({ accounts, bin, run = execFile, timeoutMs = 90_000 }) {
  return ({ seat, prompt }) => {
    const account = seatAccount(seat, accounts());
    if (!account) return Promise.resolve(null);
    const args = ['-p', '--model', 'haiku', '--tools', '', '--no-session-persistence', '--disable-slash-commands', '--strict-mcp-config', '--setting-sources', '', '--output-format', 'text'];
    return new Promise((resolve, reject) => {
      const child = run(bin(), args, { env: subscriptionEnv(account), timeout: timeoutMs, maxBuffer: 1 << 20, cwd: '/' },
        (err, stdout) => (err ? reject(new Error(`claude -p failed (${err.code || err.signal || 'error'})`)) : resolve(String(stdout))));
      child.stdin.end(prompt);
    });
  };
}

// One queued item on the chosen seat: cloud by default (launch-route.js), this host when the item gave its reason.
export function createBossDispatch({ accounts, createSession, claim, checkCloudStart, startCloud, checkCodexCloudStart, startCodexCloud, cloudScript, codexScript, exec }) {
  return async ({ item, route, seat, name }) => {
    const provider = seat.split(':')[0];
    const account = provider === 'claude' ? seatAccount(seat, accounts()) : null;
    if (provider === 'claude' && !account) throw new Error(`no login for ${seat}`);
    if (route === 'local') {
      claim(name);
      await createSession({ name, agent: provider, cwd: item.cwd, prompt: item.prompt, ...(account ? { claudeAccount: account.id } : {}) }, { owner: false, bot: 'boss', localReason: item.localReason });
      return {};
    }
    const codex = provider === 'codex';
    const c = (codex ? checkCodexCloudStart : checkCloudStart)({ cwd: item.cwd, prompt: item.prompt, label: name, model: 'sonnet' });
    if (!c.ok) throw new Error(c.error);
    c.bot = 'boss';
    const r = codex ? await startCodexCloud(c, { script: codexScript, run: exec })
      : await startCloud(c, { script: cloudScript, accounts: [account], run: (file, args, o) => exec(file, args, { ...o, env: Object.fromEntries(Object.entries(o.env).filter(([k]) => !METERED_ENV.includes(k))) }) });
    if (!r.ok) throw new Error(r.error);
    return { url: r.url || null };
  };
}
