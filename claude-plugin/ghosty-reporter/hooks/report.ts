// Pure helpers of the ghosty reporter: payload shaping and caps. No engine calls here.
// The STATUS parser and vocabulary: the server's own file (public/status-line.js), copied into the plugin folder because Claude Code
// loads a plugin only from there ("cannot import ...: it is outside the plugin's folder"). The copy is refreshed by
// scripts/sync-plugin-status.js and test/stop-hook-status.test.js fails when it drifts: the plugin's Stop hook and the server's
// done-check read the same STATUS line, so they cannot disagree (2026-12-06, session conflictharness).
import { isStatusWord, lastStatus, STATUS_WORDS } from './status-line.js'

export const TEXT_CAP = 8 * 1024   // bytes of any free text sent to ghosty

// Cuts `text` to at most TEXT_CAP UTF-8 bytes on a character boundary; marks the cut.
export function cap(text: unknown, max: number = TEXT_CAP): string {
  const s = typeof text === 'string' ? text : text == null ? '' : String(text)
  const enc = new TextEncoder()
  if (enc.encode(s).length <= max) return s
  let lo = 0
  let hi = s.length
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (enc.encode(s.slice(0, mid)).length <= max - 3) lo = mid
    else hi = mid - 1
  }
  return `${s.slice(0, lo)}...`
}

export type Identity = {
  session: string | null      // tmux session name; null when the session is not in tmux
  sessionId: string
  cwd: string
}

export type AgentRow = { id: string; type: string; status: string; description: string }

export function agentRows(list: readonly { id: string; type: string; status: string; description: string }[]): AgentRow[] {
  return list.slice(0, 50).map(a => ({ id: a.id, type: a.type, status: a.status, description: cap(a.description, 200) }))
}

export type Payload = {
  v: 1
  event: string
  session: string | null
  sessionId: string
  cwd: string
  at: number
  agentId?: string
  [k: string]: unknown
}

export function payload(event: string, id: Identity, at: number, data: Record<string, unknown> = {}, agentId?: string): Payload {
  const p: Payload = { v: 1, event, session: id.session, sessionId: id.sessionId, cwd: id.cwd, at, ...data }
  if (agentId) p.agentId = agentId
  return p
}

export type BackgroundTask = { id?: string; type?: string; status?: string; description?: string }

export function taskRows(tasks: readonly BackgroundTask[] | undefined) {
  return (tasks ?? []).slice(0, 20).map(t => ({ type: t.type ?? '', status: t.status ?? '', description: cap(t.description ?? '', 120) }))
}

// Notification types that are not "the session is blocked on you": idle reminders and auth confirmations.
export const NOT_WAITING = new Set(['idle_prompt', 'auth_success'])

export type Note = { id: string; text: string }
// ghosty's answer to `notes.take`; anything else (an older server, a cut body) is no notes.
export function notesOf(body: string | null): Note[] {
  try {
    const list = JSON.parse(body ?? '').notes
    return Array.isArray(list) ? list.filter(n => typeof n?.id === 'string' && typeof n?.text === 'string') : []
  } catch { return [] }
}

// Prompts the engine raises itself (a finished background task waking the session, a system reminder) are
// not something the owner typed: they are reported, marked, and ghosty never reads them as the owner's reply.
export const isSynthetic = (text: string): boolean => /^\s*<(?:task-notification|system-reminder|local-command|command-name|command-message)\b/.test(text)

// The last-line verdict a session ends its turn with: "STATUS: done | running | waiting | needs-manager | needs-starter | needs-owner |
// blocked | failed | handoff | acknowledged", plus the aliases the server reads as done.
// The words and the parser are the server's own (./status-line.js, a copy of public/status-line.js): the done-check (status-honesty.js),
// the closing guard hook (scripts/closing-guard-hook.js) and this hook read the same ones, so they can never disagree. This hook kept its
// own list once and sent a valid `STATUS: running` back to the session (2026-12-06, session conflictharness).
export const STATUS_RE = new RegExp(`^\\s*[*_\`]*STATUS:[*_\`]*\\s*(?:${STATUS_WORDS.join('|')})\\b`, 'i')
export const hasStatusLine = (text: unknown): boolean => {
  if (typeof text !== 'string') return false
  const st = lastStatus(text)
  return !!st && isStatusWord(st.kind)
}

// The form of each STATUS word, for the message that asks for one. A word of the shared vocabulary without a form is still named.
const STATUS_FORMS: Record<string, string> = {
  done: '`STATUS: done — <useful info: commits/branch, what is tested, what is left>`',
  running: '`STATUS: running: <job id / worker names> — <what is left>`',
  waiting: '`STATUS: waiting: <integration / deploy id, lease ticket, time>`',
  'needs-manager': '`STATUS: needs-manager: <what to approve>`',
  'needs-starter': '`STATUS: needs-starter: <question>`',
  'needs-owner': '`STATUS: needs-owner: <one-line question> [options]`',
  blocked: '`STATUS: blocked: <what>`',
  failed: '`STATUS: failed — <why>`',
  handoff: '`STATUS: handoff: <resource> -> <session> by <HH:MM>`',
  acknowledged: '`STATUS: acknowledged`',
}

export const STATUS_REASON =
  'End the turn with a final line in this format (one of): ' + STATUS_WORDS.map((w) => STATUS_FORMS[w] || `\`STATUS: ${w}\``).join(' | ')
  + '. Example: `STATUS: done — branch x pushed (abc123), tsc+lint pass, browser not checked, left: 23 tables`. ' +
  'Ghosty measures and adds the tokens and elapsed time itself: do not write them. ' +
  'Reply with the same closing text plus that line; do not redo any work.'

// Block the stop once for a missing STATUS line. Fail open: only in a tmux session (not headless), never in the
// manager session, never on the second pass (stop_hook_active), never with background work in flight.
export function shouldRequireStatus(e: { stop_hook_active?: boolean; last_assistant_message?: string; background_tasks?: unknown[]; agent_id?: string }, session: string | null): boolean {
  if (e.stop_hook_active || e.agent_id) return false
  if (!session || /^manager(?:$|[-_])/.test(session)) return false
  // Artifact live-update monitors never end: they are not work in flight (same rule as reporter.js).
  if (((e.background_tasks ?? []) as BackgroundTask[]).some(t => !(t?.type === 'monitor' && /^live updates for artifact /.test(t.description ?? '')))) return false
  const text = e.last_assistant_message
  if (typeof text !== 'string' || !text.trim()) return false
  return !hasStatusLine(text)
}

// ---- lease release on session end (TASK-58 C1) ----
// A session that ends releases the vpt-lease leases it holds as `codebox:<tmux session>`. /clear and a resume end the
// conversation but not the work, so those keep the lease. Returns the ssh argv, or null when nothing should run.
const KEEP_ON_END = new Set(['clear', 'resume'])
const SAFE_SESSION = /^[A-Za-z0-9_.-]+$/

export function leaseReleaseArgv(session: string | null, reason: unknown): string[] | null {
  if (!session || !SAFE_SESSION.test(session)) return null    // not in tmux, or a name the remote shell could misread
  if (typeof reason === 'string' && KEEP_ON_END.has(reason)) return null
  return ['ssh', '-o', 'ConnectTimeout=2', '-o', 'BatchMode=yes', 'proxmox',
    `~/bin/vpt-lease release --agent codebox:${session} --by session-end --reason session-ended`]
}
