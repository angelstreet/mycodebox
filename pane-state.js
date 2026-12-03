// The live state of one session's pane this tick (server.js pollOnce): offline, waiting, working, idle, or done when only background
// subagents spin under a hand-over STATUS turn. Pure, so the stop rules are tested directly (test/pane-state.test.js); the later idle -> done
// guess (turn markers, the done clock) stays in server.js.
import { stoppedBehindAgents } from './stall.js';
import { liveBox } from './send-journal.js';
import { codexBoxStart } from './codex-pane.js';

// Explicit permission / question prompts only; tested against the LAST lines.
export const WAIT_RE = /Do you want to |Would you like to (?:proceed|allow|run)|^\W*(?:1\.\s*)?Yes,? (?:allow|and|proceed)|^\s*[❯>›]\s*1\.\s*Yes\b|\(y\/n\)|\[y\/n\]|\(y\/N\)|\[Y\/n\]|Allow (?:command|this|once|always)|Allow\?|Approve\?|Esc to cancel|Enter to confirm|Press Enter to (?:continue|confirm|approve)|Run this command\?|Apply (?:this )?(?:patch|changes)\?|Proceed\?|Enter confirm · Esc deny|\d select · Enter \w+ · Esc cancel/i;
// Spinner / progress markers (NOT "Thinking On", which is MiniMax's status bar).
export const WORK_RE = /esc to interrupt|esc interrupt\b|ctrl\+c to interrupt|Working \(|Thinking[….]|…\s*\(\d+(?:m \d+)?s\b|[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]\s+\S/;
export const WORKING_HOLD_MS = 4000;   // a pane that changed this recently still reads as working
export const WORKING_GAP_MS = 60000;   // a pane quiet for less than this is still the same working turn

// When the working turn's timer starts (server.js pollOnce). A busy pane flickers between working and done every
// few seconds (a repaint, a long tool call), and the timer used to restart on every flicker: a session working
// for half an hour then read "14s" (owner 2026-12-03). A quiet gap longer than gapMs ends the turn's timer; the
// turn that follows starts its own.
// { state, now, workingSince, lastWorkAt, gapMs } -> the new workingSince (null = no turn running).
export function nextWorkingSince({ state, now, workingSince, lastWorkAt = 0, gapMs = WORKING_GAP_MS }) {
  if (state === 'working') {
    if (!workingSince) return now;
    return workingSince;
  }
  if (now - lastWorkAt > gapMs) return null;   // the turn is over
  return workingSince;                          // a short quiet gap is the same turn
}

const TRIM_RE = /^[\s│┃|╭╰─╮╯>❯›]+|[\s│┃|╮╯]+$/g;
// A reply that quotes a prompt ('If it still shows "Press Enter to continue", ...') asks nothing: a match that starts inside quotes or
// backticks does not count. An opening quote left open counts too (the quote wraps onto the next row).
const WAIT_ALL = new RegExp(WAIT_RE.source, 'gi');
const quotedAt = (line, at) => {
  const before = line.slice(0, at);
  return before.split('"').length % 2 === 0 || before.split('`').length % 2 === 0 || before.lastIndexOf('“') > before.lastIndexOf('”');
};
const asksOn = (line) => [...line.matchAll(WAIT_ALL)].some((m) => !quotedAt(line, m.index));

// MiniMax's approval and question dialogs are told by their key hint (the question itself may be worded any way), which sits at the bottom
// of a bordered box: the question to show is searched up to that box's top.
const DIALOG_HINT_RE = /Enter confirm · Esc deny|\d select · Enter \w+ · Esc cancel/;

// MiniMax's input box: two indented rules around the '›' row(s), then only its status bar. -> the lower rule's index, or -1
const MM_RULE = /^\s*─{20,}\s*$/;
function minimaxBoxBottom(lines) {
  const rules = lines.flatMap((l, i) => (MM_RULE.test(l) ? [i] : []));
  const [top, bottom] = rules.slice(-2);
  const prompt = lines[top + 1] || '';
  return rules.length > 1 && bottom > top + 1 && lines.length - bottom <= 3 && /^\s*›(?:\s|$)/.test(prompt) && !/^\s*›\s*\d+\.\s/.test(prompt) ? bottom : -1;
}

// All these agents draw a dialog IN PLACE of their input box: with the box on screen, all above it is conversation, however it is worded
// (owner 2026-12-01: a finished reply quoting a login screen turned the row red). -> the rows a dialog could be on: those under the box,
// else all. A menu cursor between two rules ("❯ 1. Yes") is not the box. MiniMax's status bar is left out too: it carries the session title.
export function dialogRows(lines, agent) {
  if (agent === 'claude') {
    const box = liveBox(lines);
    if (box && /^[❯!](?:\s|$)/.test(box.prompt) && !/^\d+\.\s/.test(box.text)) return lines.slice(box.bottom + 1);
  } else if (agent === 'codex') {
    const top = codexBoxStart(lines);
    const i = top < 0 ? -1 : lines.findIndex((l, n) => n >= top && /^›(?:\s|$)/.test(l));
    if (i >= 0 && !/^›\s*\d+\.\s/.test(lines[i])) return lines.slice(i + 1);
  } else if (agent === 'minimax') {
    const bottom = minimaxBoxBottom(lines);
    if (bottom >= 0) return lines.slice(bottom + 1).filter((l) => !/│\s*✦/.test(l));
  } else if (agent === 'opencode') {
    const bottom = lines.findLastIndex((l) => /^\s*╹▀{10,}/.test(l));
    if (bottom >= 0 && lines.length - bottom <= 5) return lines.slice(bottom + 1);
  }
  return lines;
}

export function findWaitReason(lines) {
  let idx = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (asksOn(lines[i])) { idx = i; break; }
  }
  if (idx < 0) return null;
  const dialog = DIALOG_HINT_RE.test(lines[idx]);
  for (let i = idx; i >= Math.max(0, dialog ? 0 : idx - 6); i--) {
    if (dialog && /^\s*╭/.test(lines[i])) break;
    const l = lines[i].replace(TRIM_RE, '');
    if (/\?$/.test(l) && !/^\d+\./.test(l)) return l.slice(0, 120);
  }
  return menuQuestion(lines, idx) || lines[idx].replace(TRIM_RE, '').slice(0, 120);
}

// A menu with described options is taller than the 6 rows looked back above: Claude's question form ("← ☒ Mockup … Submit →", the question, then
// "❯ 1. Block … / its description / 2. …", "Enter to select · Tab/Arrow keys to navigate") showed the key hint as the reason (owner 2026-12-02).
// The question is the text just above option 1, wrapped over one or more rows, back to the tab header or the end of the sentence before it.
function menuQuestion(lines, idx) {
  let first = -1;
  for (let i = idx; i >= Math.max(0, idx - 40); i--) if (/^[\s│┃|]*[❯›>]?\s*1[.)]\s+\S/.test(lines[i])) { first = i; if (/^[\s│┃|]*[❯›>]?\s*1[.)]/.test(lines[i]) && !/^[\s│┃|]*[❯›>]?\s*2[.)]/.test(lines[i - 1] || '')) break; }
  if (first < 1) return null;
  const q = [];
  for (let i = first - 1; i >= Math.max(0, first - 5); i--) {
    const l = lines[i].replace(TRIM_RE, '');
    if (!l || /[←→☐☒☑□✔✓]/.test(l) || /^[─━═]{5,}$/.test(l)) break;
    if (q.length && /[.:!]$/.test(l)) break;   // the end of the sentence before the question
    q.unshift(l);
  }
  const text = q.join(' ').trim();
  return /\?$/.test(text) ? text.slice(0, 200) : null;
}

