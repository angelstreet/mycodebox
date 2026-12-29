// Start Claude Code on a unified gateway seat (owner 2026-12-03: every new session starts on Claude Code).
// One builder for the dashboard (server.js: new sessions and moves) and for scripts/cbsession (via scripts/unified-launch.js),
// so a seat is launched the same way everywhere. Credentials never enter the command text: an API key or the MiniMax login
// token is read by Claude Code's apiKeyHelper from a settings file (mode 0600) or by the child shell from a key file.
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildGatewayLaunchCommand, buildRegistry, seatModel } from './unified-seats.js';
import { gatewayKeyFile, gatewayKeyPresent } from './ai-gateway.js';

const REPO = dirname(fileURLToPath(import.meta.url));
export const UNIFIED_PROXY_URL_DEFAULT = 'http://127.0.0.1:18765';

// anthropic-key:NAME -> ~/.config/anthropic/NAME.key when it is a non-empty file nobody else can read.
// ai-gateway-key:NAME -> <stateDir>/secrets/vercel-ai-gateway.env (AI_GATEWAY_API_KEY, mode 0600, never read here).
export function credentialFile(ref, { home = homedir(), stateDir = null, stat = statSync } = {}) {
  const r = String(ref || '');
  if (/^ai-gateway-key:[A-Za-z0-9_-]{1,40}$/.test(r)) {
    return gatewayKeyPresent({ stateDir, home, stat }) ? gatewayKeyFile({ stateDir, home }) : null;
  }
  const m = /^anthropic-key:([A-Za-z0-9_-]{1,40})$/.exec(r);
  if (!m) return null;
  const file = join(home, '.config', 'anthropic', `${m[1]}.key`);
  try {
    const st = stat(file);
    return st.isFile() && st.size > 0 && (st.mode & 0o077) === 0 ? file : null;
  } catch { return null; }
}

// mcode-login:REGION is present while mcode's auth state says signed in; the token itself is never read here.
export function mcodeLoginPresent(region, { home = homedir(), read = readFileSync } = {}) {
  if (!/^[a-z]{2}$/.test(String(region || ''))) return false;
  try {
    const st = JSON.parse(read(join(home, '.minimax', 'auth', 'prod', region, 'mcode-public', 'auth-state.json'), 'utf8'));
    return ['authenticated', 'expired', 'refreshing'].includes(st?.status);
  } catch { return false; }
}

export function credentialPresent(ref, opts = {}) {
  const r = String(ref || '');
  if (r.startsWith('mcode-login:')) return mcodeLoginPresent(r.slice('mcode-login:'.length), opts);
  return !!credentialFile(r, opts);
}

// A move onto a gateway seat keeps the conversation (owner 2026-12-06: Sonnet -> MiniMax opened an empty session).
// Gateway launches unset CLAUDE_CONFIG_DIR, so Claude Code reads ~/.claude: resume only when the parked conversation's
// transcript is there (a native account with its own config dir keeps its transcript elsewhere: start fresh as before).
export function gatewayResumeArgs(sessionId, { home = homedir(), list = readdirSync, exists = existsSync } = {}) {
  const id = String(sessionId || '');
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)) return '';
  const root = join(home, '.claude', 'projects');
  let dirs = [];
  try { dirs = list(root); } catch { return ''; }
  return dirs.some((d) => exists(join(root, d, `${id}.jsonl`))) ? ` --resume ${id}` : '';
}

