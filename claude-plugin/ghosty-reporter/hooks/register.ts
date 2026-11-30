// ghosty-reporter: an observer. Every hook below calls next(e) and returns its result untouched (one exception:
// parked session notes are added to a prompt or a tool result as context);
// reporting is fire-and-forget after that (never awaited by the hook, except session.end), bounded by a short timeout, and swallows every error. If ghosty is
// down the session behaves exactly as without this plugin (after one failed try, nothing is sent for
// 30 s). Nothing is printed to the transcript.
import type { Register } from 'claude-code'
import { agentRows, cap, isSynthetic, leaseReleaseArgv, NOT_WAITING, payload, shouldRequireStatus, STATUS_REASON, taskRows, notesOf } from './report.ts'
import type { Identity, Note } from './report.ts'

const SEND_MS = 800        // longest a hook waits for ghosty
const SEND_END_MS = 300    // session.end shares a short wall-clock bound
const LEASE_MS = 2500      // longest session.end waits for the lease release (ssh to proxmox)
const DOWN_MS = 30_000     // after a failed send, stay quiet this long
// Two kinds of lost report are told again in the background, 2, 7, 17, 37 and 77 s later: "a message reached this session"
// (else the summary reminder lands on top of it; all tries fit ghosty's 2 min hold, done-check.js SUMMARY_HOLD_MS) and the end
// of a turn (else ghosty keeps the previous answer, or reads the screen).
const RETRY_MS = [2000, 5000, 10_000, 20_000, 40_000]
const NOTES_EVERY_MS = 60_000   // after a tool call, ask for parked notes at most this often (ghosty's guards run once a minute)

type State = { ident: Identity | null; tmuxTried: number; downUntil: number; lastAgents: string; url: string; headless: boolean; notesAt: number; moved: number }
const state: State = { ident: null, tmuxTried: 0, downUntil: 0, lastAgents: '', url: '', headless: false, notesAt: 0, moved: 0 }

async function identity($: any): Promise<Identity> {
  if (state.ident && (state.ident.session || state.tmuxTried >= 3)) return state.ident
  let session: string | null = null
  try {
    const pane = await $.env.get('TMUX_PANE')
    const inTmux = await $.env.get('TMUX')
    if (inTmux) {
      state.tmuxTried += 1
      const r = await $.process.run(
        pane ? ['tmux', 'display-message', '-p', '-t', pane, '#S'] : ['tmux', 'display-message', '-p', '#S'],
        { timeoutMs: 2000 },
      )
      if (r.exitCode === 0 && r.stdout.trim()) session = r.stdout.trim().split('\n')[0] ?? null
    }
  } catch { /* not in tmux, or tmux unavailable */ }
  let sessionId = ''
  let cwd = ''
  try { sessionId = await $.session.id() } catch { /* unknown */ }
  try { cwd = await $.session.cwd() } catch { /* unknown */ }
  state.ident = { session, sessionId, cwd }
  return state.ident
}

async function send($: any, body: unknown): Promise<string> {
  const base = (await $.env.get('GHOSTY_STATE_DIR')) || `${(await $.env.get('HOME')) ?? ''}/.local/state/ghosty`
  const tokenFile = (await $.env.get('GHOSTY_REPORTER_TOKEN_FILE')) || `${base}/reporter.token`
  const token = String(await $.fs.read(tokenFile)).trim()
  if (!token) return ''
  const url = (await $.env.get('GHOSTY_REPORTER_URL')) || state.url
  const r = await $.http.fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-ghosty-reporter-token': token },
    body: JSON.stringify(body),
  })
  if (!r.ok) throw new Error(`ghosty answered ${r.status}`)
  return String(r.text ?? '')
}

// One bounded exchange with ghosty: never throws, never waits longer than `ms`. -> its answer, or null when nothing came back.
async function report($: any, event: string, data: Record<string, unknown> = {}, agentId?: string, ms: number = SEND_MS): Promise<string | null> {
  try {
    const now = await $.clock.now()
    if (now < state.downUntil) return null
    const id = await identity($)
    // headless on every event: a `claude -p` child reports under the pane's name, and the server must not read it as that session
    const body = payload(event, id, now, state.headless ? { ...data, headless: true } : data, agentId)
    let late = false
    // Slow is not down: a send that answers after the bound ends the quiet period it caused. A cold start's first send takes
    // over 800 ms, and 30 s of silence then dropped the first turn's prompt and turn.end (bug-81f093be).
    const sent = send($, body).then(text => { if (late) state.downUntil = 0; return { text } }, () => null)
    const timeout = $.clock.sleep(ms).then(() => null, () => null)
    const ok = await Promise.race([sent, timeout])
    if (!ok) { late = true; state.downUntil = now + DOWN_MS }
    return ok ? ok.text : null
  } catch { return null }
}

