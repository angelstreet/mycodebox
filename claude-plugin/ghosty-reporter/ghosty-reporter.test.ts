import { expect, mock, test } from 'claude-code/testing'
import { cap, hasStatusLine, leaseReleaseArgv, shouldRequireStatus, TEXT_CAP } from './hooks/report.ts'
import { STATUS_WORDS } from './hooks/status-line.js'

const ENV = {
  TMUX: '/tmp/tmux-1000/default,1,0',
  TMUX_PANE: '%3',
  HOME: '/home/test',
  GHOSTY_REPORTER_URL: 'http://127.0.0.1:1/api/reporter/event',
}

// Reports are fire-and-forget: let them land before looking at what ghosty received.
const settle = () => new Promise<void>((r) => setTimeout(r, 30))

type Sent = { url: string; headers: Record<string, string>; body: any }

// The world beneath the plugin: env, clock, tmux, token file, ghosty. Returns what ghosty received.
function world(on: any, opts: { down?: boolean; env?: Record<string, string>; noToken?: boolean; notes?: { id: string; text: string }[]; tmux?: string; runs?: string[][]; receiveOk?: (e: any) => any; slow?: Promise<void> } = {}) {
  const sent: Sent[] & { attempts?: number; clock?: any } = []
  sent.attempts = 0
  mock.env(on, { ...ENV, ...(opts.env ?? {}) })
  const clock = mock.clock(on, { now: 1_000_000 })
  sent.clock = clock
  on('process.run', async (_$: any, e: any) => (opts.runs?.push(e.argv), { value: { exitCode: 0, stdout: e.argv?.[0] === 'tmux' ? `${opts.tmux ?? 'my-session'}\n` : '', stderr: '' } }))
  on('fs.read', async () => { if (opts.noToken) throw new Error('ENOENT'); return { value: 'tok-123\n' } })
  // the engine's own bottoms: what each event answers when nobody above changes it
  on('turn.complete', async (_$: any, e: any) => ({ text: e.answer }))
  on('prompt.submit', async (_$: any, e: any) => ({ text: e.text, ...(e.context ? { context: e.context } : {}) }))
  on('session.start', async (_$: any, e: any) => ({ cwd: e.cwd }))
  on('session.end', async (_$: any, e: any) => ({ sessionId: e.sessionId }))
  on('session.send', async () => ({ isDelivered: true }))
  on('session.receive', async (_$: any, e: any) => (opts.receiveOk ? opts.receiveOk(e) : { text: e.text }))
  on('agent.spawn', async () => ({ model: 'm' }))
  for (const c of ['PostToolUse', 'PostToolUseFailure', 'Stop', 'PermissionRequest', 'Notification', 'SubagentStart', 'SubagentStop', 'TeammateIdle']) on(`classic.${c}`, async () => ({}))
  on('http.fetch', async (_$: any, e: any) => {
    sent.attempts = (sent.attempts ?? 0) + 1
    if (opts.down) throw new Error('ECONNREFUSED')
    if (sent.attempts === 1 && opts.slow) await opts.slow
    sent.push({ url: e.url, headers: e.init?.headers ?? {}, body: JSON.parse(e.init?.body) })
    const take = JSON.parse(e.init?.body).event === 'notes.take'
    return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify({ ok: true, ...(take ? { notes: opts.notes ?? [] } : {}) }) } }
  })
  on('agent.list', async () => ({ value: [{ id: 'a1', type: 'Explore', status: 'running', description: 'look around', extra: 'x' }] }))
  return sent
}

test('turn.complete passes the answer through unchanged and reports the exact text with the tmux session', async ($, on) => {
  const sent = world(on)
  const r = await $.turn.complete({ answer: 'pong', durationMs: 5, isAborted: false, turnId: 't1', reason: 'answer' } as any)
  await settle()
  expect(r.text).toBe('pong')
  const ev = sent.find(s => s.body.event === 'turn.end')!
  expect(ev.body.text).toBe('pong')
  expect(ev.body.reason).toBe('answer')
  expect(ev.body.session).toBe('my-session')
  expect(ev.body.v).toBe(1)
  expect(ev.body.agentId).toBeUndefined()
})

