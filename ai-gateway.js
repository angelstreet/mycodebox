// Vercel AI Gateway prepaid seat: credit reading, eligibility and safe key-file helpers.
// The key lives in <stateDir>/secrets/vercel-ai-gateway.env (AI_GATEWAY_API_KEY=..., mode 0600).
// It is read only at runtime and never logged, printed, copied into a launch command or committed.
import { readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const AI_GATEWAY_SEAT = 'ai-gateway';
export const AI_GATEWAY_BASE_URL = 'https://ai-gateway.vercel.sh/claude-code';
export const AI_GATEWAY_CREDITS_URL = 'https://ai-gateway.vercel.sh/v1/credits';
export const AI_GATEWAY_KEY_FILE = 'vercel-ai-gateway.env';
export const AI_GATEWAY_KEY_NAME = 'AI_GATEWAY_API_KEY';
export const AI_GATEWAY_CREDIT_TTL_MS = 5 * 60e3;   // live credit reading cached a few minutes
export const AI_GATEWAY_STALE_MS = 15 * 60e3;       // older than this: excluded
export const AI_GATEWAY_MIN_REMAINING = 0.25;       // safety margin in credits: must be strictly above
// Two separate pools on the same gateway account: the Token Pass (pass model first) and the prepaid balance
// (Sonnet 5.6, for reviewer/complex runs or once the pass is exhausted). Each pool has its own safety margin and stop.
export const AI_GATEWAY_PASS_MODEL = 'deepseek/deepseek-v4.1-flash';
export const AI_GATEWAY_MODEL = 'anthropic/claude-sonnet-5.6';
export const AI_GATEWAY_BALANCE_MODELS = Object.freeze([AI_GATEWAY_MODEL, 'anthropic/claude-sonnet-5.5', 'anthropic/claude-sonnet-4.6']);
export const AI_GATEWAY_MODELS = Object.freeze([AI_GATEWAY_PASS_MODEL, ...AI_GATEWAY_BALANCE_MODELS]);
export const AI_GATEWAY_TIMEOUT_MS = 5000;

// Path of the private env file that holds the gateway key (the value is never read here).
export function gatewayKeyFile({ stateDir = null, home = homedir() } = {}) {
  const dir = stateDir || process.env.GHOSTY_STATE_DIR || join(home, '.local', 'state', 'ghosty');
  return join(dir, 'secrets', AI_GATEWAY_KEY_FILE);
}

function privateFile(file, { stat = statSync } = {}) {
  try {
    const st = stat(file);
    return st.isFile() && st.size > 0 && (st.mode & 0o077) === 0;
  } catch {
    return false;
  }
}

// Presence only: a private, non-empty key file exists. Does not read the key.
export function gatewayKeyPresent(opts = {}) {
  return privateFile(gatewayKeyFile(opts), opts);
}

// Parse AI_GATEWAY_API_KEY from an env-file text. Returns '' when absent; never includes the value in errors.
export function parseGatewayKeyEnv(text) {
  const line = String(text || '').split(/\r?\n/).map((l) => l.trim()).find((l) => l && !l.startsWith('#') && new RegExp(`^(?:export\\s+)?${AI_GATEWAY_KEY_NAME}\\s*=`).test(l));
  if (!line) return '';
  let value = line.replace(new RegExp(`^(?:export\\s+)?${AI_GATEWAY_KEY_NAME}\\s*=\\s*`), '').trim();
  if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) {
    value = value.slice(1, -1);
  }
  return value.trim();
}

// Resolve the key at runtime: the service env if already loaded, else the private key file.
// Returns { key, error }; the key value is never logged or put in error strings.
export function readGatewayKey({ stateDir = null, home = homedir(), env = process.env, stat = statSync, read = readFileSync } = {}) {
  const fromEnv = String(env?.[AI_GATEWAY_KEY_NAME] || '').trim();
  if (fromEnv) return { key: fromEnv, error: null };
  const file = gatewayKeyFile({ stateDir, home });
  try {
    const st = stat(file);
    if (!st.isFile()) return { key: null, error: 'AI Gateway key file is not a file' };
    if (st.size <= 0) return { key: null, error: 'AI Gateway key file is empty' };
    if ((st.mode & 0o077) !== 0) return { key: null, error: 'AI Gateway key file is not private (mode 600 required)' };
    const key = parseGatewayKeyEnv(read(file, 'utf8'));
    if (!key) return { key: null, error: `AI Gateway key file has no ${AI_GATEWAY_KEY_NAME}` };
    return { key, error: null };
  } catch (e) {
    if (e && e.code === 'ENOENT') return { key: null, error: null };
    return { key: null, error: 'AI Gateway key file could not be read' };
  }
}