// Sends `data` as `event` with its age (ms since `at`) until ghosty answers, while `wanted()` holds. Outside the quiet period,
// which stays as it is for everything a hook waits on.
async function tellLate($: any, event: string, at: number, data: Record<string, unknown>, wanted: () => boolean = () => true): Promise<void> {
  const id = await identity($)
  if (!id.session) return
  for (const wait of RETRY_MS) {
    await $.clock.sleep(wait)
    if (!wanted()) return
    const now = await $.clock.now()
    const sent = send($, payload(event, id, now, { ...data, ago: now - at })).then(() => true, () => false)
    if (await Promise.race([sent, $.clock.sleep(SEND_MS).then(() => false, () => false)])) return
  }
}

// A report of an arriving message (`prompt`, `peer.recv`). When it was skipped (quiet period) or failed, only the fact and
// its age are retried, as `heard`: the full event told late would restart ghosty's picture of the turn.
async function reportMessage($: any, event: string, data: Record<string, unknown>): Promise<void> {
  try {
    const at = await $.clock.now()
    if ((await report($, event, data)) !== null || state.headless) return
    await tellLate($, 'heard', at, {})
  } catch { /* silent */ }
}

// A report of the session's turn ending (`turn.end`, `stop`; both, since the first one's failure makes the quiet period skip
// the second). Retried as `late`, which ghosty applies only while nothing newer has arrived, and given up here as soon as a
// message reaches the session or it ends. `moved` is `state.moved` as it was when the turn ended.
async function reportEnd($: any, of: 'turn.end' | 'stop', data: Record<string, unknown>, moved: number): Promise<void> {
  try {
    const at = await $.clock.now()
    if ((await report($, of, data)) !== null || state.headless) return
    void tellLate($, 'late', at, { ...data, of }, () => state.moved === moved).catch(() => {})
  } catch { /* silent */ }
}

// Notes ghosty parked for this session (a rules change, an overlap: things that must not start a turn of their own).
// A headless child in the same tmux pane (`claude -p` run by a script) must not take the session's notes.
async function takeNotes($: any): Promise<Note[]> {
  try {
    if (state.headless || !(await identity($)).session) return []
    state.notesAt = await $.clock.now()
    return notesOf(await report($, 'notes.take'))
  } catch { return [] }
}

// A long turn gets no new prompt: a note parked meanwhile (an overlap before the commit) goes in after a tool call.
async function notesAfterTool<R extends { additionalContext?: string[] }>($: any, out: R, agentId: unknown): Promise<R> {
  try {
    if (agentId) return out   // the note is for the session, not for a subagent that may never act on it
    const now = await $.clock.now()
    if (now - state.notesAt < NOTES_EVERY_MS) return out
    state.notesAt = now       // claimed before any wait: parallel tool calls must not attach the same note twice
    const notes = await takeNotes($)
    if (!notes.length) return out
    void report($, 'notes.ack', { ids: notes.map(n => n.id) })
    return { ...out, additionalContext: [...(out.additionalContext ?? []), ...notes.map(n => n.text)] }
  } catch { return out }
}

// Fail open: no tmux, no ssh, no proxmox, a slow answer: the lease then simply stays (ghosty releases it later when the session is gone).
// A headless child (`claude -p` run by a script or by ghosty from inside a session's pane) inherits TMUX and would release
// the parent session's leases when it exits (bug-9f650428); only the pane's own interactive session releases them.
async function releaseLeases($: any, reason: unknown): Promise<void> {
  if (state.headless) return
  try {
    const argv = leaseReleaseArgv((await identity($)).session, reason)
    if (!argv) return
    const ran = $.process.run(argv, { timeoutMs: LEASE_MS }).then(() => true, () => false)
    const timeout = $.clock.sleep(LEASE_MS).then(() => null, () => null)
    await Promise.race([ran, timeout])
  } catch { /* silent */ }
}

async function snapshot($: any): Promise<void> {
  try {
    const rows = agentRows(await $.agent.list())
    const key = JSON.stringify(rows)
    if (key === state.lastAgents) return
    state.lastAgents = key
    await report($, 'agents', { agents: rows })
  } catch { /* silent */ }
}

