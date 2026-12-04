// Which unified seat a lost Claude Code session ran on, and the command that resumes it there (resume-lost.mjs).
// A plain `claude --resume` puts a seat session back on the Anthropic API, which fails "issue with the selected model
// (MiniMax-M3)". Sources, strongest first: a seat on any history event of the session, a committed move to a gateway seat,
// the model of its start events matched against the seats' models, the model of the last assistant turn in its conversation.
import { gatewayCommand } from './unified-launch.js';

const NATIVE = /^(haiku|sonnet|opus|fable)$/i;
const norm = (m) => String(m || '').replace(/^minimax\//, '').toLowerCase();

export function seatByModel(seats, model) {
  const m = norm(model);
  if (!m || NATIVE.test(m) || /^claude-/.test(m)) return null;
  const hit = (seats || []).filter((s) => s.mode === 'gateway' && (s.models || []).some((x) => norm(x) === m));
  return hit.length === 1 ? hit[0].id : null;   // a model two seats share is ambiguous: no guess
}

// The model of the last assistant turn in a conversation file tail (jsonl text), or null.
export function lastTranscriptModel(tail) {
  const lines = String(tail || '').split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = /"model":"([^"]+)"/.exec(lines[i]);
    if (m && !/^<synthetic>$/.test(m[1])) return m[1];
  }
  return null;
}

// events: session-history entries; moves: unified-moves.json content; seats: registry seats (id, mode, models).
export function detectSeat({ name, events = [], moves = null, seats = [], transcriptModel = null } = {}) {
  const mine = events.filter((e) => e.name === name);
  const withSeat = [...mine].reverse().find((e) => e.seat);
  if (withSeat) return { seat: withSeat.seat, model: withSeat.model || null, via: 'history seat' };
  const mv = moves?.sessions?.[name];
  if (mv && mv.state === 'committed' && mv.request?.to && seats.some((s) => s.id === mv.request.to && s.mode === 'gateway')) {
    return { seat: mv.request.to, model: mv.request.model || null, via: 'committed move' };
  }
  for (const e of [...mine].reverse()) {
    if (e.kind !== 'session.started' || !e.model) continue;
    const id = seatByModel(seats, e.model);
    if (id) return { seat: id, model: e.model, via: 'start model' };
  }
  const id = seatByModel(seats, transcriptModel);
  return id ? { seat: id, model: transcriptModel, via: 'conversation model' } : null;
}

// The resume command on a seat. The extra starts with a space: it is appended straight after the model arguments.
export function seatResumeCommand({ seat, name, model, sessionId, claude, stateDir, home, write }) {
  if (!seat || !sessionId || !/^[0-9a-f-]{36}$/.test(sessionId)) throw new Error('need a seat and a conversation id');
  return gatewayCommand({ seat, name, model, stateDir, claudeCommand: claude, extraArgs: ` --resume ${sessionId}`, ...(home ? { home } : {}), ...(write ? { write } : {}) }).cmd;
}
