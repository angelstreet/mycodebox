// Unified Claude Code seat registry (docs/tasks/TASK-284-unified-claude-code-plan.md, phase 1).
// Pure and safe to inspect: it stores credential REFERENCES only, never values, and it changes no launch by itself.
// The feature is off by default; callers must pass enabled:true before a move is offered.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { OPENROUTER_MODELS, CLAUDE_MODELS, DEFAULT_MODELS } from './new-session.js';
import { opencodeModel } from './opencode-config.js';
import { USAGE_NAMES, SEAT_USAGE_PLAN, PAY_AS_YOU_GO } from './public/account-names.js';
import { displayModelName } from './public/model-names.js';
import { AI_GATEWAY_BASE_URL, AI_GATEWAY_MODELS, AI_GATEWAY_PASS_MODEL, AI_GATEWAY_SEAT } from './ai-gateway.js';

export const SEAT_IDS = [
  'claude:seat-a', 'claude:seat-b', 'claude:seat-c',
  'anthropic-api:seat-a', 'anthropic-api:seat-b',
  'minimax:main', 'codex:main', 'opencode-go:main', 'openrouter:main', `${AI_GATEWAY_SEAT}:main`,
];
// The env marker a seat-launched Claude Code carries; read back from /proc/<pid>/environ.
export const SEAT_ENV = 'GHOSTY_UNIFIED_SEAT';
// Owner 2026-12-03: every new session starts on Claude Code. A request for another provider's CLI starts Claude Code on
// that provider's seat instead. OpenRouter (owner 2026-12-03) speaks the Anthropic format itself: openrouter:main is a
// compatible-key seat on its endpoint, with the dashboard's OpenRouter key in its own protected key file.
export const AGENT_SEATS = Object.freeze({ codex: 'codex:main', minimax: 'minimax:main', opencode: 'opencode-go:main', openrouter: 'openrouter:main' });
export function seatOfEnviron(environ) {
  const v = String(environ || '').split('\0').find((e) => e.startsWith(`${SEAT_ENV}=`));
  const id = v ? v.slice(SEAT_ENV.length + 1) : '';
  return SEAT_RE.test(id) ? id : null;
}
// A seat's documented default when the launch names none (a move to the seat, `cbsession -S seat` without -m): MiniMax
// lists M4 first, but M3 is the documented default and the owner asked that choosing M3 always starts M3 (2026-12-05).
export const SEAT_DEFAULT_MODEL = Object.freeze({ 'minimax:main': 'MiniMax-M3', [`${AI_GATEWAY_SEAT}:main`]: AI_GATEWAY_PASS_MODEL });
const bareModel = (m) => String(m).replace(/\[1m\]$/, '');   // a 1M-context seat model ("MiniMax-M3[1m]") answers to its bare name
// The listed model an asked name resolves to (a `minimax/` CLI prefix dropped), or null when the seat does not list it.
export function seatModelExact(seat, model) {
  const models = Array.isArray(seat?.models) ? seat.models : [];
  const asked = model ? String(model).replace(/^minimax\//, '') : '';
  if (!asked || !models.length) return null;
  if (models.includes(asked)) return asked;
  return models.find((m) => bareModel(m) === bareModel(asked)) || null;
}
// The model to launch a seat with: the asked one when the seat lists it, else the seat's documented default when none is
// asked, else its first model; a CLI's own model name (the dialog's Codex or OpenCode list) is not a seat model.
export function seatModel(seat, model) {
  const models = Array.isArray(seat?.models) ? seat.models : [];
  const asked = model ? String(model).replace(/^minimax\//, '') : '';
  if (!models.length) return asked || null;
  const exact = seatModelExact(seat, asked);
  if (exact) return exact;
  if (!asked) {
    const def = seatModelExact(seat, SEAT_DEFAULT_MODEL[seat?.id]);
    if (def) return def;
    // A native Claude seat starts on the same model the New session dialog preselects (Sonnet, owner 2026-11-28/12-05).
    if (seat?.mode === 'native' && seat?.provider === 'claude') {
      const native = seatModelExact(seat, DEFAULT_MODELS.claude);
      if (native) return native;
    }
  }
  return models[0];
}
export const SEAT_RE = /^[a-z0-9][a-z0-9-]{0,23}:[a-z0-9][a-z0-9-]{0,23}$/;
export const MODES = ['native', 'gateway', 'legacy'];
export const BILLINGS = ['subscription', 'metered', 'prepaid', 'unknown'];
// How Claude Code reaches a seat: a native Claude account, bridge route, or provider-specific API-key endpoint.
// 'anthropic-compatible-login' reuses a provider CLI's own subscription login (MiniMax: mcode) through an apiKeyHelper.
export const EXECUTORS = ['native-claude-resume', 'claude-code-proxy', 'anthropic-api-key', 'anthropic-compatible-key', 'anthropic-compatible-login', 'ai-gateway'];
export const EFFORTS = ['low', 'medium', 'high', 'max'];
const MODEL_RE = /^[\w.\-[\]/:]{1,80}$/;
const REF_RE = /^(?:anthropic-key|ai-gateway-key|env|mcode-login):[A-Za-z0-9_-]{1,40}$/;
const URL_RE = /^https?:\/\/[^\s]+$/;
const norm = (s, max = 80) => String(s ?? '').trim().slice(0, max);
const asBool = (v, d = false) => (typeof v === 'boolean' ? v : d);

function defaults() {
  return {
    enabled: false,
    allowMetered: false,
    gatewayRouteVerified: false,
    seats: {
      'claude:seat-a': { label: 'Claude subscription A', provider: 'claude', mode: 'native', billing: 'subscription', account: 'default', enabled: true },
      'claude:seat-b': { label: 'Claude subscription B', provider: 'claude', mode: 'native', billing: 'subscription', account: 'team1', enabled: true },
      'claude:seat-c': { label: 'Claude subscription C', provider: 'claude', mode: 'native', billing: 'subscription', account: 'team2', enabled: true },
      'anthropic-api:seat-a': { label: 'Anthropic API A', provider: 'anthropic-api', mode: 'gateway', billing: 'metered', executor: 'anthropic-api-key', credentialRef: 'anthropic-key:api1', baseUrl: 'https://api.anthropic.com', models: ['claude-sonnet-4-6'], enabled: false },
      'anthropic-api:seat-b': { label: 'Anthropic API B', provider: 'anthropic-api', mode: 'gateway', billing: 'metered', executor: 'anthropic-api-key', credentialRef: 'anthropic-key:api2', baseUrl: 'https://api.anthropic.com', models: ['claude-sonnet-4-6'], enabled: false },
      // The MiniMax subscription is the mcode CLI login; its backend speaks the Anthropic Messages API with that bearer token.
      'minimax:main': { label: 'MiniMax subscription', provider: 'minimax', mode: 'gateway', billing: 'subscription', executor: 'anthropic-compatible-login', credentialRef: 'mcode-login:en', baseUrl: 'https://agent.minimax.io/mavis/api/v1/llm', models: ['MiniMax-M4', 'MiniMax-M3[1m]', 'DeepSeek-Flash'], enabled: false },   // M3.1-Flash removed (owner 2026-12-17). M3 has a real 1M window: the [1m] tag makes Claude Code use it (else it assumes 200K and auto-compacts at ~166K) // M4's real window is UNCONFIRMED (no public spec found 2026-12-04): untagged it compacts at the 524288 default; tag it [1m] only once a source or a live run confirms 1M, and keep MiniMax-M3[1m] the cbsession default (test/cbsession.test.js)
      'codex:main': { label: 'Codex', provider: 'codex', mode: 'legacy', billing: 'subscription', enabled: false, reason: 'Legacy Codex CLI is kept; no verified translation bridge in this build.' },
      'opencode-go:main': { label: 'OpenCode Go', provider: 'opencode-go', mode: 'legacy', billing: 'unknown', enabled: false, reason: 'Legacy OpenCode CLI is kept; billing is unknown until proven, and no verified gateway exists in this build.' },
      'openrouter:main': { label: 'OpenRouter', provider: 'openrouter', mode: 'gateway', billing: 'metered', executor: 'anthropic-compatible-key', credentialRef: 'anthropic-key:openrouter', baseUrl: 'https://openrouter.ai/api', compactWindow: 131072, models: [...OPENROUTER_MODELS], enabled: false },
      // Prepaid Vercel AI Gateway (never pay-as-you-go). Key in <stateDir>/secrets/vercel-ai-gateway.env, read at launch.
      // Default: Token Pass model deepseek/deepseek-v4.1-flash; Sonnet 5.6 (2.00 in / 10.00 out per 1M tokens) on the
      // balance only for reviewer/complex runs or once the pass is exhausted (gatewayRoute in ai-gateway.js).
      [`${AI_GATEWAY_SEAT}:main`]: { label: 'Vercel AI Gateway', provider: AI_GATEWAY_SEAT, mode: 'gateway', billing: 'prepaid', executor: AI_GATEWAY_SEAT, credentialRef: 'ai-gateway-key:main', baseUrl: AI_GATEWAY_BASE_URL, models: [...AI_GATEWAY_MODELS], enabled: true },
    },
  };
}

const features = (raw) => ({
  effort: Array.isArray(raw?.effort) ? raw.effort.filter((e) => EFFORTS.includes(e)) : [...EFFORTS],
  tools: asBool(raw?.tools, true),
  images: asBool(raw?.images, false),
  streaming: asBool(raw?.streaming, true),
  compaction: asBool(raw?.compaction, true),
});

const modelsOf = (raw, mode) => {
  const list = Array.isArray(raw) ? raw : (mode === 'native' ? CLAUDE_MODELS : []);
  return [...new Set(list.map((m) => norm(m, 80)).filter((m) => MODEL_RE.test(m)))].slice(0, 12);
};

// The catalogs the New session dialog uses, one per seat provider, supplied by the server (2026-12-05 owner: Codex and
// OpenCode offer the same models in the switch sheet as in New session). The proxy runs an OpenCode choice as
// opencode-go/<model>, so the move carries that id and the dropdown shows the New session name.
const NEW_SESSION_CATALOG = { codex: 'codex', 'opencode-go': 'opencode' };
function modelChoices(seat, providerModels, proxyModels) {
  const catalog = providerModels?.[NEW_SESSION_CATALOG[seat.provider]];
  if (!catalog || !Array.isArray(catalog.models) || !catalog.models.length) return { models: seat.models };
  let labels = null;
  let models;
  if (seat.provider !== 'opencode-go') {
    models = [...catalog.models];
  } else {
    labels = new Map();
    for (const m of catalog.models) { const id = opencodeModel(m); if (!labels.has(id)) labels.set(id, displayModelName(m, 'opencode')); }
    models = [...labels.keys()];
  }
  // The bridge refuses a model id it does not know (its /v1/models list is the local allow-list); offer only those it
  // runs, and keep the whole catalog if that list is empty or shares no id (a bridge build we cannot read).
  if (proxyModels?.size) {
    const runnable = models.filter((m) => proxyModels.has(m));
    if (runnable.length) {
      models = runnable;
      if (labels) labels = new Map([...labels].filter(([id]) => runnable.includes(id)));
    }
  }
  return { models, ...(labels ? { modelLabels: Object.fromEntries(labels) } : {}) };
}

// Normalize one seat; a credential VALUE supplied in config is dropped (only references may live in the registry).
function normalizeSeat(id, raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const warnings = [];
  for (const k of ['apiKey', 'token', 'secret', 'credential', 'password']) {
    if (r[k] !== undefined && r[k] !== '') { warnings.push(`seat ${id}: "${k}" value ignored; store a credential reference (anthropic-key:NAME or env:NAME)`); }
  }
  const provider = norm(r.provider, 40) || 'claude';
  const mode = MODES.includes(r.mode) ? r.mode : (provider === 'claude' ? 'native' : 'legacy');
  const billing = BILLINGS.includes(r.billing) ? r.billing : (mode === 'native' ? 'subscription' : 'metered');
  let credentialRef = null;
  if (r.credentialRef !== undefined && r.credentialRef !== null && r.credentialRef !== '') {
    if (REF_RE.test(String(r.credentialRef))) credentialRef = String(r.credentialRef);
    else warnings.push(`seat ${id}: credentialRef must be anthropic-key:NAME, ai-gateway-key:NAME, env:NAME or mcode-login:REGION`);
  }
  const baseUrl = r.baseUrl ? String(r.baseUrl) : null;
  if (baseUrl && !URL_RE.test(baseUrl)) warnings.push(`seat ${id}: baseUrl must be http(s)`);
  const account = r.account ? norm(r.account, 24) : null;
  if (mode === 'native' && !account) warnings.push(`seat ${id}: a native seat needs an account reference`);
  if (mode === 'gateway' && !credentialRef) warnings.push(`seat ${id}: a gateway seat needs a credentialRef`);
  const executor = EXECUTORS.includes(r.executor) ? r.executor : (mode === 'native' ? 'native-claude-resume' : null);
  if (mode === 'gateway' && executor === 'claude-code-proxy' && !baseUrl) warnings.push(`seat ${id}: a claude-code-proxy seat needs a baseUrl`);
  return {
    id,
    label: norm(r.label, 80) || id,
    provider, mode, billing,
    ...(executor ? { executor } : {}),
    ...(account ? { account } : {}),
    ...(credentialRef ? { credentialRef } : {}),
    ...(baseUrl && URL_RE.test(baseUrl) ? { baseUrl } : {}),
    ...(Number.isInteger(r.compactWindow) && r.compactWindow >= 16384 && r.compactWindow <= 2097152 ? { compactWindow: r.compactWindow } : {}),
    models: modelsOf(r.models, mode),
    features: features(r.features),
    quotaSource: norm(r.quotaSource, 80) || (billing === 'subscription' ? 'claude-account' : 'billing-api'),
    enabled: asBool(r.enabled, true),
    ...(r.reason ? { reason: norm(r.reason, 200) } : {}),
    warnings,
  };
}

export function normalizeUnified(raw, { includeDefaults = true } = {}) {
  const d = defaults();
  const r = raw && typeof raw === 'object' ? raw : {};
  const seats = {};
  const warnings = [];
  if (includeDefaults) for (const [id, s] of Object.entries(d.seats)) seats[id] = normalizeSeat(id, s);
  for (const [id, s] of Object.entries(r.seats && typeof r.seats === 'object' ? r.seats : {})) {
    if (!SEAT_RE.test(id)) { warnings.push(`ignored invalid seat id: ${String(id).slice(0, 40)}`); continue; }
    const base = includeDefaults ? d.seats[id] : null;
    seats[id] = normalizeSeat(id, base ? { ...base, ...(s && typeof s === 'object' ? s : {}) } : s);
    warnings.push(...seats[id].warnings);
  }
  return {
    enabled: asBool(r.enabled, false),
    allowMetered: asBool(r.allowMetered, false),
    gatewayRouteVerified: asBool(r.gatewayRouteVerified, false),
    seats,
    warnings,
  };
}

const cap = (reason) => ({ selectable: false, reason });

// A seat's honest capability, from local facts only: a configured login (native), a present credential ref (gateway),
// or the legacy CLI path. No provider claim is made without a live probe.
export function seatCapability(seat, { globalEnabled, login = false, credentialPresent = false, gatewayRouteVerified = false, proxyHealthy = false } = {}) {
  if (seat.mode === 'legacy') return { state: 'legacy', selectable: false, reason: seat.reason || 'Legacy CLI kept; not a unified Claude Code seat.' };
  if (seat.mode === 'native') {
    if (!login) return { state: 'blocked', selectable: false, reason: 'No login on the referenced Claude account.' };
    return { state: 'ready', selectable: true, reason: null };
  }
  // This is local bridge health only. It does not prove upstream provider authentication; that needs live acceptance.
  if (seat.executor === 'claude-code-proxy') {
    if (!proxyHealthy) return { state: 'blocked', selectable: false, reason: 'The claude-code-proxy bridge is not reachable.' };
    return { state: 'ready', selectable: true, reason: null };
  }
  // An Anthropic API seat launches Claude Code against api.anthropic.com with the key file at its credential reference.
  if (seat.executor === 'anthropic-api-key' || seat.executor === 'anthropic-compatible-key') {
    if (!String(seat.credentialRef || '').startsWith('anthropic-key:')) {
      return { state: 'blocked', selectable: false, reason: 'This executor requires a protected provider key file.' };
    }
    if (!credentialPresent) return { state: 'blocked', selectable: false, reason: 'No key file for the referenced provider credential.' };
    return { state: 'ready', selectable: true, reason: null };
  }
  // The prepaid Vercel AI Gateway seat is ready while its private key file exists (Discovery budget checks credit).
  if (seat.executor === 'ai-gateway') {
    if (!String(seat.credentialRef || '').startsWith('ai-gateway-key:')) {
      return { state: 'blocked', selectable: false, reason: 'This executor requires the protected AI Gateway key file.' };
    }
    if (!seat.baseUrl) return { state: 'blocked', selectable: false, reason: 'No base URL for the AI Gateway endpoint.' };
    if (!credentialPresent) return { state: 'blocked', selectable: false, reason: 'No AI Gateway key file for the referenced credential.' };
    return { state: 'ready', selectable: true, reason: null };
  }
  // A provider-CLI login seat (MiniMax subscription) is ready while that CLI holds a signed-in login.
  if (seat.executor === 'anthropic-compatible-login') {
    if (!String(seat.credentialRef || '').startsWith('mcode-login:')) {
      return { state: 'blocked', selectable: false, reason: 'This executor requires an mcode-login:REGION reference.' };
    }
    if (!seat.baseUrl) return { state: 'blocked', selectable: false, reason: 'No base URL for the subscription endpoint.' };
    if (!credentialPresent) return { state: 'blocked', selectable: false, reason: 'The MiniMax CLI is not signed in: run `mcode login`.' };
    return { state: 'ready', selectable: true, reason: null };
  }
  // Configuration (a credential reference and a verified route) is not an executor. Until a per-session gateway
  // executor with real identity verification ships, a gateway seat cannot be selected or launched.
  return { state: 'blocked', selectable: false, reason: 'No per-session gateway executor in this build; configuration alone does not prove execution.' };
}

export function buildRegistry({ config, accounts = [], login = () => false, credentialPresent = () => false, proxyHealthy = false, providerModels = null, proxyModels = null, now = Date.now } = {}) {
  const cfg = normalizeUnified(config);
  const acct = new Map((accounts || []).map((a) => [a.id, a]));
  const seats = Object.entries(cfg.seats).map(([id, s]) => {
    const account = s.account ? acct.get(s.account) || null : null;
    const hasLogin = s.mode === 'native' ? !!account && login(account) : false;
    const cred = s.mode === 'gateway' ? !!s.credentialRef : false;
    const present = cred ? credentialPresent(s.credentialRef) : false;
    const c = seatCapability(s, { globalEnabled: cfg.enabled, login: hasLogin, credentialPresent: present, gatewayRouteVerified: cfg.gatewayRouteVerified, proxyHealthy });
    const choices = modelChoices(s, providerModels, proxyModels);
    return {
      id,
      label: s.label,
      provider: s.provider,
      mode: s.mode,
      billing: s.billing,
      executor: s.executor || (s.mode === 'native' ? 'native-claude-resume' : 'none'),
      ...(s.account ? { account: s.account } : {}),
      ...(account?.label ? { accountLabel: account.label } : {}),
      ...(account?.email ? { accountEmail: account.email } : {}),
      ...(s.credentialRef ? { credentialRef: s.credentialRef } : {}),
      ...(s.baseUrl ? { baseUrl: s.baseUrl } : {}),
      ...(s.compactWindow ? { compactWindow: s.compactWindow } : {}),
      models: choices.models,
      ...(choices.modelLabels ? { modelLabels: choices.modelLabels } : {}),
      features: s.features,
      quota: { source: s.quotaSource, freshness: 'unknown' },
      enabled: cfg.enabled && s.enabled && c.selectable,
      configuredEnabled: s.enabled,
      featureEnabled: cfg.enabled,
      available: c.selectable,
      capability: c.state,
      reason: s.enabled ? c.reason : (s.reason || 'Seat is turned off in the registry.'),
      warnings: s.warnings,
      lastProbe: null,
      checkedAt: now(),
    };
  });
  seats.sort((a, b) => {
    const ai = SEAT_IDS.indexOf(a.id), bi = SEAT_IDS.indexOf(b.id);
    return (ai < 0 ? 999 : ai) - (bi < 0 ? 999 : bi) || a.id.localeCompare(b.id);
  });
  return { featureEnabled: cfg.enabled, allowMetered: cfg.allowMetered, gatewayRouteVerified: cfg.gatewayRouteVerified, seats, warnings: cfg.warnings, checkedAt: now() };
}

export function parseSeatId(id) {
  const [provider, name] = String(id || '').split(':');
  return SEAT_RE.test(String(id || '')) ? { provider, name } : null;
}

export function seatForAccount(registry, account) {
  return registry.seats.find((s) => s.mode === 'native' && s.account === account)?.id || null;
}

// After a gateway move the Claude process has no native account id. Recover its seat only from a committed journal
// entry whose verified process identity and model still match the running process; never trust a stale last target.
export function seatForCommittedMove(registry, { move, processId, model } = {}) {
  if (!move || move.state !== 'committed' || processId == null) return null;
  const verified = move.verified;
  if (verified?.processId == null || String(verified.processId) !== String(processId)) return null;
  const seatId = move.request?.to || move.plan?.target?.id || move.target?.id;
  const seat = registry.seats.find((s) => s.id === seatId);
  if (!seat || seat.mode !== 'gateway') return null;
  const expectedModel = move.request?.model || move.plan?.target?.model || move.target?.model || verified.model;
  if (expectedModel && model !== expectedModel) return null;
  return seat.id;
}

// A process tagged with a gateway seat (started on that seat) wins over its account, which a gateway process does not have.
export function seatForMarker(registry, seatMarker) {
  const seat = seatMarker ? registry.seats.find((s) => s.id === seatMarker) : null;
  return seat && seat.mode === 'gateway' ? seat.id : null;
}

export function seatForSessionIdentity(registry, { move, processId, model, account, seatMarker = null } = {}) {
  return seatForCommittedMove(registry, { move, processId, model }) || seatForMarker(registry, seatMarker) || seatForAccount(registry, account);
}

export function transitionFor(from, to, { gatewayRouteVerified = false } = {}) {
  if (from === to) return 'noop';
  if (from.mode === 'native' && to.mode === 'native') return 'stop-and-resume';
  if (from.mode === 'gateway' && to.mode === 'gateway' && gatewayRouteVerified && from.features.streaming && to.features.streaming) return 'in-process';
  return 'stop-and-resume-handover';
}

// Validate one requested move against the registry. `dryRun` only changes the returned label, never the checks.
export function validateMove(registry, { from, to, model, effort, allowMetered = false, currentModel = null } = {}) {
  const src = registry.seats.find((s) => s.id === from);
  const dst = registry.seats.find((s) => s.id === to);
  if (!src) return { ok: false, code: 'unknown-source', reason: `unknown source seat: ${from}` };
  if (!dst) return { ok: false, code: 'unknown-target', reason: `unknown target seat: ${to}` };
  // The same gateway seat with another of its models is a real move (MiniMax M4 to M3, owner 2026-12-06): stop and resume.
  const remodel = from === to && dst.mode === 'gateway' && !!model && !!currentModel && model !== currentModel;
  if (from === to && !remodel) return { ok: true, noop: true, transition: 'noop', source: src, target: dst };
  if (!registry.featureEnabled) return { ok: false, code: 'feature-disabled', reason: 'Unified Claude Code sessions are off; enable them first.', source: src, target: dst };
  if (!dst.featureEnabled) return { ok: false, code: 'disabled', reason: `target seat ${to} is turned off in the registry`, source: src, target: dst };
  if (!dst.configuredEnabled) return { ok: false, code: 'disabled', reason: dst.reason || `target seat ${to} is turned off`, source: src, target: dst };
  if (dst.mode === 'legacy') return { ok: false, code: 'unsupported-mode', reason: dst.reason || `seat ${to} is a legacy CLI, not a unified Claude Code seat`, source: src, target: dst };
  // A seat is movable when a per-session launcher exists for its native account, bridge route or key-backed endpoint.
  const movable = (s) => s.mode === 'native' || (s.mode === 'gateway' && ['claude-code-proxy', 'anthropic-api-key', 'anthropic-compatible-key', 'anthropic-compatible-login', 'ai-gateway'].includes(s.executor));
  if (!movable(dst)) return { ok: false, code: 'unsupported-mode', reason: `seat ${to} has no per-session executor in this build`, source: src, target: dst };
  if (!movable(src)) return { ok: false, code: 'unsupported-mode', reason: `seat ${from} has no per-session executor in this build`, source: src, target: dst };
  if (!dst.available) return { ok: false, code: 'unavailable', reason: dst.reason || `target seat ${to} is not available`, source: src, target: dst };
  if (dst.billing === 'metered' && !(allowMetered || registry.allowMetered)) {
    return { ok: false, code: 'metered-not-authorized', reason: `seat ${to} is metered: a person or an authorized budget must allow it`, source: src, target: dst };
  }
  if (src.mode === 'legacy') return { ok: false, code: 'unsupported-mode', reason: `source seat ${from} is a legacy CLI; use its own park path`, source: src, target: dst };
  const selectedModel = model ? seatModelExact(dst, model) : null;
  if (model && !selectedModel) return { ok: false, code: 'unsupported-model', reason: `${model} is not listed for ${to}`, source: src, target: dst };
  if (effort && !dst.features.effort.includes(effort)) return { ok: false, code: 'unsupported-effort', reason: `effort ${effort} is not supported by ${to}`, source: src, target: dst };
  const transition = remodel ? 'stop-and-resume' : transitionFor(src, dst, { gatewayRouteVerified: registry.gatewayRouteVerified });
  return {
    ok: true, transition, source: src, target: dst, selected: { model: selectedModel, effort: effort || null },
    warnings: transition === 'stop-and-resume-handover'
      ? ['The target may not be able to resume this transcript: a deterministic handover is written and clearly labeled as a new conversation segment.']
      : [],
  };
}

// The name and line the switch-account sheet shows for a seat (owner 2026-12-05: same naming as the usage table,
// every provider). A native Claude seat borrows its account's label and mailbox. A known subscription provider borrows
// the usage plan's account and product names. A metered seat says what the usage table says: pay as you go.
function usageNaming(seat) {
  if (seat.mode === 'native' && seat.provider === 'claude' && seat.accountLabel) {
    return { displayLabel: seat.accountLabel, ...(seat.accountEmail ? { displayDetail: seat.accountEmail } : {}) };
  }
  const plan = SEAT_USAGE_PLAN[seat.provider];
  const names = plan && USAGE_NAMES[plan];
  if (names) return { displayLabel: names.account, displayDetail: names.plan };
  if (seat.billing === 'metered') return { displayLabel: seat.label, displayDetail: PAY_AS_YOU_GO };
  return {};
}

export function moveOptions(registry, { currentSeat = null, currentModel = null, allowMetered = false } = {}) {
  // Anthropic API-key seats are hidden from the switch sheet (owner 2026-12-05: we cannot switch to them); a session
  // already running on one still sees its own current row.
  const seen = registry.seats.filter((s) => s.provider !== 'anthropic-api' || s.id === currentSeat);
  return seen.map((s) => {
    if (currentSeat && s.id === currentSeat) {
      const other = currentModel ? s.models.find((m) => m !== currentModel) : null;
      const models = other && validateMove(registry, { from: s.id, to: s.id, model: other, currentModel, allowMetered }).ok && s.mode === 'gateway'
        ? { models: s.models, defaultModel: currentModel, ...(s.modelLabels ? { modelLabels: s.modelLabels } : {}) } : {};
      return { id: s.id, label: s.label, ...usageNaming(s), current: true, eligible: false, reason: 'current seat', billing: s.billing, provider: s.provider, mode: s.mode, ...models };
    }
    const v = currentSeat ? validateMove(registry, { from: currentSeat, to: s.id, allowMetered }) : { ok: false, reason: s.reason || 'no current seat' };
    return {
      id: s.id, label: s.label, ...usageNaming(s), current: false, eligible: !!v.ok,
      ...(v.ok ? { transition: v.transition } : { reason: v.reason, code: v.code }),
      billing: s.billing, provider: s.provider, mode: s.mode, available: s.available, warnings: v.warnings || [],
      // Every seat with models offers them on its Switch action, exactly like the New session dialog (owner 2026-12-05);
      // the seat's documented default is preselected (MiniMax M3[1m], native Claude sonnet).
      ...(s.models.length ? { models: s.models, defaultModel: seatModel(s, null), ...(s.modelLabels ? { modelLabels: s.modelLabels } : {}) } : {}),
    };
  });
}

export function capabilityTable(registry) {
  return registry.seats.map((s) => ({
    seat: s.id, provider: s.provider, mode: s.mode, billing: s.billing,
    capability: s.capability, selectable: s.available, executor: s.executor, reason: s.reason,
    liveAcceptance: 'not-run',
  }));
}

// Resolve the launch environment for a seat. Native seats reuse the existing Claude account dirs and clear inherited
// gateway/API variables; gateway seats carry the base URL and an auth TOKEN resolved at launch (never written here).
export function resolveLaunch(registry, seatId, { accounts = [], resolveSecret = () => null, baseEnv = process.env } = {}) {
  const seat = registry.seats.find((s) => s.id === seatId);
  if (!seat) throw Object.assign(new Error(`unknown seat: ${seatId}`), { status: 400 });
  if (seat.mode === 'legacy') throw Object.assign(new Error(seat.reason || `${seatId} is a legacy CLI`), { status: 400, reason: 'unsupported-mode' });
  const clear = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_CUSTOM_HEADERS', 'CLAUDE_CONFIG_DIR', 'GHOSTY_CLAUDE_ACCOUNT'];
  if (seat.mode === 'native') {
    const account = accounts.find((a) => a.id === seat.account);
    if (!account) throw Object.assign(new Error(`no Claude account ${seat.account} for ${seatId}`), { status: 400 });
    const env = { GHOSTY_CLAUDE_ACCOUNT: account.id };
    if (account.configDir) env.CLAUDE_CONFIG_DIR = account.configDir;
    return { seat: seat.id, mode: 'native', cli: 'claude', account: account.id, credentialRef: null, env, clear };
  }
  // A claude-code-proxy seat launches Claude Code pointed at the bridge; the bridge routes by model id and owns the
  // provider credentials (docs/UNIFIED-GATEWAY.md). The bridge has no client auth, so any token value is accepted.
  if (seat.mode === 'gateway' && seat.executor === 'claude-code-proxy') {
    const baseUrl = seat.baseUrl || 'http://127.0.0.1:18765';
    const model = (seat.models && seat.models[0]) || null;
    const env = {
      ANTHROPIC_BASE_URL: baseUrl,
      ANTHROPIC_AUTH_TOKEN: 'unified-proxy',
      ...(model ? { ANTHROPIC_MODEL: model, ANTHROPIC_SMALL_FAST_MODEL: model } : {}),
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    };
    return { seat: seat.id, mode: 'gateway', cli: 'claude', account: null, credentialRef: seat.credentialRef || null, env, clear };
  }
  // An Anthropic API seat uses Claude Code's native API-key helper; compatible gateways use their own base URL and
  // bearer-token environment variable while reading the secret from the protected key file at process start.
  if (seat.mode === 'gateway' && seat.executor === 'anthropic-api-key') {
    if (!String(seat.credentialRef || '').startsWith('anthropic-key:')) throw Object.assign(new Error('the API executor requires a protected provider key file'), { status: 400, reason: 'credential-ref-unsupported' });
    const key = resolveSecret(seat.credentialRef);
    if (!key) throw Object.assign(new Error(`no key for ${seat.credentialRef || seatId}`), { status: 400, reason: 'credential-missing' });
    const model = (seat.models && seat.models[0]) || null;
    const env = { ANTHROPIC_API_KEY: key, ...(model ? { ANTHROPIC_MODEL: model, ANTHROPIC_SMALL_FAST_MODEL: model } : {}) };
    return { seat: seat.id, mode: 'gateway', cli: 'claude', account: null, credentialRef: seat.credentialRef || null, env, clear };
  }
  if (seat.mode === 'gateway' && seat.executor === 'anthropic-compatible-key') {
    if (!String(seat.credentialRef || '').startsWith('anthropic-key:')) throw Object.assign(new Error('the compatible API executor requires a protected provider key file'), { status: 400, reason: 'credential-ref-unsupported' });
    const key = resolveSecret(seat.credentialRef);
    if (!key) throw Object.assign(new Error(`no key for ${seat.credentialRef || seatId}`), { status: 400, reason: 'credential-missing' });
    if (!seat.baseUrl) throw Object.assign(new Error(`no compatible API base URL for ${seatId}`), { status: 400, reason: 'base-url-missing' });
    const model = (seat.models && seat.models[0]) || null;
    const env = {
      ANTHROPIC_BASE_URL: seat.baseUrl,
      ANTHROPIC_AUTH_TOKEN: key,
      ...(model ? { ANTHROPIC_MODEL: model, ANTHROPIC_SMALL_FAST_MODEL: model } : {}),
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    };
    return { seat: seat.id, mode: 'gateway', cli: 'claude', account: null, credentialRef: seat.credentialRef || null, env, clear };
  }
  // A provider-CLI login seat: the token is fetched by an apiKeyHelper at runtime (and again on expiry), never resolved here.
  if (seat.mode === 'gateway' && seat.executor === 'anthropic-compatible-login') {
    if (!String(seat.credentialRef || '').startsWith('mcode-login:')) throw Object.assign(new Error('the login executor requires an mcode-login reference'), { status: 400, reason: 'credential-ref-unsupported' });
    if (!seat.baseUrl) throw Object.assign(new Error(`no subscription base URL for ${seatId}`), { status: 400, reason: 'base-url-missing' });
    const model = (seat.models && seat.models[0]) || null;
    const env = {
      ANTHROPIC_BASE_URL: seat.baseUrl,
      ...(model ? { ANTHROPIC_MODEL: model, ANTHROPIC_SMALL_FAST_MODEL: model } : {}),
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    };
    return { seat: seat.id, mode: 'gateway', cli: 'claude', account: null, credentialRef: seat.credentialRef, env, clear };
  }
  // The prepaid Vercel AI Gateway: bearer token in ANTHROPIC_AUTH_TOKEN, empty ANTHROPIC_API_KEY (Claude Code prefers a non-empty one).
  if (seat.mode === 'gateway' && seat.executor === 'ai-gateway') {
    if (!String(seat.credentialRef || '').startsWith('ai-gateway-key:')) throw Object.assign(new Error('the AI Gateway executor requires the protected key file reference'), { status: 400, reason: 'credential-ref-unsupported' });
    const key = resolveSecret(seat.credentialRef);
    if (!key) throw Object.assign(new Error(`no key for ${seat.credentialRef || seatId}`), { status: 400, reason: 'credential-missing' });
    if (!seat.baseUrl) throw Object.assign(new Error(`no AI Gateway base URL for ${seatId}`), { status: 400, reason: 'base-url-missing' });
    const model = (seat.models && seat.models[0]) || null;
    const env = {
      ANTHROPIC_BASE_URL: seat.baseUrl,
      ANTHROPIC_AUTH_TOKEN: key,
      ANTHROPIC_API_KEY: '',
      ...(model ? { ANTHROPIC_MODEL: model, ANTHROPIC_SMALL_FAST_MODEL: model } : {}),
      CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY: '1',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    };
    return { seat: seat.id, mode: 'gateway', cli: 'claude', account: null, credentialRef: seat.credentialRef, env, clear };
  }
  // A credential reference and a base URL are not an executor: refuse rather than launch native Claude with a gateway label.
  throw Object.assign(new Error(`no per-session gateway executor for ${seatId} in this build`), { status: 400, reason: 'executor-unavailable' });
}

export function createUnifiedSeats({ file = null, accounts = [], hasLogin = () => false, credentialPresent = () => false, read = readFileSync, now = Date.now } = {}) {
  const readConfig = () => {
    if (!file) return {};
    try { return JSON.parse(read(file, 'utf8')); } catch { return {}; }
  };
  return {
    config: () => normalizeUnified(readConfig()),
    raw: readConfig,
    registry() { return buildRegistry({ config: readConfig(), accounts: Array.isArray(accounts) ? accounts : [], login: hasLogin, credentialPresent, now }); },
    seatForAccount(account) { return seatForAccount(this.registry(), account); },
    options({ currentSeat = null, allowMetered = false } = {}) { return moveOptions(this.registry(), { currentSeat, allowMetered }); },
    validate(args) { return validateMove(this.registry(), args); },
    capabilityTable() { return capabilityTable(this.registry()); },
    launch(seatId, opts = {}) { return resolveLaunch(this.registry(), seatId, { accounts, ...opts }); },
  };
}

export const unifiedConfigFile = (stateDir) => join(stateDir, 'unified-sessions.json');

const shellQuote = (value) => `'${String(value).replaceAll("'", "'\\''")}'`;

// Build a per-task gateway command. Models and effort are CLI arguments so the process verifier can confirm the
// requested selection; compatible-provider credentials are read from a key file only after the child starts.
// seatId tags the process (GHOSTY_UNIFIED_SEAT) so the dashboard knows its seat without a move record (a session started
// on a seat); extraArgs (e.g. the first prompt) go after the model and effort arguments.
export function buildGatewayLaunchCommand({ executor, baseUrl, model, effort = null, claudeCommand, keyFile = null, settingsFile = null, seatId = null, extraArgs = '', compactWindow = 524288 } = {}) {
  if ((!baseUrl && executor !== 'anthropic-api-key') || !model || !claudeCommand) throw new Error('gateway launch needs a base URL, model and Claude command');
  if (seatId != null && !SEAT_RE.test(String(seatId))) throw new Error('invalid seat id');
  const tag = seatId ? ` ${SEAT_ENV}=${shellQuote(seatId)}` : '';
  const selectedArgs = ` --model ${shellQuote(model)}${effort ? ` --effort ${shellQuote(effort)}` : ''}${extraArgs || ''}`;
  const unset = `env -u ANTHROPIC_API_KEY -u ANTHROPIC_AUTH_TOKEN -u ANTHROPIC_BASE_URL -u ANTHROPIC_CUSTOM_HEADERS -u CLAUDE_CONFIG_DIR -u GHOSTY_CLAUDE_ACCOUNT${tag}`;
  // An Anthropic API seat: the settings file's apiKeyHelper reads the key file at launch (same as `cbsession -b NAME`).
  if (executor === 'anthropic-api-key') {
    if (!settingsFile) throw new Error('API key launch needs a settings file with an apiKeyHelper');
    return `${unset} ${claudeCommand} --settings ${shellQuote(settingsFile)}${selectedArgs}`;
  }
  if (executor === 'claude-code-proxy') {
    const env = [
      '-u ANTHROPIC_API_KEY', '-u ANTHROPIC_AUTH_TOKEN', '-u ANTHROPIC_BASE_URL', '-u ANTHROPIC_CUSTOM_HEADERS', '-u CLAUDE_CONFIG_DIR', '-u GHOSTY_CLAUDE_ACCOUNT',
      ...(seatId ? [`${SEAT_ENV}=${shellQuote(seatId)}`] : []),
      `ANTHROPIC_BASE_URL=${shellQuote(baseUrl)}`, 'ANTHROPIC_AUTH_TOKEN=unified-proxy',
      `ANTHROPIC_MODEL=${shellQuote(model)}`, `ANTHROPIC_SMALL_FAST_MODEL=${shellQuote(model)}`,
      'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1',
    ].join(' ');
    return `env ${env} ${claudeCommand}${selectedArgs}`;
  }
  if (executor === 'anthropic-compatible-key') {
    if (!keyFile) throw new Error('compatible API launch needs a protected key file');
    const defaults = [
      `ANTHROPIC_DEFAULT_SONNET_MODEL=${shellQuote(model)}`,
      `ANTHROPIC_DEFAULT_OPUS_MODEL=${shellQuote(model)}`,
      `ANTHROPIC_DEFAULT_HAIKU_MODEL=${shellQuote(model)}`,
      `CLAUDE_CODE_AUTO_COMPACT_WINDOW=${Number(compactWindow) || 524288}`,   // the seat's context (OpenRouter models are ~128k)
      ...(effort ? [] : ['CLAUDE_CODE_EFFORT_LEVEL=max']),
    ].join(' ');
    const inner = `export ANTHROPIC_AUTH_TOKEN="$(cat -- ${shellQuote(keyFile)})"; exec ${claudeCommand}${selectedArgs}`;
    return `${unset} ANTHROPIC_BASE_URL=${shellQuote(baseUrl)} ANTHROPIC_MODEL=${shellQuote(model)} ANTHROPIC_SMALL_FAST_MODEL=${shellQuote(model)} ${defaults} CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 bash -c ${shellQuote(inner)}`;
  }
  // Prepaid Vercel AI Gateway: the child shell reads AI_GATEWAY_API_KEY from the protected key file at launch, exports it
  // as ANTHROPIC_AUTH_TOKEN and clears ANTHROPIC_API_KEY (Claude Code prefers a non-empty API key over the auth token).
  // The key value never appears in the command text, logs or the launch script.
  if (executor === 'ai-gateway') {
    if (!keyFile) throw new Error('AI Gateway launch needs a protected key file');
    const defaults = [
      `ANTHROPIC_DEFAULT_SONNET_MODEL=${shellQuote(model)}`,
      `ANTHROPIC_DEFAULT_OPUS_MODEL=${shellQuote(model)}`,
      `ANTHROPIC_DEFAULT_HAIKU_MODEL=${shellQuote(model)}`,
      `CLAUDE_CODE_AUTO_COMPACT_WINDOW=${Number(compactWindow) || 524288}`,
      'CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY=1',
      // Moderate default effort for prepaid gateway runs (max spent credits mostly on thinking); --effort overrides it.
      ...(effort ? [] : ['CLAUDE_CODE_EFFORT_LEVEL=medium']),
    ].join(' ');
    // Parse the key line the same way ai-gateway.js parseGatewayKeyEnv does: optional `export`, whitespace, one matching
    // pair of surrounding quotes, no trimming inside the value. The value is only ever in the child's environment.
    const inner = String.raw`v=$(sed -n -e 's/^[[:space:]]*export[[:space:]]*//' -e 's/^[[:space:]]*AI_GATEWAY_API_KEY[[:space:]]*=[[:space:]]*//p' ${shellQuote(keyFile)} | head -n 1 | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' -e "s/^'\(.*\)'$/\1/" -e 's/^"\(.*\)"$/\1/' | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//'); if [ -z "$v" ]; then echo 'ai-gateway: no AI_GATEWAY_API_KEY in the key file' >&2; exit 3; fi; export ANTHROPIC_AUTH_TOKEN="$v"; unset v AI_GATEWAY_API_KEY; export ANTHROPIC_API_KEY=''; exec ${claudeCommand}${selectedArgs}`;
    return `${unset} ANTHROPIC_BASE_URL=${shellQuote(baseUrl)} ANTHROPIC_MODEL=${shellQuote(model)} ANTHROPIC_SMALL_FAST_MODEL=${shellQuote(model)} ${defaults} CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 bash -c ${shellQuote(inner)}`;
  }
  // A subscription-login seat: the settings file's apiKeyHelper prints the CLI's current token; Claude Code calls it again
  // every 5 minutes and on a 401, so a refreshed login is picked up without restarting the session.
  if (executor === 'anthropic-compatible-login') {
    if (!settingsFile) throw new Error('subscription login launch needs a settings file with an apiKeyHelper');
    const defaults = [
      `ANTHROPIC_DEFAULT_SONNET_MODEL=${shellQuote(model)}`,
      `ANTHROPIC_DEFAULT_OPUS_MODEL=${shellQuote(model)}`,
      `ANTHROPIC_DEFAULT_HAIKU_MODEL=${shellQuote(model)}`,
      `CLAUDE_CODE_AUTO_COMPACT_WINDOW=${/\[1m\]$/.test(model) ? 1000000 : 524288}`,
      'CLAUDE_CODE_API_KEY_HELPER_TTL_MS=300000',
    ].join(' ');
    return `${unset} ANTHROPIC_BASE_URL=${shellQuote(baseUrl)} ANTHROPIC_MODEL=${shellQuote(model)} ANTHROPIC_SMALL_FAST_MODEL=${shellQuote(model)} ${defaults} CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 ${claudeCommand} --settings ${shellQuote(settingsFile)}${selectedArgs}`;
  }
  throw new Error(`unsupported gateway executor: ${executor || 'none'}`);
}