test('a subagent turn is tagged with its agentId', async ($, on) => {
  const sent = world(on)
  await $.turn.complete({ answer: 'sub says hi', durationMs: 5, isAborted: false, turnId: 't2', reason: 'answer', agentId: 'ag-9' } as any)
  await settle()
  const ev = sent.find(s => s.body.event === 'turn.end')!
  expect(ev.body.agentId).toBe('ag-9')
  expect(sent.some(s => s.body.event === 'agents')).toBe(false)
})

test('the token is sent as a header, to the configured url', async ($, on) => {
  const sent = world(on)
  await $.prompt.submit({ text: 'hello there', wait: false } as any)
  await settle()
  const ev = sent.find(s => s.body.event === 'prompt')!
  expect(ev.headers['x-ghosty-reporter-token']).toBe('tok-123')
  expect(ev.url).toBe(ENV.GHOSTY_REPORTER_URL)
  expect(ev.body.text).toBe('hello there')
})

test('a parked note rides along with the next real prompt as context, and is acked', async ($, on) => {
  const sent = world(on, { notes: [{ id: 'n1', text: 'AGENTS.md changed' }] })
  const r = await $.prompt.submit({ text: 'please continue', wait: false } as any)
  await settle()
  expect(r.text).toBe('please continue')
  expect(r.context).toEqual(['AGENTS.md changed'])
  expect(sent.find(s => s.body.event === 'notes.ack')!.body.ids).toEqual(['n1'])
})

test('no note: the prompt passes unchanged and nothing is acked; ghosty down changes nothing', async ($, on) => {
  const sent = world(on)
  const r = await $.prompt.submit({ text: 'hi', wait: false } as any)
  await settle()
  expect(r.context).toBeUndefined()
  expect(sent.some(s => s.body.event === 'notes.ack')).toBe(false)
})

const toolCall = (extra: object = {}) => ({ tool_name: 'Bash', tool_input: {}, tool_response: 'ok', tool_use_id: 'u1', ...extra }) as any
const takes = (sent: Sent[]) => sent.filter(s => s.body.event === 'notes.take').length

test('a note parked during a long turn is attached after a tool call, once per interval, and acked', async ($, on) => {
  const notes: { id: string; text: string }[] = []
  const sent = world(on, { notes })
  await $.prompt.submit({ text: 'a long task', wait: false } as any)   // nothing parked yet
  await settle()
  notes.push({ id: 'n2', text: 'overlap on server.js' })
  expect((await $.classic.PostToolUse(toolCall())).additionalContext).toBeUndefined()   // inside the interval: no request
  expect(takes(sent)).toBe(1)
  await sent.clock!.advance(61_000)
  const both = await Promise.all([$.classic.PostToolUse(toolCall()), $.classic.PostToolUse(toolCall())])   // parallel calls
  await settle()
  expect(both.flatMap(r => r.additionalContext ?? [])).toEqual(['overlap on server.js'])
  expect(takes(sent)).toBe(2)
  expect(sent.filter(s => s.body.event === 'notes.ack').map(s => s.body.ids)).toEqual([['n2']])
})

test('a failed tool call delivers the note too', async ($, on) => {
  world(on, { notes: [{ id: 'n3', text: 'rules changed' }] })
  const r = await $.classic.PostToolUseFailure(toolCall({ error: 'boom' }))
  expect(r.additionalContext).toEqual(['rules changed'])
})

test('a subagent tool call, and a headless session, take no note', async ($, on) => {
  const sent = world(on, { notes: [{ id: 'n4', text: 'x' }] })
  expect((await $.classic.PostToolUse(toolCall({ agent_id: 'ag-1' }))).additionalContext).toBeUndefined()
  await $.session.start({ surface: 'terminal', isInteractive: false, cwd: '/w' } as any)
  await settle()
  await sent.clock!.advance(61_000)
  expect((await $.classic.PostToolUse(toolCall())).additionalContext).toBeUndefined()
  expect(takes(sent)).toBe(0)
})