export const register: Register = (on, options) => {
  state.url = String(options.url || 'http://127.0.0.1:7777/api/reporter/event')
  on('session.start', async ($, e, next) => {
    const out = await next(e)
    state.headless = e.isInteractive === false
    void report($, 'session.start', { surface: e.surface, interactive: e.isInteractive })
    return out
  })

  on('session.end', async ($, e, next) => {
    state.moved += 1
    const out = await next(e)
    // both bounded and in parallel; each swallows its own errors, so exiting is never delayed by more than LEASE_MS
    await Promise.all([report($, 'session.end', { reason: e.reason }, undefined, SEND_END_MS), releaseLeases($, e.reason)])
    return out
  })

  on('prompt.submit', async ($, e, next) => {
    state.moved += 1
    // Parked notes ride along with this real prompt, as context only the model reads. Acked once it entered: else they wait.
    const notes = e.command ? [] : await takeNotes($)
    const out = await next(notes.length ? { ...e, context: [...(e.context ?? []), ...notes.map(n => n.text)] } : e)
    if (notes.length && out.drop === undefined) void report($, 'notes.ack', { ids: notes.map(n => n.id) })
    // headless / origin: only a person's own prompt may count as the owner's words (suggestions.js fromPerson)
    void reportMessage($, 'prompt', { text: cap(e.text), midTurn: e.turnId !== undefined, synthetic: isSynthetic(e.text), headless: state.headless, origin: e.origin?.kind })
    return out
  })

  on('classic.PostToolUse', async ($, e, next) => notesAfterTool($, await next(e), e.agent_id))
  on('classic.PostToolUseFailure', async ($, e, next) => notesAfterTool($, await next(e), e.agent_id))

  // The model's turn ended: the exact final answer, why, and what it cost. A subagent's turn is tagged
  // with its agentId and is not the session's turn.
  on('turn.complete', async ($, e, next) => {
    const moved = state.moved
    const out = await next(e)
    // one background chain, so a failed report trips the quiet period before the snapshot tries
    void (async () => {
      const data = { text: cap(e.answer), reason: e.reason, durationMs: e.durationMs, usage: e.usage }
      if (e.agentId) await report($, 'turn.end', data, e.agentId)   // a subagent's turn only adds tokens: not retried
      else await reportEnd($, 'turn.end', data, moved)
      if (!e.agentId) await snapshot($)
    })()
    return out
  })

  // The Stop hook carries what turn.complete does not: whether background work is still in flight.
  on('classic.Stop', async ($, e, next) => {
    const moved = state.moved
    const out = await next(e)
    // One re-prompt for a missing STATUS line. Anything going wrong here lets the stop through unchanged.
    try {
      const id = await identity($)
      if (shouldRequireStatus(e as any, id.session)) return { ...out, block: STATUS_REASON }
    } catch { /* fail open */ }
    void reportEnd($, 'stop', {
      text: cap(e.last_assistant_message ?? ''),
      backgroundWork: (e.background_tasks ?? []).length,
      background: taskRows(e.background_tasks),
      crons: (e.session_crons ?? []).length,
    }, moved)
    return out
  })

  // Cross-session messages (TASK-58 C4 logging only): peer.send from a SendMessage tool call, peer.recv from an
  // inbound delivery whose origin is another session or teammate. A subagent's chatter is not session traffic — skip.
  on('session.send', async ($, e, next) => {
    const out = await next(e)
    if (e.agentId) return out
    void report($, 'peer.send', { to: String(e.to ?? '').slice(0, 200), text: cap(e.text) })
    return out
  })

  on('session.receive', async ($, e, next) => {
    const out = await next(e)
    if (e.agentId) return out
    if (e.origin?.kind !== 'peer' && e.origin?.kind !== 'peer-send-message') return out
    state.moved += 1
    void reportMessage($, 'peer.recv', { text: cap(e.text), kind: e.origin.kind })
    return out
  })

  on('classic.PermissionRequest', async ($, e, next) => {
    const out = await next(e)
    void report($, 'waiting', { kind: 'permission', message: cap(`Permission requested: ${e.tool_name}`, 500), tool: e.tool_name }, e.agent_id)
    return out
  })

  on('classic.Notification', async ($, e, next) => {
    const out = await next(e)
    if (!NOT_WAITING.has(e.notification_type)) {
      void report($, 'waiting', { kind: e.notification_type, message: cap(e.message, 1000) }, e.agent_id)
    }
    return out
  })

  on('agent.spawn', async ($, e, next) => {
    const out = await next(e)
    void snapshot($)
    return out
  })
  on('classic.SubagentStart', async ($, e, next) => {
    const out = await next(e)
    void snapshot($)
    return out
  })
  on('classic.SubagentStop', async ($, e, next) => {
    const out = await next(e)
    void snapshot($)
    return out
  })
  on('classic.TeammateIdle', async ($, e, next) => {
    const out = await next(e)
    void snapshot($)
    return out
  })
}