// The launch command for one seat. `write` makes the per-session settings file; tests pass a fake.
export function gatewayCommand({ seat, name, model, effort = null, stateDir, keyStateDir = stateDir, claudeCommand, extraArgs = '', home = homedir(),
  nodePath = process.execPath, write = writeFileSync, stat = statSync, read = readFileSync } = {}) {
  if (!seat || seat.mode !== 'gateway') throw new Error('not a gateway seat');
  const chosen = seatModel(seat, model);
  if (!chosen) throw new Error(`seat ${seat.id} has no model to launch`);
  const base = { executor: seat.executor, model: chosen, effort, claudeCommand, seatId: seat.id, extraArgs };
  const settingsFile = join(stateDir, `unified-${name}.settings.json`);
  if (seat.executor === 'claude-code-proxy') {
    return { model: chosen, cmd: buildGatewayLaunchCommand({ ...base, baseUrl: seat.baseUrl || UNIFIED_PROXY_URL_DEFAULT }) };
  }
  if (seat.executor === 'anthropic-api-key') {
    const keyFile = credentialFile(seat.credentialRef, { home, stat });
    if (!keyFile) throw new Error('the API seat has no non-empty private credential file');
    write(settingsFile, JSON.stringify({ apiKeyHelper: `cat ${JSON.stringify(keyFile)}` }, null, 2), { mode: 0o600 });
    return { model: chosen, cmd: buildGatewayLaunchCommand({ ...base, settingsFile }) };
  }
  if (seat.executor === 'anthropic-compatible-key') {
    const keyFile = credentialFile(seat.credentialRef, { home, stat });
    if (!keyFile) throw new Error('the compatible API seat has no non-empty private credential file');
    if (!seat.baseUrl) throw new Error('the compatible API seat has no base URL');
    return { model: chosen, cmd: buildGatewayLaunchCommand({ ...base, baseUrl: seat.baseUrl, keyFile, ...(seat.compactWindow ? { compactWindow: seat.compactWindow } : {}) }) };
  }
  if (seat.executor === 'ai-gateway') {
    const keyFile = credentialFile(seat.credentialRef, { home, stateDir: keyStateDir, stat });
    if (!keyFile) throw new Error('the AI Gateway seat has no non-empty private key file');
    if (!seat.baseUrl) throw new Error('the AI Gateway seat has no base URL');
    return { model: chosen, cmd: buildGatewayLaunchCommand({ ...base, baseUrl: seat.baseUrl, keyFile, ...(seat.compactWindow ? { compactWindow: seat.compactWindow } : {}) }) };
  }
  if (seat.executor === 'anthropic-compatible-login') {
    if (!credentialPresent(seat.credentialRef, { home, read })) throw new Error('the MiniMax CLI is not signed in (run mcode login)');
    if (!seat.baseUrl) throw new Error('the subscription seat has no base URL');
    const region = String(seat.credentialRef).split(':')[1];
    const helper = `MCODE_TOKEN_REGION=${region} ${JSON.stringify(nodePath)} ${JSON.stringify(join(REPO, 'scripts', 'mcode-token.js'))}`;
    write(settingsFile, JSON.stringify({ apiKeyHelper: helper }, null, 2), { mode: 0o600 });
    return { model: chosen, cmd: buildGatewayLaunchCommand({ ...base, baseUrl: seat.baseUrl, settingsFile }) };
  }
  throw new Error(`unsupported gateway executor: ${seat.executor || 'none'}`);
}

// The live registry as the dashboard sees it, for a caller outside the server (cbsession). Native seats are not needed here.
export async function liveRegistry({ stateDir, home = homedir(), read = readFileSync, fetchImpl = globalThis.fetch } = {}) {
  let config = {};
  try { config = JSON.parse(read(join(stateDir, 'unified-sessions.json'), 'utf8')); } catch { /* feature off */ }
  let proxyHealthy = false;
  try { await fetchImpl(process.env.UNIFIED_PROXY_URL || UNIFIED_PROXY_URL_DEFAULT, { signal: AbortSignal.timeout(1500) }); proxyHealthy = true; } catch { /* bridge down */ }
  return buildRegistry({ config, credentialPresent: (ref) => credentialPresent(ref, { home, read, stateDir }), proxyHealthy });
}

// Why a seat cannot take a new session now, or null when it can.
export function seatRefusal(registry, seatId) {
  if (!registry.featureEnabled) return 'unified Claude Code sessions are turned off';
  const seat = registry.seats.find((s) => s.id === seatId);
  if (!seat) return `no seat ${seatId}`;
  if (seat.mode !== 'gateway') return `seat ${seatId} is not a gateway seat`;
  if (!seat.enabled) return `seat ${seatId} is not ready: ${seat.reason || 'turned off'}`;
  return null;
}
