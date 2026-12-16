// Small API pieces the manager agent needs (TASK-44): who did an action, and the alert endpoint.
// Kept apart from server.js (which starts listening on import) so they can be unit-tested.

import { isLoopback, TOKEN_HEADER } from './reporter.js';
import { basename } from 'node:path';

export const ACTOR_MAX = 40;
export const DEFAULT_ACTOR = 'owner';

// The optional `by` of a request body: who acted. Default 'owner' (the UI never sends it); the manager
// agent passes 'manager-agent'. Anything but a short non-empty string is a 400.
export function actorOf(body) {
  const v = body && typeof body === 'object' ? body.by : undefined;
  if (v === undefined || v === null) return DEFAULT_ACTOR;
  if (typeof v !== 'string' || !v.trim() || v.trim().length > ACTOR_MAX) throw Object.assign(new Error(`by must be a string of 1..${ACTOR_MAX} characters`), { status: 400 });
  return v.trim();
}

export const UNNAMED_ACTOR = 'unnamed';
// The dashboard itself: a person's browser posting from this dashboard's own page. Both signs together, as each alone was a script:
// manager-watch.sh set the Origin header from curl. A headless browser is automation, never the owner. There is no login, so a program
// that copies both still passes: this stops a script that left its name out, not one that imitates the dashboard.
export function fromDashboard(headers = {}) {
  const ua = String(headers['user-agent'] || '');
  if (!/Mozilla\//.test(ua) || /HeadlessChrome/i.test(ua)) return false;
  try { return new URL(headers.origin).host === headers.host; } catch { return false; }
}
// Who a request comes from, on every route that can type into a pane: its `by`, else the owner only for the dashboard itself.
export function senderOf(headers, body) {
  if (body?.by !== undefined && body.by !== null) return actorOf(body);
  return fromDashboard(headers) ? DEFAULT_ACTOR : UNNAMED_ACTOR;
}

// ---- Pane process-tree: which agent (if any) is the pane running? ----
// Pure (no I/O). Server.js feeds processTable() into agentFromTree() via liveAgentOf();
// the policy layer below treats its `{agent, cmd}` return as "live" and its `null` as "no agent".
const AGENT_BINS = [
  [/^claude(?:-code)?$/, 'claude', 'claude'],
  [/^codex(?:-cli)?$/, 'codex', 'codex'],
  [/^minimax-code$/, 'minimax', 'minimax-code'],
  [/^mcode$/, 'minimax', 'mcode'],
  [/^opencode$/, 'opencode', 'opencode'],
];
const WRAPPERS = new Set(['node', 'nodejs', 'bun', 'python', 'python3', 'bash', 'sh', 'env']);

export function agentFromArgs(argline, bins = AGENT_BINS) {
  const toks = argline.split(/\s+/).filter(Boolean);
  const cand = [toks[0]];
  if (toks[0] && WRAPPERS.has(basename(toks[0]))) {
    for (const t of toks.slice(1, 4)) if (!t.startsWith('-')) cand.push(t);
  }
  for (const c of cand) {
    const b = basename(c || '');
    for (const [re, agent, cmd] of bins) if (re.test(b)) return { agent, cmd };
  }
  return null;
}

// Pure policy: should the server refuse a typed send to this pane from this actor?
// The owner (default actor) is ALWAYS allowed — Ghosty is also a terminal, shells and
// scripts included. The owner check is first and unconditional, so a dashboard send
// (no `by`) or an explicit `by: 'owner'` always returns null, even on a script-busy
// pane where the owner might want to Ctrl-C the loop. Any non-owner actor is refused
// when `live` is null (no agent TUI in the pane) or when the pane is being driven by
// a script (a script-wrapped `claude -p` / `mcode exec` turn, or a `sleep` under a
// bash script) — typing into a script-driven pane lands in the terminal input and
// gets read by bash as commands. Return value: null when allowed, otherwise a short
// reason (logged as the `reason` of the send-refused event in manager.js).
export function shouldRefuse({ by, live, scriptBusy = false }) {
  // Owner bypass — must come before every other check, including scriptBusy.
  if (by === DEFAULT_ACTOR) return null;
  // Non-owner actors need a live agent TUI in the pane.
  if (!live) return 'no claude/codex/minimax process running in the pane';
  // Non-owner actors are refused on script-driven panes.
  if (scriptBusy) return 'pane is being driven by a script (claude -p / mcode exec / sleep under bash)';
  return null;
}

// ---- Loop-wait detection (display only) ----
// The Claude Code Stop hook reports background tasks / scheduled crons (status.reporter).
// MiniMax (mcode) and Codex do not run a hook, but their pane footer rotates a
// background-work marker while the turn is over. Treat the last ~6 non-blank lines of
// the pane as a footer: a `N background active` count, a `… Running Nm` / spinner, or a
// `Tasks · 1 background active` line counts. Pure, no I/O.

// "\bN background active\b" tolerates "Tasks · 1 background active" (the MiniMax footer)
// and Codex's "1 background task" variants, and the inline `… · 2 background active · …` form.
const PANE_BG_COUNT_RE = /\b\d+\s+background\s+(?:active|tasks?)\b/i;
// Claude Code's own footer: "· 1 shell · ↓ to manage" and "✻ Cooked for 7m · 1 shell still running" (a background Bash the turn left behind).
// The count can be a list, "1 shell, 1 monitor" (owner 2026-11-30: that session's running turn showed grey).
const PANE_SHELL_RE = /\b\d+\s+shells?(?:\s*,\s*\d+\s+(?:local\s+)?(?:monitors?|agents?|tasks?))*(?:\s+(?:still\s+running\b|·\s*↓\s*to manage|$)|\s*·\s*↓)/i;
// "Running 14min50s", "Running 3s", Codex's "… Running 5m" inline.
const PANE_RUNNING_RE = /\bRunning\s+\d+(?:[hms])/i;
// Inline spinner glyphs (Codex uses ⠇ ⠋ ⠙ …).
const PANE_SPINNER_RE = /[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]\s+\S/;

// opts.shell false: leave Claude's own "1 shell" footer out (it has its own flag, paneShellOf, which a STATUS: done line outranks)
export function paneBackgroundOf(plain, { shell = true } = {}) {
  if (!Array.isArray(plain) || plain.length === 0) return false;
  // Strip ANSI, look at the last ~6 non-blank lines. NOISE has already been removed by
  // plainLines() upstream, so spinners and the footer are still here.
  const tail = plain.filter((l) => String(l || '').trim()).slice(-6);
  for (const l of tail) {
    if (PANE_BG_COUNT_RE.test(l)) return true;
    if (PANE_RUNNING_RE.test(l) || (shell && PANE_SHELL_RE.test(l))) return true;
    if (PANE_SPINNER_RE.test(l)) return true;
  }
  return false;
}

// --- Script-loop detection (process tree) ---
// A tmux pane whose foreground process tree runs a non-interactive agent turn
// (`claude -p ...`, `claude --print ...`, or `mcode` with a one-shot flag) or a `sleep`
// under a bash script is still doing work, even when the screen shows no agent prompt.
// The agent pane itself is fine; this catches the wrappers that scripts hang in.
// table = { children: Map<ppid, pid[]>, args: Map<pid, string> } (server.js processTable()).
// depth <= 8 mirrors agentFromTree/claudePidsUnder.
const BASH_BIN = /^(?:\/usr)?(?:\/bin)?\/(?:bash|sh)\b|^(?:bash|sh)\b/;
const CLAUDE_PRINT = /(?:^|\/)claude(?:-code)?\s+(?:-p\b|--print\b)/;
const MCODE_PRINT = /(?:^|\/)mcode\s+(?:-p\b|--print\b|exec\b)/;
const OPENCODE_PRINT = /(?:^|\/)opencode\s+run(?:\s|$)/;   // a one-shot: no input box to type into
const SLEEP_RE = /^(?:\/usr)?(?:\/bin)?\/sleep\s+\d|^sleep\s+\d/;

export function scriptBusyOf(panePid, table) {
  if (!panePid || !table || !table.children || !table.args) return false;
  const seen = new Set();
  // Breadth-first walk: track whether the current process has a bash/sh script ancestor,
  // so a `sleep N` deep in the tree only counts when a script is driving it.
  let level = [{ pid: panePid, underBash: false }];
  for (let d = 0; d < 8 && level.length; d++) {
    const next = [];
    for (const { pid, underBash } of level) {
      if (seen.has(pid)) continue;
      seen.add(pid);
      const a = String(table.args.get(pid) || '');
      if (a) {
        // a non-interactive `claude -p` / `claude --print` turn (printed output, not REPL)
        if (CLAUDE_PRINT.test(a)) return true;
        // a MiniMax one-shot: `mcode -p`, `mcode exec ...`, or `mcode --print`
        if (MCODE_PRINT.test(a) || OPENCODE_PRINT.test(a)) return true;
        // a `sleep N` under a bash script ancestor (a script's `do_wait` step)
        if (SLEEP_RE.test(a) && underBash) return true;
      }
      const kids = table.children.get(pid) || [];
      const childUnderBash = underBash || BASH_BIN.test(a);
      for (const c of kids) next.push({ pid: c, underBash: childUnderBash });
    }
    level = next;
  }
  return false;
}

// Returns true if the process tree rooted at panePid contains an interactive agent TUI
// (a claude / codex / mcode process whose args are NOT -p/--print/exec). Used to keep
// scriptBusy from flagging an interactive REPL that happens to have a background
// mcode exec worker or sleep in the same tree. The combined "script-driven" check
// in server.js is `scriptBusyOf(...) && !interactiveAgentOf(...)`, so an interactive
// session that launched its own helpers stays messageable; a script-driven pane
// with no interactive TUI stays guarded.
export function interactiveAgentOf(panePid, table) {
  if (!panePid || !table || !table.children || !table.args) return false;
  const seen = new Set();
  let level = [panePid];
  for (let d = 0; d < 8 && level.length; d++) {
    const next = [];
    for (const pid of level) {
      if (seen.has(pid)) continue;
      seen.add(pid);
      const a = String(table.args.get(pid) || '');
      if (a) {
        // agentFromArgs returns { agent, cmd } for a claude/codex/mcode (possibly wrapped).
        // An agent process is interactive unless its args include -p/--print/exec — the same
        // print/exec patterns scriptBusyOf uses, so the two helpers agree on what counts as
        // "non-interactive" (scriptBusyOf would flag the same line as busy).
        const agent = agentFromArgs(a);
        if (agent && !CLAUDE_PRINT.test(a) && !MCODE_PRINT.test(a) && !OPENCODE_PRINT.test(a)) return true;
      }
      const kids = table.children.get(pid) || [];
      for (const c of kids) next.push(c);
    }
    level = next;
  }
  return false;
}

export const ALERT_PRIORITIES = ['min', 'low', 'default', 'high', 'urgent'];
export const ALERT_MAX_PER_HOUR = 10;

// POST /api/alert {title, body, url?, priority?, tag?}: the manager agent's own channel to the owner.
// Loopback peers + the reporter token only; goes through the normal alert() (debounce, feed, Web Push, ntfy);
// at most ALERT_MAX_PER_HOUR calls per hour. handle() is async and returns { status, body }; readBody() is only called after the peer and token check.
export function createAlertApi({ alert, tokenOk, now = Date.now, maxPerHour = ALERT_MAX_PER_HOUR } = {}) {
  const calls = [];
  const bad = (status, error) => ({ status, body: { ok: false, error } });
  return {
    async handle({ remoteAddress, headers = {}, readBody }) {
      if (!isLoopback(remoteAddress)) return bad(403, 'loopback only');
      if (!tokenOk(headers[TOKEN_HEADER])) return bad(401, 'bad token');
      const body = await readBody();
      const b = body && typeof body === 'object' ? body : {};
      if (typeof b.title !== 'string' || !b.title.trim() || b.title.length > 120) return bad(400, 'title must be a string of 1..120 characters');
      if (typeof b.body !== 'string' || !b.body.trim() || b.body.length > 1000) return bad(400, 'body must be a string of 1..1000 characters');
      if (b.url != null && (typeof b.url !== 'string' || b.url.length > 300 || !/^(\/|https?:\/\/)/.test(b.url))) return bad(400, 'url must start with / or http(s)://');
      if (b.priority != null && !ALERT_PRIORITIES.includes(b.priority)) return bad(400, `priority must be one of: ${ALERT_PRIORITIES.join(', ')}`);
      if (b.tag != null && (typeof b.tag !== 'string' || b.tag.length > 60)) return bad(400, 'tag must be a string of at most 60 characters');
      const t = now();
      while (calls.length && t - calls[0] >= 3600e3) calls.shift();
      if (calls.length >= maxPerHour) return bad(429, `at most ${maxPerHour} alerts per hour`);
      calls.push(t);
      const tag = b.tag || 'manager-agent';
      const sent = alert(`manager-agent:${b.tag || b.title}`, {
        title: b.title.trim(), body: b.body, url: b.url || '/', tag, priority: b.priority || 'default', ntfyTags: 'robot',
      });
      return { status: 200, body: { ok: true, sent, ...(sent ? {} : { debounced: true }) } };
    },
  };
}

// Claude Code's footer line "  Fable 5.2 wk 80%" / "  Opus 5.5 5h 2% wk 0%": the model name, searched in the last 40 lines because subagent
// lines listed under it push it out of the 12-line window (the dock then showed only "Claude"). Anchored on the usage part so a sentence
// that starts with a model name is not taken for it.
const FOOTER_MODEL_RE = /^\s*((?:Opus|Sonnet|Haiku|Fable)\s+\d+(?:\.\d+)?)\s+(?:\d+h\s+\d+%\s+)?wk\s+\d+%/;
export function footerModelOf(lines) {
  if (!Array.isArray(lines)) return null;
  let found = null;
  for (const l of lines.slice(-40)) { const m = FOOTER_MODEL_RE.exec(String(l)); if (m) found = m[1]; }
  return found;
}

// The footer's context-left percentage and model, from the last lines of a pane (server.js). Lives here, not in server.js,
// so a test can read it without server.js's listen-on-import binding the live port (test/send-guard.test.js).
export function footerInfo(lines) {
  const foot = lines.slice(-12).join('\n');
  let contextLeft = null, model = null, strict = null;
  let m = foot.match(/Context (\d+)% left/i) || foot.match(/(\d+)%\s+context left/i) || foot.match(/Context left until auto-compact:\s*(\d+)%/i) || foot.match(/auto-compact[^\n]*?(\d+)%/i);
  if (m) contextLeft = Number(m[1]);
  const own = footerModelOf(lines);   // Claude Code's own footer line, found even when subagent lines push it out of the last 12
  const mcode = foot.match(/✦\s*((?:M\d[\w.-]*|minimax[\w.-]*|DeepSeek-Flash[\w.-]*))/i);
  const gpt = foot.match(/\b(gpt-[\w.-]+)/i);
  const fam = foot.match(/\b((?:opus|sonnet|haiku|fable)(?:[ -]\d+(?:[.-]\d+)?)?)/i);
  const vendor = foot.match(/\b([a-z][a-z0-9-]*\/(?:[a-z0-9]+(?:[-._+/][a-z0-9]+)*)(?::free)?)\b/i);
  m = own ? [own, own] : mcode || gpt || fam || vendor;
  if (m) model = m[1].includes('/') ? m[1] : m[1].replace(/-(\d+)-(\d+)$/, ' $1.$2').replace(/-/g, ' ');
  // `strict` is the model when the footer names one for sure. The loose `model` above is not always a model: it once read
  // "home/<user>" out of a path and the session list showed a user name where the model belongs (owner 2026-12-03).
  if (own) strict = own;
  else if (mcode) strict = mcode[1];
  else if (gpt) strict = gpt[1];
  else if (fam) strict = fam[1];
  else if (vendor && isProviderModel(vendor[1])) strict = vendor[1];   // a vendor id with a version in it ("opencode/glm-5.3")
  return { contextLeft, model, strict };
}

// A model id is never a path: a pane's "home/<user>" was read as one and the list showed the user name (owner 2026-12-03).
const PATH_SEGMENTS = /^(?:home|users|var|usr|etc|tmp|opt|root|mnt|srv|proc|sys|dev|run|media|private|volumes|workspace|workspaces|projects|project|repos|repo|src|lib|bin|doc|docs|data|code)$/i;
export function isPathLikeModel(s) {
  const v = String(s || '').trim();
  if (!v) return true;
  if (v.startsWith('/') || v.startsWith('./') || v.startsWith('../') || v.startsWith('~')) return true;
  return PATH_SEGMENTS.test(v.split('/')[0]);
}

// A vendor id in a pane is a model only when its first segment is a model provider we know. Without that rule the footer
// regex took any "word/word with a digit" for a model and the list badge kept the last segment: a pane printing
// "https://.../mavis/api/v1/llm" showed "LLM" and "vpt-nipogi/DEVICE7" showed "DEVICE7" (owner 2026-12-04, regression).
const MODEL_PROVIDERS = new Set(['openrouter', 'opencode', 'opencode-go', 'minimax', 'anthropic', 'openai', 'google', 'nvidia',
  'z-ai', 'moonshotai', 'deepseek', 'mistralai', 'meta-llama', 'qwen', 'x-ai', 'cohere', 'together', 'groq', 'fireworks',
  'cerebras', 'gemini', 'perplexity', 'amazon', 'microsoft', 'liquid', 'nousresearch', 'bytedance', 'baidu', 'alibaba']);
function isProviderModel(v) {
  const s = String(v || '').trim();
  return MODEL_PROVIDERS.has(s.split('/')[0].toLowerCase()) && /\d/.test(s) && !isPathLikeModel(s);
}

// The model an agent was started with: Claude Code takes "--model x", the other CLIs "-m x". Null when it was started
// without one (the CLI then uses its own default). The command line of a session carries its prompt after the flags, so
// only the first flags count: a prompt that mentions "--model" is not a launch flag.
const MODEL_FLAG_RE = /^(?:--model|-m)(?:=(.*))?$/;
export function modelOfArgs(argline) {
  if (!argline) return null;
  const toks = String(argline).split(/\s+/).filter(Boolean).slice(0, 24);
  for (let i = 0; i < toks.length; i++) {
    const m = MODEL_FLAG_RE.exec(toks[i]);
    if (!m) continue;
    const v = m[1] !== undefined ? m[1] : toks[i + 1];
    if (!v || v.startsWith('-')) return null;
    const clean = v.replace(/^["']|["']$/g, '');
    // A seat model can carry a context tag: "MiniMax-M3[1m]" (the [1m] makes Claude Code use the real 1M window). The
    // brackets used to fail this check, so the launched model was dropped and the badge fell back to a pane guess (owner
    // 2026-12-04: two new sessions showed "LLM" and "DEVICE7").
    if (!/^[A-Za-z0-9][\w.:+@/\[\]-]*$/.test(clean)) return null;
    // A plain family word ("sonnet") is a model only where a launch flag sits: further down the command line it is a
    // word of the prompt, not the model of the session.
    if (/^[A-Za-z]+$/.test(clean) && i > 3) return null;
    return clean;
  }
  return null;
}

// The model a session runs (owner 2026-12-03: the session list shows the model in use). What the agent was started with is
// the truth ("--model MiniMax-M3", "-m gpt-6.1-sol"); Claude Code's own footer names the same model in a friendlier way
// ("sonnet" -> "Sonnet 5.5"), so that wins for a family name. A loose footer guess is never used: it can be a path.
export function sessionModelOf({ args, footerModel } = {}) {
  const launched = modelOfArgs(args);
  if (launched) {
    if (/^(?:opus|sonnet|haiku|fable)$/i.test(launched)) {
      const fam = String(footerModel || '').trim();
      if (/^(?:opus|sonnet|haiku|fable)\b/i.test(fam)) return fam;
      return launched[0].toUpperCase() + launched.slice(1);
    }
    return launched;
  }
  const guess = String(footerModel || '').trim();
  return guess && !isPathLikeModel(guess) ? guess : null;
}

export function opencodeModelOfArgs(argline) {
  if (!argline) return null;
  const m = String(argline).match(/-m\s+(?:'([^']+)'|"([^"]+)"|(\S+))/);
  return m ? m[1] ?? m[2] ?? m[3] : null;
}

// Claude Code's footer says a background shell is still running ("1 shell · ↓ to manage"): shown as working, but never over a STATUS: done line.
export function paneShellOf(plain) {
  if (!Array.isArray(plain) || plain.length === 0) return false;
  return plain.filter((l) => String(l || '').trim()).slice(-6).some((l) => PANE_SHELL_RE.test(l));
}

// A headless browser (Playwright / Puppeteer: "HeadlessChrome" in the user agent) never resizes a live session's pane (2026-11-27: a verify run
// opened the dashboard on the live server and shrank four live panes, the MiniMax manager included, to 60x12; 2026-10-06 one such resize crashed
// it). Throwaway `zz-` sessions stay resizable for UI repros; GHOSTY_HEADLESS_RESIZE=1 (a temp test server) turns the guard off. Pure.
export const isHeadless = (userAgent) => /\bHeadless(?:Chrome|Chromium)?\b/i.test(String(userAgent || ''));
export function headlessResizeRefused(userAgent, session, env = process.env) {
  return isHeadless(userAgent) && !/^zz-/.test(String(session || '')) && env.GHOSTY_HEADLESS_RESIZE !== '1';
}
// Nor does it save the layout (order, pins, groups, favorites): 2026-11-30 a verify run starred a project in the owner's real layout.json
// and relied on its own un-star to put it back. A script's own gate is opt-in (scripts/live_check.py); this holds without it.
// GHOSTY_HEADLESS_LAYOUT=1 (a temp test server) turns the guard off. Pure.
export const headlessLayoutRefused = (userAgent, env = process.env) => isHeadless(userAgent) && env.GHOSTY_HEADLESS_LAYOUT !== '1';