test('a task notification waking the session is marked synthetic, the owner prompt is not', async ($, on) => {
  const sent = world(on)
  await $.prompt.submit({ text: '<task-notification>\n<task-id>x</task-id></task-notification>', wait: false } as any)
  await settle()
  await $.prompt.submit({ text: 'please continue', wait: false } as any)
  await settle()
  const prompts = sent.filter(s => s.body.event === 'prompt')
  expect(prompts.map(p => p.body.synthetic)).toEqual([true, false])
})

test('a prompt of a headless claude -p run is marked headless, an interactive one is not', async ($, on) => {
  const sent = world(on)
  await $.session.start({ surface: 'cli', isInteractive: false, cwd: '/w' } as any)
  await $.prompt.submit({ text: 'Question: from a script', wait: false } as any)
  await settle()
  await $.session.start({ surface: 'cli', isInteractive: true, cwd: '/w' } as any)
  await $.prompt.submit({ text: 'typed by a person', wait: false } as any)
  await settle()
  expect(sent.filter(s => s.body.event === 'prompt').map(p => p.body.headless)).toEqual([true, false])
  // every other event of the headless run says so too
  expect(sent.filter(s => s.body.event === 'session.start').map(s => !!s.body.headless)).toEqual([true, false])
})

test('Stop reports background work in flight, and still passes through', async ($, on) => {
  const sent = world(on)
  await $.classic.Stop({
    stop_hook_active: false,
    last_assistant_message: 'waiting for the build',
    background_tasks: [{ id: 'b1', type: 'shell', status: 'running', description: 'npm test' }],
  } as any)
  await settle()
  const ev = sent.find(s => s.body.event === 'stop')!
  expect(ev.body.backgroundWork).toBe(1)
  expect(ev.body.text).toBe('waiting for the build')
})

test('permission requests and real notifications report waiting; idle reminders do not', async ($, on) => {
  const sent = world(on)
  await $.classic.PermissionRequest({ tool_name: 'Bash', tool_input: {} } as any)
  await settle()
  await $.classic.Notification({ message: 'Claude needs your permission to use Bash', notification_type: 'permission_prompt' } as any)
  await settle()
  await $.classic.Notification({ message: 'Claude is waiting for your input', notification_type: 'idle_prompt' } as any)
  await settle()
  const waits = sent.filter(s => s.body.event === 'waiting')
  expect(waits.length).toBe(2)
  expect(waits[1]!.body.message).toContain('permission')
})

test('agents snapshot is sent when it changes, once', async ($, on) => {
  const sent = world(on)
  await $.classic.SubagentStart({ agent_id: 'a1', agent_type: 'Explore' } as any)
  await settle()
  await $.classic.SubagentStop({ agent_id: 'a1', agent_type: 'Explore', stop_hook_active: false, agent_transcript_path: '' } as any)
  await settle()
  const snaps = sent.filter(s => s.body.event === 'agents')
  expect(snaps.length).toBe(1)
  expect(snaps[0]!.body.agents[0]).toEqual({ id: 'a1', type: 'Explore', status: 'running', description: 'look around' })
})

test('text is capped at 8 KB', async ($, on) => {
  const sent = world(on)
  await $.turn.complete({ answer: 'é'.repeat(20000), durationMs: 1, isAborted: false, turnId: 't3', reason: 'answer' } as any)
  await settle()
  const ev = sent.find(s => s.body.event === 'turn.end')!
  expect(new TextEncoder().encode(ev.body.text).length <= TEXT_CAP).toBe(true)
  expect(cap('short')).toBe('short')
})

test('ghosty down: the hook still passes through, silently, and stops trying for a while', async ($, on) => {
  const sent = world(on, { down: true })
  const r = await $.turn.complete({ answer: 'still here', durationMs: 1, isAborted: false, turnId: 't4', reason: 'answer' } as any)
  await settle()
  expect(r.text).toBe('still here')
  const p = await $.prompt.submit({ text: 'unchanged', wait: false } as any)
  await settle()
  expect(p.text).toBe('unchanged')
  expect(sent.attempts).toBe(1)   // one failed try, then quiet
})

