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
export const AI_GATEWAY_MODEL = 'anthropic/claude-sonnet-5.6';
export const AI_GATEWAY_MODELS = Object.freeze([AI_GATEWAY_MODEL, 'anthropic/claude-sonnet-5.5', 'anthropic/claude-sonnet-4.6']);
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
  const parsed = {
    granted,
    remaining,
    resetsAt: pass.resets_at,
    resetsMs,
    balance,
    totalUsed,
    overageFlag: overageFlagged(raw, pass),
  };
  parsed.overage = gatewayOverage(parsed);
  return parsed;
}

// Why the gateway account is spending past the prepaid credit, or null when it is not.
// The spendable credit is the AI Gateway credit balance: Sonnet runs draw it down directly and the token pass
// remaining is not billable to them. The starting prepaid credit is token_pass.granted (or balance + total_used).
export function gatewayOverage(c) {
  if (!c || typeof c !== 'object') return null;
  if (c.overageFlag === true) return 'pay-as-you-go / overage is enabled on the gateway account';
  if (Number.isFinite(c.balance) && c.balance < 0) return 'gateway balance is negative';
  if (Number.isFinite(c.remaining) && c.remaining < 0) return 'pass remaining credit is negative';
  const prepaid = Number.isFinite(c.granted) ? c.granted
    : (Number.isFinite(c.balance) && Number.isFinite(c.totalUsed) ? c.balance + c.totalUsed : null);
  if (Number.isFinite(c.totalUsed) && Number.isFinite(prepaid) && c.totalUsed > prepaid + 1e-9) {
    return 'usage exceeds the prepaid credit (pay-as-you-go spend)';
  }
  return null;
}

// Turn a credit reading into the Discovery budget seat row. Returns null when the gateway is not configured.
// `credit` is either the reader result or a synthetic test reading:
//   { configured, ok, at, error, granted, remaining, resetsAt, resetsMs, balance, totalUsed, overageFlag }
export function aiGatewayStatus(credit, { now = Date.now(), margin = AI_GATEWAY_MIN_REMAINING, staleMs = AI_GATEWAY_STALE_MS } = {}) {
  if (!credit || credit.configured === false) return null;
  // Spendable remaining is the AI Gateway credit balance (what gateway runs actually draw down).
  const balance = Number.isFinite(credit.balance) ? credit.balance : null;
  const passRemaining = Number.isFinite(credit.remaining) ? credit.remaining : null;
  const remaining = balance;
  const granted = Number.isFinite(credit.granted) ? credit.granted : null;
  const resetsAt = credit.resetsAt || null;
  const row = {
    seat: AI_GATEWAY_SEAT,
    kind: 'prepaid',
    eligible: false,
    fresh: false,
    remaining,
    granted,
    resetsAt,
    why: null,
  };
  if (balance !== null) row.balance = balance;
  if (Number.isFinite(credit.totalUsed)) row.totalUsed = credit.totalUsed;
  if (passRemaining !== null) row.passRemaining = passRemaining;
  if (credit.ok !== true) {
    row.why = credit.error ? String(credit.error) : 'credit read failed';
    return row;
  }
  const at = Number.isFinite(credit.at) ? credit.at : (Date.parse(credit.at || '') || null);
  if (!Number.isFinite(at)) {
    row.why = 'no credit reading time';
    return row;
  }
  if ((now - at) >= staleMs) {
    row.why = `credit reading older than ${Math.max(1, Math.round(staleMs / 60000))} min`;
    return row;
  }
  row.fresh = true;
  if (remaining === null) {
    row.why = 'no gateway credit balance reading';
    return row;
  }
  const overage = credit.overage || gatewayOverage(credit);
  if (overage) {
    row.why = overage;
    return row;
  }
  const resetsMs = Number.isFinite(credit.resetsMs) ? credit.resetsMs : Date.parse(resetsAt || '');
  if (!Number.isFinite(resetsMs)) {
    row.why = 'no credit expiry reading';
    return row;
  }
  if (now >= resetsMs) {
    row.why = `prepaid credit expired at ${new Date(resetsMs).toISOString()}`;
    return row;
  }
  if (!(remaining > margin)) {
    row.why = `remaining ${remaining} is not above the ${margin} credit safety margin`;
    return row;
  }
  row.eligible = true;
  return row;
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
