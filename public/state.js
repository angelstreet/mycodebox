// Display state helpers (TASK-44 phase 7): shared by the top-bar summary,
// the status filter, and the per-session badges / sorting.
//
// A session blocked on a deploy shows as 'deploy' (violet) when its status has
// `deployWait`, except when it is already 'waiting' (a live needs-you prompt
// always wins) or 'offline'. Pure: no globals, no DOM, used from app.js and
// unit-tested in test/state.test.js.

import { displayModelName } from './model-names.js';

export const STATE_RANK = { waiting: 0, manager: 1, starter: 1, deploy: 2, done: 3, working: 4, idle: 5, offline: 6 };
export const STATE_LABEL = { working: 'working', waiting: 'needs you', manager: 'manager', starter: 'its starter', deploy: 'waiting deploy', done: 'done', idle: 'idle', offline: 'offline' };

// True when the turn ended but the session still has work coming:
//  - Claude's Stop hook reported background tasks or scheduled crons (status.reporter),
//  - the manager's own background_wait classification or a closing STATUS: waiting line (isSystemWait), or
//  - the pane footer shows an mcode/Codex background marker (status.paneBackground), or
//  - a script is still driving a `claude -p` / `sleep` child in the pane (status.scriptBusy).
// Display only: status.state is left untouched so the manager / auto-answer logic is unaffected.
// A closing "STATUS: waiting" line is never "done": the session is woken when the thing ends and goes on (its own test run, another session's
// merge, a lane request: owner 2026-11-28, one showed a blue done dot). Waiting for me is green/red, never this, so a wait that names no owner
// word reads as working. The one exception is a lane that already merged/deployed: see LANE_DONE_STATES below.
const OWNER_WORDS = /\b(?:you|your|owner|approval|approve|decision|decide|go-ahead|answer|permission|input|review|confirm|sign[- ]?off|credentials?|token)\b|\?/i;
// "waiting: approval of <branch>" is the lane's AI reviewer reading the request, not the owner (AGENTS.md: needs-owner once the owner has it): it reads as working (green).
const LANE_APPROVAL = /\bapproval of \S+/gi;
// "waiting: session <name> to confirm ..." waits on another session's work, not on the owner: same peer forms as stall.js waitsOnPeer
// (a hyphenated, non-manager name after session / worker / peer). Words like "confirm" / "review" in it name what the peer does
// (owner 2026-12-16: the wait on table-rows-single-line read blue done because of "confirm"). A line that names the owner or asks a question stays out.
// Without a label such as "session", require a session in the dashboard status map, not just a hyphenated word.
const PEER_WAIT = /^(?:(?:on|for)\s+)?(?:the\s+)?((?:(?:other|another)\s+)?(?:(?:worker|peer)\s+session|session|worker|peer)\s+)?[`'"]?([\w.-]*\w)/i;
const peerWait = (text, statuses) => {
  const match = PEER_WAIT.exec(text);
  if (!match) return false;
  const [, label, name] = match;
  return name.includes('-') && !/manager/i.test(name) && (label || (statuses && Object.hasOwn(statuses, name)))
    && !/\b(?:you|your|owner)\b|\?/i.test(text);
};
const isSystemWait = (stall, statuses) => stall.status === 'waiting' && stall.no_status !== true
  && (peerWait(stall.question || '', statuses) || !OWNER_WORDS.test((stall.question || '').replace(LANE_APPROVAL, '')));

// The routine success states a lane request ends in without waking the session (owner 2026-12-06). When the closing
// wait names that same integration and the lane is already here, the wait is over: the card reads done with no AI turn
// (owner 2026-12-08). Display only: status.state stays raw for the manager and the auto-answer rules.
const LANE_DONE_STATES = new Set(['merged', 'deployed', 'merged_ci_superseded']);

// An explicit "STATUS: done" closing line (stall.source 'rule', case 'done'): by our own status rules nothing of the session's is still
// running, so a reporter count of background tasks / crons does not outrank it (owner 2026-11-23: a session that said done for 33 min stayed
// green because the reporter still counted one task, while its claude process had no child at all). Real process signals still count.
const saidDone = (stall) => !!stall && stall.case === 'done' && stall.source === 'rule' && stall.no_status === false;

// A closing "STATUS: done / needs-owner / needs-manager / blocked / failed" line hands the turn to someone else: a background task the reporter still counts
// does not make it "working" (owner 2026-11-23: task250-small-model asked the owner a question and stayed green). Process signals still count.
const STOP_STATUS = new Set(['done', 'needs-owner', 'needs-manager', 'blocked', 'failed']);   // 'done' too (owner 2026-11-24: lol-first-waves-opus said STATUS: done, the reporter still counted 3 background tasks, the dot stayed green)
// The manager's own reading of the closing line counts too: after a ghosty restart no reporter report is left, only the pane's STATUS line.
const saidStop = (status) => (STOP_STATUS.has(status.lastTurn?.status) && status.lastTurn?.source === 'reporter')
  || (STOP_STATUS.has(status.stall?.status) && status.stall.no_status === false);

export function isLoopWaiting(status, statuses) {
  if (!status) return false;
  const r = status.reporter, stop = saidStop(status);
  return !!(
    (r && (r.backgroundWork > 0 || r.crons > 0) && !saidDone(status.stall) && !stop) ||
    (!stop && status.stall && (status.stall.case === 'background_wait' || status.stall.case === 'own_job_wait' || isSystemWait(status.stall, statuses))) ||
    status.paneBackground ||
    (status.paneShell && !saidDone(status.stall) && !stop) ||   // Claude's "1 shell" footer: a STATUS: done line outranks it (owner 2026-11-26: artifacts said done and stayed green)
    status.scriptBusy
  );
}

// A manager-started session stopped on a step only the owner can do (status.ownerStep, owner-step.js). A live prompt and open
// suggestions are the manager's to answer, and so is a line the needs-owner check judged technical (status.ownerStop), unless a
// question for it was filed.
const isOwnerStep = (st) => !!(st.managerStarted && st.ownerStep && !st.acceptedFinal && st.state !== 'working' && st.state !== 'waiting' && st.state !== 'offline'
  && st.suggestions?.state !== 'open' && (st.ownerStep === 'ask' || !st.ownerStop || st.ownerStop === 'owner'));

// Display state of one session given its raw status row.
export function displayState(status, statuses) {
  let s = (status && status.state) || 'offline';
  // "STATUS: needs-manager: <what the manager must do>": the turn is finished but the next step belongs to the AI manager,
  // so it reads as 'manager' (its own LED) instead of the blue 'done'. A live 'waiting' prompt and 'offline' still win.
  // An accepted-final result (status.acceptedFinal, final-accept.js) is answered: it no longer reads as the manager's turn (2026-11-29).
  const accepted = !!status?.acceptedFinal;
  if (s !== 'waiting' && s !== 'offline' && !accepted && status && status.stall && status.stall.case === 'needs_manager') s = 'manager';
  // Opus is answering its suggestions (suggestion-triage.js, owner 2026-11-27): it reads as working, not stuck and not the owner's turn; it is told within minutes.
  if (status?.suggestions?.state === 'triaging' && s !== 'offline' && status.state !== 'waiting') return 'working';
  // A done whose closing review lists open items is not a manager item (owner 2026-12-08: there is no manager to send it back or accept it):
  // it reads 'needs you'. A live spawner still answers it (the 'starter' branch below), a manager-started one stays with the manager
  // (manager-owned.js), and an accepted final stays done.
  const doneOpen = !accepted && !!status?.stall?.doneWithOpen?.length && !status?.starter && !status?.managerStarted;
  if (doneOpen && s !== 'offline' && status?.state !== 'working') return 'waiting';
  // Its stop is a step only the owner can do (owner 2026-11-30): it reads 'needs you'. 'manager' means the manager has something left to do.
  if (status && isOwnerStep(status)) return 'waiting';
  // Anything else of a session the manager started is the manager's: its prompt, technical needs-owner line or open suggestions.
  if (status?.managerStarted && s !== 'offline' && (s === 'waiting' || (s !== 'working' && (status.suggestions?.state === 'open' || (!accepted && (status.stall?.status === 'needs-owner' || status.stall?.status === 'needs-starter')))))) return 'manager';
  // A session spawned by a live agent session (status.starter, owner 2026-11-30) waits on that spawner: its prompt, any needs-* line or open suggestions.
  if (status?.starter && s !== 'offline' && (s === 'waiting' || (s !== 'working' && (status.suggestions?.state === 'open' || (!accepted && /^needs-(?:owner|manager|starter)$/.test(status.stall?.status || '')))))) return 'starter';
  // The closing wait names the session's own integration and the lane already merged/deployed it: the wait is over
  // and the harness does not wake it for a routine result (owner 2026-12-06). Show done, with no AI turn (owner
  // 2026-12-08). 'working', a live 'waiting' prompt and 'offline' keep winning, so the flip only makes a stale wait
  // read as finished; a real queued deploy still shows violet below.
  const laneDone = !!(status?.waitLane && LANE_DONE_STATES.has(status.waitLane.state)
    && status.stall?.status === 'waiting' && status.stall?.case === 'own_job_wait');
  const laneFinished = laneDone && status.state !== 'working' && status.state !== 'waiting' && status.state !== 'offline';
  if (laneFinished) s = 'done';
  // A finished turn that still waits on a scheduled wakeup (/loop, ScheduleWakeup) or on background tasks is not "done": it shows as working (green)
  if (s === 'done' && !laneFinished && isLoopWaiting(status, statuses)) s = 'working';
  // A script-wrapped `claude -p` / `sleep` child in the pane means the pane is still doing work, even when the raw
  // state classifier marked it idle. The reporter / paneBackground signals keep the old "idle stays idle" rule
  // (a finished turn waiting on a cron is still not actively working).
  else if (s === 'idle' && status && status.scriptBusy) s = 'working';
  // A suggestion the owner has not answered, or the reflection question not answered yet (status.suggestions, suggestions.js): never shown as done.
  // Open ones are the owner's turn (red).
  const held = status?.suggestions?.state;
  if (held && s !== 'waiting' && s !== 'offline' && s !== 'manager') {
    if (held === 'open' && status.state !== 'working') return 'waiting';
    // 'pending' (the reflection question not asked or answered yet) is not shown as working: a session that said STATUS: done reads done (owner 2026-11-26, again: four finished sessions stayed green for an hour); once the question is typed in it really works and turns green by itself
  }
  // 'waiting deploy' (violet) only for a deploy that is really queued or has a waiter in the lease registry; a session that merely
  // SAID it waits for one (a regex on its own text, kind 'said') keeps its real state, so it cannot flip purple <-> red
  const real = status && status.deployWait && status.deployWait.kind !== 'said';
  if (real && s !== 'waiting' && s !== 'offline' && s !== 'manager') return 'deploy';
  // The pane can be done while its declared wait is still open. Keep resolved waits blue,
  // but never use blue as the fallback for a wait we didn't recognize as background work.
  if (s === 'done' && !laneFinished && !accepted) {
    const stall = status.stall;
    const closing = stall?.status && stall.no_status !== true ? stall
      : status.lastTurn && { status: status.lastTurn.status, question: status.lastTurn.info };
    if (closing?.status === 'waiting') {
      if (isSystemWait(closing, statuses) || stall?.escalatedTo === 'manager') return 'working';
      return status.starter ? 'starter' : status.managerStarted ? 'manager' : 'waiting';
    }
  }
  return s;
}

// Convenience wrapper used by the page: name + status map -> display state.
export function displayStateOf(name, statusMap) {
  return displayState(statusMap && statusMap[name], statusMap);
}

// Push-feed predicate for the bell's unread badge. Routine items stay visible in the panel but don't
// inflate the count: a deploy that simply started or finished is noise; failed/skipped/orphaned deploys,
// approval requests, and non-deploy items (asks, credits, quota, disk, ...) still count. Pure helper used
// from app.js (badge + muted style) and unit-tested in test/state.test.js.
export function isRoutineAlert(item) {
  if (!item || typeof item !== 'object') return false;
  const tag = typeof item.tag === 'string' ? item.tag : '';
  const title = typeof item.title === 'string' ? item.title : '';
  if (!tag.startsWith('ghosty-deploy-')) return false;
  // Real titles: "deploy <env> <scope> started" or "... done", optionally "done (<version>)"; a ", N host(s) skipped" suffix makes it count.
  return /\b(started|done( \([^)]*\))?)$/.test(title);
}
// Why a session reads 'manager': the STATUS needs-manager text, or "said done, not fully confirmed: ..." for a done with open items.
// '' when the session is not a manager item or the server sent no reason (2026-11-28, triage: the card said manager without why).
export function managerReasonOf(status) {
  if (status && displayState(status) === 'starter') { const q = String(status.stall?.starterAsk || status.stall?.managerAsk || status.stall?.question || '').replace(/\s+/g, ' ').trim(); return `needs ${status.starter}${q ? `: ${q}` : ''}`; }
  if (!status || displayState(status) !== 'manager') return '';
  const a = String(status.stall?.managerAsk || '').replace(/\s+/g, ' ').trim();
  return a ? `for the AI reviewer, not for you: ${a}` : '';   // owner 2026-12-06: no manager runs, the AI review chain (Opus first for a done) acts
}

// The badge of a row in the left list: the model the session runs, not the CLI name (owner 2026-12-03: with the unified seats
// every session runs Claude Code, so the word "claude" says nothing). A value that looks like a path is never a model (it
// once read "home/<user>" and the list showed the user name), and a session whose model is unknown keeps its CLI name.
// The path rule mirrors isPathLikeModel in api-extras.js (the server side keeps the same guard).
const PATH_SEGMENTS = /^(?:home|users|var|usr|etc|tmp|opt|root|mnt|srv|proc|sys|dev|run|media|private|volumes|workspace|workspaces|projects|project|repos|repo|src|lib|bin|doc|docs|data|code)$/i;
function pathLikeModel(v) {
  if (v.startsWith('/') || v.startsWith('./') || v.startsWith('../') || v.startsWith('~')) return true;
  return PATH_SEGMENTS.test(v.split('/')[0]);
}
// A value with a slash is a model only when its first segment is a vendor we know (the mirror of isProviderModel in
// api-extras.js). Without it a stale pane guess such as "api/v1/llm" or "vpt-nipogi/DEVICE7" showed up as "LLM" /
// "DEVICE7" in the list (owner 2026-12-04, regression).
const MODEL_PROVIDERS = new Set(['openrouter', 'opencode', 'opencode-go', 'minimax', 'anthropic', 'openai', 'google', 'nvidia',
  'z-ai', 'moonshotai', 'deepseek', 'mistralai', 'meta-llama', 'qwen', 'x-ai', 'cohere', 'together', 'groq', 'fireworks',
  'cerebras', 'gemini', 'perplexity', 'amazon', 'microsoft', 'liquid', 'nousresearch', 'bytedance', 'baidu', 'alibaba']);
export function listBadgeLabel(model, agentLabel, max = 12) {
  const m = displayModelName(model, agentLabel);
  if (!m || pathLikeModel(m)) return agentLabel || '';
  if (m.includes('/') && !MODEL_PROVIDERS.has(m.split('/')[0].toLowerCase())) return agentLabel || '';
  // A seat model's context tag is not part of the name: "MiniMax-M3[1m]" reads as "MiniMax-M3" in the list.
  const bare = (m.includes('/') ? m.slice(m.lastIndexOf('/') + 1) : m.replace(/^claude-/, '')).replace(/\[[\w.]+\]$/, '');   // "minimax/MiniMax-M3" reads as "MiniMax-M3"
  // A bare MiniMax id says nothing on its own: the mcode footer reads "✦ M3" and the badge said just "M3" (owner 2026-12-03).
  const label = /^m\d/i.test(bare) ? `minimax-${bare}` : bare;
  return label.length > max ? `${label.slice(0, max - 1)}…` : label;
}

// The provider a model belongs to, for the colour code of a badge. It follows the model, not the CLI: with the unified
// seats a MiniMax model runs on the Claude CLI and wore the Claude orange (owner 2026-12-03: "minimax should be purple").
// The same for a DeepSeek session on the OpenCode Go seat: it runs on the Claude CLI and wore the orange, so its id
// names the provider and it wears the OpenCode green (owner 2026-12-04: "opencode badge deepseek should be green").
// The Vercel AI Gateway seat's Token Pass runs the OpenCode catalog id deepseek/deepseek-v4.1-flash (no opencode/
// prefix), so it wore the orange too (owner 2026-12-30, regression).
// '' when the model names no provider we know, so the CLI keeps its colour.
export function modelProvider(model) {
  const m = String(model || '').trim().toLowerCase();
  if (!m || pathLikeModel(m)) return '';
  if (/minimax|(^|\/)m\d|^deepseek-flash/.test(m)) return 'minimax';
  if (/^(claude|opus|sonnet|haiku|fable)/.test(m)) return 'claude';
  if (/^(gpt|codex|o\d)/.test(m)) return 'codex';
  if (/^opencode(-go)?\//.test(m) || /^deepseek\/deepseek-v4\.1-flash(?::free)?$/.test(m)) return 'opencode';
  return '';
}

// A session's full age for the single card's header: "40s", "12m", "3h 05m", "2d 4h 12m".
export function fmtAge(sec) {
  const t = Math.max(0, Math.floor(sec)), d = Math.floor(t / 86400), h = Math.floor(t % 86400 / 3600), m = Math.floor(t % 3600 / 60);
  if (t < 60) return `${t}s`;
  if (d) return `${d}d ${h}h ${String(m).padStart(2, '0')}m`;
  return h ? `${h}h ${String(m).padStart(2, '0')}m` : `${m}m`;
}

// The same age for the narrow left list, where the header's "3h 05m" does not fit the 38 px column
// (owner 2026-12-03: the list showed "14s" where the card said "27m"). Below an hour both read the same
// ("42s", "27m"); from an hour on the list drops the unit words: "3h05", "2d04h".
export function fmtAgeShort(sec) {
  const t = Math.max(0, Math.floor(sec)), d = Math.floor(t / 86400), h = Math.floor(t % 86400 / 3600), m = Math.floor(t % 3600 / 60);
  if (t < 60) return `${t}s`;
  if (t < 3600) return `${m}m`;
  if (t < 86400) return `${h}h${String(m).padStart(2, '0')}`;
  return `${d}d${String(h).padStart(2, '0')}h`;
}