test('a slow first send that still arrives does not silence the next reports', async ($, on) => {
  let arrive = () => {}
  const sent = world(on, { slow: new Promise<void>((r) => { arrive = r }) })
  await $.session.start({ cwd: '/w', surface: 'cli', isInteractive: true } as any)
  await settle()
  await sent.clock!.advance(900)   // past the 800 ms bound
  await settle()
  arrive()
  await settle()
  await $.turn.complete({ answer: 'pong', durationMs: 5, isAborted: false, turnId: 't1', reason: 'answer' } as any)
  await settle()
  expect(sent.map(s => s.body.event)).toContain('turn.end')
})

test('no token file: nothing sent, nothing breaks', async ($, on) => {
  const sent = world(on, { noToken: true })
  const r = await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't5', reason: 'answer' } as any)
  await settle()
  expect(r.text).toBe('ok')
  expect(sent.length).toBe(0)
})

const stop = (extra: Record<string, unknown> = {}) => ({ stop_hook_active: false, last_assistant_message: 'All merged and tested.', background_tasks: [], ...extra }) as any

test('Stop without a STATUS line is blocked once, with the format in the reason, and is not reported as a stop', async ($, on) => {
  const sent = world(on)
  const r: any = await $.classic.Stop(stop())
  await settle()
  expect(r.block).toContain('STATUS: done')
  expect(r.block).toContain('needs-owner')
  expect(r.block).toContain('STATUS: done — <useful info')   // the new form: info after the verdict
  expect(r.block).toMatch(/adds the tokens and elapsed time itself/)   // ghosty measures them, the agent must not
  expect(sent.some(s => s.body.event === 'stop')).toBe(false)
})

test('Stop with a STATUS line passes and is reported', async ($, on) => {
  const sent = world(on)
  const r: any = await $.classic.Stop(stop({ last_assistant_message: 'Merged.\n\nSTATUS: done' }))
  await settle()
  expect(r.block).toBeUndefined()
  expect(sent.some(s => s.body.event === 'stop')).toBe(true)
})

test('Stop never loops: stop_hook_active passes', async ($, on) => {
  world(on)
  const r: any = await $.classic.Stop(stop({ stop_hook_active: true }))
  expect(r.block).toBeUndefined()
})

test('Stop is never blocked in the manager session, outside tmux, or with background work in flight', async ($, on) => {
  const sent = world(on)
  expect(shouldRequireStatus(stop(), 'manager')).toBe(false)
  expect(shouldRequireStatus(stop(), null)).toBe(false)
  expect(shouldRequireStatus(stop({ agent_id: 'a1' }), 'my-session')).toBe(false)
  expect(shouldRequireStatus(stop({ background_tasks: [{ id: 'b' }] }), 'my-session')).toBe(false)
  expect(shouldRequireStatus(stop({ last_assistant_message: '' }), 'my-session')).toBe(false)
  expect(shouldRequireStatus(stop({ last_assistant_message: undefined }), 'my-session')).toBe(false)
  expect(shouldRequireStatus(stop(), 'my-session')).toBe(true)
  void sent
})

test('Stop outside tmux (headless) is not blocked', async ($, on) => {
  world(on, { env: { TMUX: '', TMUX_PANE: '' } })
  const r: any = await $.classic.Stop(stop())
  expect(r.block).toBeUndefined()
})

test('Stop in the manager tmux session is not blocked', async ($, on) => {
  world(on, { tmux: 'manager' })
  const r: any = await $.classic.Stop(stop())
  expect(r.block).toBeUndefined()
})