function numOrNull(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function truthyFlag(v) {
  if (v === true) return true;
  if (typeof v === 'number') return Number.isFinite(v) && v > 0;
  if (typeof v === 'string') return !!v && !/^(false|0|no|none|null|off)$/i.test(v.trim());
  return false;
}

// An explicit pay-as-you-go / overage signal anywhere the gateway reports it.
function overageFlagged(raw, pass) {
  const names = ['overage', 'overage_enabled', 'overage_used', 'pay_as_you_go', 'pay_as_you_go_used', 'payg', 'payg_enabled', 'payg_used'];
  return names.some((n) => truthyFlag(raw?.[n]) || truthyFlag(pass?.[n]))
    || truthyFlag(raw?.usage?.overage) || truthyFlag(raw?.usage?.pay_as_you_go);
}

// Parse GET /v1/credits. Throws a generic error (no payload echoed) when the shape is unusable.
export function parseGatewayCredits(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('credit response is not an object');
  const pass = raw.token_pass;
  if (!pass || typeof pass !== 'object' || Array.isArray(pass)) throw new Error('credit response has no token pass');
  const granted = numOrNull(pass.granted);
  const remaining = numOrNull(pass.remaining);
  if (granted === null || remaining === null) throw new Error('credit response has invalid pass amounts');
  const resetsMs = Date.parse(pass.resets_at);
  if (!Number.isFinite(resetsMs)) throw new Error('credit response has no pass reset time');
  const balance = numOrNull(raw.balance);
  const totalUsed = numOrNull(raw.total_used);
  // The Token Pass 5-hour window (limit is a dollar credit amount, e.g. 1 = 20% of a $5 monthly pass).
  const win = pass.window && typeof pass.window === 'object' && !Array.isArray(pass.window) ? pass.window : null;
  const windowLimit = numOrNull(win?.limit);
  const windowUsed = numOrNull(win?.used);
  const windowResetsAt = typeof win?.resets_at === 'string' && win.resets_at ? win.resets_at : null;
  const windowResetsMs = windowResetsAt ? Date.parse(windowResetsAt) : null;
  const parsed = {
    granted,
    remaining,
    resetsAt: pass.resets_at,
    resetsMs,
    window: {
      limit: windowLimit,
      used: windowUsed,
      resetsAt: windowResetsAt,
      resetsMs: Number.isFinite(windowResetsMs) ? windowResetsMs : null,
    },
    balance,
    totalUsed,
    overageFlag: overageFlagged(raw, pass),
  };
  parsed.overage = gatewayOverage(parsed);
  return parsed;
}

// Why the gateway account is spending past the prepaid credit, or null when it is not.
// Only the balance pool signals overage: /v1/credits total_used also includes Token Pass spend, so it rises during
// pass-only runs while the balance is untouched. The balance pool starts at the same granted amount as the pass;
// balance spend (granted - balance) beyond that prepaid balance credit is pay-as-you-go.
export function gatewayOverage(c) {
  if (!c || typeof c !== 'object') return null;
  if (c.overageFlag === true) return 'pay-as-you-go / overage is enabled on the gateway account';
  if (Number.isFinite(c.granted) && Number.isFinite(c.balance)) {
    const balanceSpend = c.granted - c.balance;
    if (balanceSpend > c.granted + 1e-9) {
      return 'balance spend exceeds the prepaid balance credit (negative balance, pay-as-you-go spend)';
    }
  }
  if (Number.isFinite(c.balance) && c.balance < 0) return 'gateway balance is negative';
  if (Number.isFinite(c.remaining) && c.remaining < 0) return 'pass remaining credit is negative';
  return null;
}

// Turn a credit reading into the Discovery budget seat row. Returns null when the gateway is not configured.
// `credit` is either the reader result or a synthetic test reading:
//   { configured, ok, at, error, granted, remaining, resetsAt, resetsMs, window, balance, totalUsed, overageFlag }
// The two pools are tracked separately (`pools.pass` and `pools.balance`): each has its own 0.25 safety margin and hard
// stop. The seat is eligible while either pool can serve a run; overage and a failed/stale read exclude both, and the
// pass pool also stops at token_pass.resets_at expiry (the balance pool has no expiry reading). The top-level
// `remaining` and `granted` are the combined totals of both pools for display; they never affect eligibility or routing.
export function aiGatewayStatus(credit, { now = Date.now(), margin = AI_GATEWAY_MIN_REMAINING, staleMs = AI_GATEWAY_STALE_MS } = {}) {
  if (!credit || credit.configured === false) return null;
  const balance = Number.isFinite(credit.balance) ? credit.balance : null;
  const passRemaining = Number.isFinite(credit.remaining) ? credit.remaining : null;
  const granted = Number.isFinite(credit.granted) ? credit.granted : null;
  const resetsAt = credit.resetsAt || null;
  const resetsMs = Number.isFinite(credit.resetsMs) ? credit.resetsMs : Date.parse(resetsAt || '');
  const win = credit.window && typeof credit.window === 'object' ? credit.window : null;
  const windowLimit = numOrNull(win?.limit);
  const windowUsed = numOrNull(win?.used);
  const windowResetsAt = win?.resetsAt || win?.resets_at || null;
  const windowResetsMs = Number.isFinite(win?.resetsMs) ? win.resetsMs : Date.parse(windowResetsAt || '');
  const passPool = {
    pool: 'pass', model: AI_GATEWAY_PASS_MODEL, remaining: passRemaining, granted, margin,
    eligible: false, fresh: false, why: null, resetsAt,
    ...(windowLimit !== null || windowUsed !== null
      ? { window: { limit: windowLimit, used: windowUsed, resetsAt: windowResetsAt || null, exhausted: false } }
      : {}),
  };
  const balancePool = {
    pool: 'balance', model: AI_GATEWAY_MODEL, remaining: balance, granted, margin,
    eligible: false, fresh: false, why: null, resetsAt,
  };
  // Combined totals across both pools (both start at the same granted amount): pass + balance remaining and
  // 2 * granted. Display only: each pool keeps its own hard stop and routing stays per pool.
  const combinedRemaining = passRemaining !== null && balance !== null
    ? Math.round((passRemaining + balance) * 1e6) / 1e6
    : null;
  const combinedGranted = granted !== null ? Math.round(granted * 2 * 1e6) / 1e6 : null;
  const row = {
    seat: AI_GATEWAY_SEAT,
    kind: 'prepaid',
    eligible: false,
    fresh: false,
    readOk: credit.ok === true,
    remaining: combinedRemaining,
    granted: combinedGranted,
    resetsAt,
    why: null,
    pool: null,
    model: null,
    pools: { pass: passPool, balance: balancePool },
  };
  if (balance !== null) row.balance = balance;
  if (Number.isFinite(credit.totalUsed)) row.totalUsed = credit.totalUsed;
  if (passRemaining !== null) row.passRemaining = passRemaining;
  const failBoth = (why) => {
    passPool.why = why;
    balancePool.why = why;
    row.why = why;
    return row;
  };
  if (credit.ok !== true) return failBoth(credit.error ? String(credit.error) : 'credit read failed');
  const at = Number.isFinite(credit.at) ? credit.at : (Date.parse(credit.at || '') || null);
  if (!Number.isFinite(at)) return failBoth('no credit reading time');
  if ((now - at) >= staleMs) return failBoth(`credit reading older than ${Math.max(1, Math.round(staleMs / 60000))} min`);
  row.fresh = true;
  passPool.fresh = true;
  balancePool.fresh = true;
  const overage = credit.overage || gatewayOverage(credit);
  if (overage) return failBoth(overage);

  // Token Pass pool: unexpired at token_pass.resets_at, remaining above the safety margin, and inside the 5-hour
  // window when the window reports usage. The balance pool has no expiry reading of its own: a pass past resets_at
  // falls back to the balance.
  if (!Number.isFinite(resetsMs)) passPool.why = 'no credit expiry reading';
  else if (now >= resetsMs) passPool.why = `prepaid credit expired at ${new Date(resetsMs).toISOString()}`;
  else if (passRemaining === null) passPool.why = 'no token pass remaining reading';
  else if (!(passRemaining > margin)) passPool.why = `remaining ${passRemaining} is not above the ${margin} credit safety margin`;
  else {
    const windowExhausted = windowLimit !== null && windowUsed !== null && windowLimit > 0 && windowUsed >= windowLimit
      && !(Number.isFinite(windowResetsMs) && now >= windowResetsMs);
    if (passPool.window) passPool.window.exhausted = windowExhausted;
    if (windowExhausted) passPool.why = `token pass 5-hour window exhausted (used ${windowUsed} of ${windowLimit})`;
    else passPool.eligible = true;
  }
  // AI Gateway balance pool: remaining above its own safety margin.
  if (balance === null) balancePool.why = 'no gateway credit balance reading';
  else if (!(balance > margin)) balancePool.why = `remaining ${balance} is not above the ${margin} credit safety margin`;
  else balancePool.eligible = true;

  row.eligible = passPool.eligible || balancePool.eligible;
  if (row.eligible) {
    row.pool = passPool.eligible ? 'pass' : 'balance';
    row.model = row.pool === 'pass' ? AI_GATEWAY_PASS_MODEL : AI_GATEWAY_MODEL;
  } else {
    row.why = passPool.why === balancePool.why
      ? passPool.why
      : `pass: ${passPool.why || 'unavailable'}; balance: ${balancePool.why || 'unavailable'}`;
  }
  return row;
}

// Choose which pool and model a gateway launch should use.
// - default: the Token Pass model (deepseek/deepseek-v4.1-flash) while the pass pool can serve a run.
// - automatic fallback: when the pass is exhausted (<= 0.25 remaining, expired, or 5-hour window exhausted) or the pass
//   is ineligible, use Sonnet 5.6 on the balance at medium effort while the balance pool can serve a run.
// - reviewer/complex runs (`complex: true`) or an explicit Sonnet model always take the balance pool at medium effort.
// - an unreadable/failed reading still launches the default pass model (the seat already refuses without a key).
export function gatewayRoute({ credit, now = Date.now(), complex = false, model = null, margin = AI_GATEWAY_MIN_REMAINING, staleMs = AI_GATEWAY_STALE_MS } = {}) {
  const status = aiGatewayStatus(credit, { now, margin, staleMs });
  const asked = String(model || '').trim();
  const balanceAsked = complex === true || (!!asked && AI_GATEWAY_BALANCE_MODELS.includes(asked));
  const verified = !!status && status.readOk === true && status.fresh === true;
  const pass = status?.pools?.pass || null;
  const balance = status?.pools?.balance || null;
  if (balanceAsked) {
    const chosen = AI_GATEWAY_BALANCE_MODELS.includes(asked) ? asked : AI_GATEWAY_MODEL;
    if (!verified) return { ok: true, pool: 'balance', model: chosen, effort: 'medium', unverified: true };
    if (!balance.eligible) return { ok: false, error: `AI Gateway balance pool unavailable: ${balance.why || 'excluded'}` };
    return { ok: true, pool: 'balance', model: chosen, effort: 'medium' };
  }
  if (!verified) return { ok: true, pool: 'pass', model: AI_GATEWAY_PASS_MODEL, effort: null, unverified: true };
  if (pass.eligible) return { ok: true, pool: 'pass', model: AI_GATEWAY_PASS_MODEL, effort: null };
  if (balance.eligible) return { ok: true, pool: 'balance', model: AI_GATEWAY_MODEL, effort: 'medium', fallback: true };
  return { ok: false, error: `AI Gateway has no usable pool (pass: ${pass.why || 'excluded'}; balance: ${balance.why || 'excluded'})` };
}

// Live credit reader with a short cache. Never throws and never logs the key or the response body.
export function createAiGatewayCreditReader({
  stateDir = null,
  home = homedir(),
  env = process.env,
  fetchImpl = globalThis.fetch,
  now = Date.now,
  ttlMs = AI_GATEWAY_CREDIT_TTL_MS,
  url = AI_GATEWAY_CREDITS_URL,
  timeoutMs = AI_GATEWAY_TIMEOUT_MS,
  getKey = null,
} = {}) {
  let cache = null;
  let inflight = null;
  const resolveKey = () => (typeof getKey === 'function' ? getKey() : readGatewayKey({ stateDir, home, env }));

  async function fetchReading() {
    const resolved = resolveKey();
    if (resolved && resolved.error) return { configured: true, ok: false, at: null, error: resolved.error };
    const key = typeof resolved === 'string' ? resolved : resolved?.key;
    if (!key) return { configured: false, ok: false, at: null, error: 'no AI Gateway key configured' };
    try {
      const res = await fetchImpl(url, {
        headers: { authorization: `Bearer ${key}`, accept: 'application/json' },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res || !res.ok) {
        return { configured: true, ok: false, at: null, error: `credit read failed (HTTP ${res?.status || 0})` };
      }
      const body = await res.json();
      const parsed = parseGatewayCredits(body);
      const reading = { configured: true, ok: true, at: now(), ...parsed };
      return reading;
    } catch (e) {
      const why = e && (e.name === 'TimeoutError' || e.name === 'AbortError') ? 'credit read timed out' : 'credit read failed';
      return { configured: true, ok: false, at: null, error: why };
    }
  }

  async function read() {
    const t = now();
    if (cache && cache.ok === true && Number.isFinite(cache.at) && (t - cache.at) < ttlMs) return { ...cache };
    if (inflight) return inflight;
    inflight = fetchReading().then((reading) => {
      if (reading.ok === true) cache = reading;
      return { ...reading };
    }).finally(() => { inflight = null; });
    return inflight;
  }

  return {
    read,
    clear() { cache = null; inflight = null; },
    keyFile: () => gatewayKeyFile({ stateDir, home }),
  };
}