// { offline, agent, tail (last non-blank lines), changeAt, now, reportedWait(), handedTurn(), runningAgents() }
//   reportedWait / handedTurn / runningAgents are lazy reporter reads (Claude only): a standing reported wait, the finished hand-over turn
//   (reporter.handedOverTurn), the count of running subagents.
// -> { state, waitReason, spinning, behindAgents, doneGuess }
//   spinning = real work this tick (not a repaint); behindAgents = done only because the spinner is the subagents'; doneGuess = when it stopped.
export function liveState({ offline, agent, tail, changeAt = 0, now, reportedWait = () => null, handedTurn = () => null, runningAgents = () => 0, workingHoldMs = WORKING_HOLD_MS }) {
  const out = { state: 'idle', waitReason: null, spinning: false, behindAgents: false, doneGuess: null };
  if (offline) { out.state = 'offline'; return out; }
  if (agent !== 'bash' && (out.waitReason = findWaitReason(dialogRows(tail, agent))) !== null) { out.state = 'waiting'; return out; }
  // Claude with a live reporter: a permission request / notification it reported still stands (the pane has been still since)
  // even when the pane regex above missed it.
  const rw = agent === 'claude' ? reportedWait() : null;
  if (rw) return { ...out, state: 'waiting', waitReason: rw.message || 'needs input' };
  out.waitReason = null;
  const spinning = agent !== 'bash' && WORK_RE.test(tail.filter((l) => !/⏵⏵|bypass permissions|accept edits/.test(l)).join('\n'));
  const handed = agent === 'claude' ? handedTurn() : null;
  // only background subagents spin under a hand-over STATUS turn: a finished turn (stall, push, red dot), not work
  if (handed && stoppedBehindAgents(tail, handed.text, runningAgents())) return { ...out, state: 'done', behindAgents: true, doneGuess: handed.at || now };
  out.spinning = spinning;
  if (now - changeAt < workingHoldMs || spinning) out.state = 'working';
  return out;
}