test('every STATUS word of the shared vocabulary is recognised; prose is not', () => {
  // The words are the server's own (hooks/status-line.js, a copy of public/status-line.js): every one of them must be accepted.
  for (const w of STATUS_WORDS) expect(hasStatusLine(`work\nSTATUS: ${w}: x\n`)).toBe(true)
  for (const l of ['STATUS: done', 'STATUS: needs-owner: ship it? [1 yes, 2 no]', 'STATUS: blocked: lease held', 'STATUS: handoff: lease -> task58-b by 14:30', 'STATUS: waiting: deploy d-12', 'STATUS: acknowledged', 'STATUS: needs-manager: merge? [1 yes]', '**STATUS: done**', 'STATUS: done — branch x pushed (abc123), tsc pass, left: 3', 'STATUS: running: pages-in-app — building', 'STATUS: failed — goal not achieved: x', 'STATUS: needs-starter: which repo?'])
    expect(hasStatusLine(`work\n${l}\n`)).toBe(true)
  expect(hasStatusLine('The status: done is fine')).toBe(false)
  expect(hasStatusLine('STATUS: maybe')).toBe(false)
  // the server's parser reads the last STATUS line of the text, wherever it is: the plugin must read the same one
  expect(hasStatusLine('STATUS: done\na\nb\nc')).toBe(true)
})

test('leaseReleaseArgv: only for a tmux session that really ended, with a safe name', () => {
  const a = leaseReleaseArgv('TASK58-orchestration', 'prompt_input_exit')!
  expect(a[0]).toBe('ssh')
  expect(a[a.length - 1]).toBe('~/bin/vpt-lease release --agent codebox:TASK58-orchestration --by session-end --reason session-ended')
  expect(leaseReleaseArgv('s', undefined)).not.toBeNull()
  expect(leaseReleaseArgv(null, 'logout')).toBeNull()
  expect(leaseReleaseArgv('s', 'clear')).toBeNull()
  expect(leaseReleaseArgv('s', 'resume')).toBeNull()
  expect(leaseReleaseArgv("a b; rm -rf /", 'logout')).toBeNull()
})

test('session end: an interactive tmux session releases its leases; a headless child in the same pane does not (bug-9f650428)', async ($, on) => {
  const runs: string[][] = []
  world(on, { tmux: 'parent-session', runs })
  await $.session.start({ surface: 'cli', isInteractive: false, cwd: '/w' } as any)
  await $.session.end({ reason: 'other', sessionId: 'child' } as any)
  expect(runs.filter(a => a[0] === 'ssh')).toEqual([])
})

test('session end: the pane\'s own interactive session releases its leases', async ($, on) => {
  const runs: string[][] = []
  world(on, { tmux: 'parent-session', runs })
  await $.session.start({ surface: 'cli', isInteractive: true, cwd: '/w' } as any)
  await $.session.end({ reason: 'prompt_input_exit', sessionId: 's' } as any)
  expect(runs.filter(a => a[0] === 'ssh').map(a => a[a.length - 1])).toEqual(['~/bin/vpt-lease release --agent codebox:parent-session --by session-end --reason session-ended'])
})

test('session.send reports peer.send with capped text and passes through', async ($, on) => {
  const sent = world(on)
  const r = await $.session.send({ to: 'task58-b', text: 'please continue with phase 2', origin: { kind: 'model' } } as any)
  await settle()
  expect(r).toEqual({ isDelivered: true })
  const ev = sent.find(s => s.body.event === 'peer.send')!
  expect(ev.body.to).toBe('task58-b')
  expect(ev.body.text).toBe('please continue with phase 2')
  expect(ev.body.session).toBe('my-session')
  expect(ev.body.agentId).toBeUndefined()
})

test('session.send with agentId is not reported (subagent chatter)', async ($, on) => {
  const sent = world(on)
  const r = await $.session.send({ to: 'lead', text: 'subagent ping', origin: { kind: 'model' }, agentId: 'ag-9' } as any)
  await settle()
  expect(r).toEqual({ isDelivered: true })
  expect(sent.some(s => s.body.event === 'peer.send')).toBe(false)
})

test('session.receive with origin kind peer reports peer.recv and passes through', async ($, on) => {
  const sent = world(on)
  const r: any = await $.session.receive({ origin: { kind: 'peer', plugin: 'claude-code' }, text: 'a note from a teammate' } as any)
  await settle()
  expect(r.text).toBe('a note from a teammate')
  const ev = sent.find(s => s.body.event === 'peer.recv')!
  expect(ev.body.text).toBe('a note from a teammate')
  expect(ev.body.kind).toBe('peer')
  expect(ev.body.session).toBe('my-session')
  expect(ev.body.agentId).toBeUndefined()
})

test('session.receive with origin kind peer-send-message reports peer.recv', async ($, on) => {
  const sent = world(on)
  await $.session.receive({ origin: { kind: 'peer-send-message' }, text: 'delivered from SendMessage' } as any)
  await settle()
  const ev = sent.find(s => s.body.event === 'peer.recv')!
  expect(ev.body.kind).toBe('peer-send-message')
})

test('session.receive with origin kind bridge is not reported as peer', async ($, on) => {
  const sent = world(on)
  const r: any = await $.session.receive({ origin: { kind: 'bridge' }, text: 'a Remote Control prompt' } as any)
  await settle()
  expect(r.text).toBe('a Remote Control prompt')
  expect(sent.some(s => s.body.event === 'peer.recv')).toBe(false)
})

test('session.receive with agentId is not reported (subagent chatter)', async ($, on) => {
  const sent = world(on)
  await $.session.receive({ origin: { kind: 'peer' }, text: 'inbound to subagent', agentId: 'ag-9' } as any)
  await settle()
  expect(sent.some(s => s.body.event === 'peer.recv')).toBe(false)
})

test('peer.send text is capped to 8 KB', async ($, on) => {
  const sent = world(on)
  await $.session.send({ to: 'task58-b', text: 'é'.repeat(20000), origin: { kind: 'model' } } as any)
  await settle()
  const ev = sent.find(s => s.body.event === 'peer.send')!
  expect(new TextEncoder().encode(ev.body.text).length <= TEXT_CAP).toBe(true)
})

// A report that says "this session got a message" holds the summary reminder: it must survive a dashboard restart (2026-11-30).
const heard = (sent: Sent[]) => sent.filter(s => s.body.event === 'heard')
async function pass(sent: any, ms: number) {   // time goes by in steps: each retry arms its timer only after the one before it
  for (let left = ms; left > 0; left -= 1000) { await sent.clock.advance(1000); await new Promise(r => setTimeout(r, 8)) }
  await settle()
}

test('a job notice inside the quiet period is not lost: ghosty hears of it, with its age, once it answers again', async ($, on) => {
  const opts = { down: true }
  const sent = world(on, opts)
  await $.turn.complete({ answer: 'done', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' } as any)   // fails: the dashboard restarts
  await settle()
  opts.down = false
  await $.prompt.submit({ text: '<task-notification>\n<task-id>x</task-id></task-notification>', wait: false } as any)
  await settle()
  expect(sent.length).toBe(0)   // quiet: the prompt hook adds no wait
  await pass(sent, 3000)
  expect(heard(sent).length).toBe(1)
  expect(heard(sent)[0]!.body.ago >= 2000 && heard(sent)[0]!.body.ago <= 3000).toBe(true)
  expect(heard(sent)[0]!.body.session).toBe('my-session')
  await pass(sent, 120_000)
  expect(heard(sent).length).toBe(1)   // delivered: no further try
  expect(sent.some(s => s.body.event === 'prompt')).toBe(false)   // a late full prompt would restart the turn's facts
})

test('a peer message whose own report fails is retried too', async ($, on) => {
  const opts = { down: true }
  const sent = world(on, opts)
  await $.session.receive({ origin: { kind: 'peer' }, text: 'a note from a teammate' } as any)
  await settle()
  await pass(sent, 10_000)   // still down for the first tries
  opts.down = false
  await pass(sent, 30_000)
  expect(heard(sent).length).toBe(1)
  expect(heard(sent)[0]!.body.ago >= 10_000).toBe(true)
})

test('ghosty down for good: the retries are few and end before the reminder hold does', async ($, on) => {
  const sent = world(on, { down: true })
  await $.prompt.submit({ text: 'hello', wait: false } as any)
  await settle()
  const before = sent.attempts!
  await pass(sent, 100_000)
  const tried = sent.attempts! - before
  expect(tried).toBe(5)
  await pass(sent, 60_000)
  expect(sent.attempts! - before).toBe(tried)
})

test('a delivered message, a headless run and other events are not retried', async ($, on) => {
  const opts = { down: false }
  const sent = world(on, opts)
  await $.prompt.submit({ text: 'delivered', wait: false } as any)
  await settle()
  await pass(sent, 40_000)
  expect(heard(sent).length).toBe(0)
  opts.down = true
  await $.session.start({ surface: 'cli', isInteractive: false, cwd: '/w' } as any)
  await settle()
  await pass(sent, 31_000)   // past the quiet period the failed start opened
  const before = sent.attempts!
  await $.prompt.submit({ text: 'from a script', wait: false } as any)
  await settle()
  const after = sent.attempts!
  await pass(sent, 40_000)
  expect(sent.attempts).toBe(after)
  expect(after > before).toBe(true)
})

// The end of a turn, lost the same way: told again as `late`, and only while nothing newer has happened (2026-11-30).
const late = (sent: Sent[], of?: string) => sent.filter(s => s.body.event === 'late' && (!of || s.body.of === of))
const endTurn = async ($: any, extra: Record<string, unknown> = {}) => {
  await $.turn.complete({ answer: 'all done\nSTATUS: done — x', durationMs: 5, isAborted: false, turnId: 't1', reason: 'answer', usage: { input_tokens: 3 }, ...extra } as any)
  await settle()
}

test('a turn end lost in a restart arrives late, with its text and age, and so does the Stop report the quiet period skipped', async ($, on) => {
  const opts = { down: true }
  const sent = world(on, opts)
  await endTurn($)
  await $.classic.Stop({ last_assistant_message: 'all done\nSTATUS: done — x', background_tasks: [{ type: 'shell', status: 'running', description: 'build' }], session_crons: [] } as any)
  await settle()
  opts.down = false
  await pass(sent, 8000)
  expect(late(sent, 'turn.end').length).toBe(1)
  const end = late(sent, 'turn.end')[0]!.body
  expect(end.text).toBe('all done\nSTATUS: done — x')
  expect(end.reason).toBe('answer')
  expect(end.ago >= 2000 && end.ago <= 8000).toBe(true)
  expect(late(sent, 'stop').length).toBe(1)
  expect(late(sent, 'stop')[0]!.body.backgroundWork).toBe(1)
  expect(sent.some(s => s.body.event === 'turn.end' || s.body.event === 'stop')).toBe(false)
})

test('a lost turn end is given up as soon as something newer reaches the session, or it ends', async ($, on) => {
  const opts = { down: true }
  const sent = world(on, opts)
  for (const newer of [
    () => $.prompt.submit({ text: 'next task', wait: false } as any),
    () => $.session.receive({ origin: { kind: 'peer' }, text: 'a note from a teammate' } as any),
    () => $.session.end({ reason: 'clear', sessionId: 's' } as any),
  ]) {
    opts.down = true
    await pass(sent, 31_000)   // past the quiet period
    await endTurn($)
    await newer()
    await settle()
    opts.down = false
    await pass(sent, 40_000)
  }
  expect(late(sent).length).toBe(0)
})

test('a delivered turn end, a subagent turn and a headless run get no late report', async ($, on) => {
  const opts = { down: false }
  const sent = world(on, opts)
  await endTurn($)
  await pass(sent, 10_000)
  opts.down = true
  await endTurn($, { agentId: 'a1' })
  opts.down = false
  await pass(sent, 40_000)
  await $.session.start({ surface: 'cli', isInteractive: false, cwd: '/w' } as any)
  await settle()
  opts.down = true
  await endTurn($)
  opts.down = false
  await pass(sent, 40_000)
  expect(late(sent).length).toBe(0)
})
