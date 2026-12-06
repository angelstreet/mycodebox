// A delivery is "paste, wait, Enter". On 2026-11-30 two messages stayed typed and unsent because a restart (SIGTERM) landed between the paste and
// the Enter: the process that knew about the text was gone (a queued send at 23:32:58 UTC the day before, later delivered a second time; and an
// integration return notice at 00:28:45 UTC). So every delivery is written to <state>/send-journal.json BEFORE it is typed and
// removed once it left the input box. Shutdown waits for the ones being typed (idle()); sweep() finishes the ones a restart or a swallowed Enter
// left behind, with ONE Enter, and only when the WHOLE box is exactly what we typed: a box holding anything a person typed is never submitted.
import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { stripAnsi, inputBox, menuOptions, PLACEHOLDERS } from './stall.js';

export const TTL_MS = 24 * 3600 * 1000;
// "[Pasted text #1]" does not show its content, so it counts as ours only shortly after we pasted: when we saw our own placeholder before the
// Enter, only that exact one (Claude Code never reuses a number within a session); when the process died before seeing it, a matching line
// count is all there is, so only for a moment (a restart takes seconds).
export const PLACEHOLDER_MS = 10 * 60 * 1000;
export const UNSEEN_PASTE_MS = 60 * 1000;
export const UNREADABLE_MS = 10 * 60 * 1000;   // no box to read for this long (a shell, a menu): forget the record, type nothing
export const BLOCK_MS = 2 * 60 * 1000;         // how long an unexamined record keeps the send queue from typing on top of it
// A person can type the same short words themselves ("continue", "1"), and after an Enter of ours the same text in the box later is likely a
// history recall: both count as ours only for a moment.
export const SHORT_CHARS = 20;
export const SHORT_MS = 60 * 1000;
export const ENTERED_MS = 2 * 60 * 1000;

const BOX_RULE = /^[─━]{4,}/;                  // column 0: rule-like lines inside a pasted text are indented by the box
const GLYPH = /^[❯›>]\s?/;
// Claude's shell mode swaps the prompt for '!' and a no-break space (2.1.332). It is kept in what is read: the box runs whatever is typed
// there as a shell command, so it is not an ordinary box even when empty, and our own '!cmd' still reads as ours.
const SHELL_GLYPH = /^!(?:\s|$)/;
const LIVE_PROMPT = /^[❯!]\u00a0/;           // as the live box draws it (an echoed message has a plain space)

// The WHOLE content of the input box (every wrapped row, dim suggestion text left out): '' when empty, null when no box can be read.
// stall.js inputBox() reads the first row only, within the last 14 lines: too little to say a box is ours and nothing else.
export const boxContent = (rawLines) => liveBox(rawLines)?.text ?? null;
// A capture without a tall command list: the rows under Claude's live box when it sits more than 14 rows up. The dashboard's pane readers
// (bodyEnd, bodyLines, inputBox) look 14 lines back; with the list left in, a finished turn read idle and lost its stop and saved draft flag.
export function withoutCommandList(pane) {
  const lines = String(pane || '').split('\n');
  const box = liveBox(lines);
  return box?.far ? lines.slice(0, box.bottom + 1).join('\n') : pane;
}
// -> { text, prompt: the box's first row as drawn (colour codes removed), shell, bottom, far } or null
export function liveBox(rawLines) {
  const plain = rawLines.map((l) => stripAnsi(l).replace(/\s+$/, ''));
  while (plain.length && !plain[plain.length - 1]) plain.pop();
  const rules = [];
  for (let i = 0; i < plain.length; i++) if (BOX_RULE.test(plain[i])) rules.push(i);
  for (let k = rules.length - 1; k > 0; k--) {
    const top = rules[k - 1], bottom = rules[k];
    // Claude's command list opens under the box and takes up to half the pane (7 to 60 rows seen, 2.1.332), so rows are not counted: it is
    // all indented. A box far up is still the live one when nothing under it starts in column 0, as output and a shell do.
    const far = plain.length - bottom > 14;
    if (far && plain.slice(bottom + 1).some((l) => /^\S/.test(l))) break;
    if (far && !LIVE_PROMPT.test(stripAnsi(rawLines[top + 1] || ''))) continue;
    const shell = SHELL_GLYPH.test(plain[top + 1] || '');
    if (!(shell || GLYPH.test(plain[top + 1] || '')) || top + 1 >= bottom) continue;
    const text = rawLines.slice(top + 1, bottom)
      .map((l, n) => { const t = stripAnsi(l.replace(/\x1b\[7m[^\x1b]\x1b\[0;2m/, '\x1b[2m').replace(/\x1b\[(?:0;)?2m[\s\S]*?(?:\x1b\[(?:0|22)?m|$)/g, '')); return n ? t : t.replace(shell ? SHELL_GLYPH : GLYPH, ''); })
      .map((l) => l.trim()).filter(Boolean).join('\n');
    return { text: shell ? `!${text}` : text, prompt: stripAnsi(rawLines[top + 1]), shell, bottom, far };
  }
  return null;
}

// The log line for a queue entry that recovery removed: 'edited' and 'stuck' text is still in the box, so it was not delivered.
export const queueEventOf = (outcome) => (outcome === 'edited' || outcome === 'stuck' ? 'send-queued-unsent' : 'send-queued-delivered');

// Why a queued message recovery removed was not sent, per outcome, and what its sender should do ('stuck' text may still go with a later Enter).
const UNSENT = {
  edited: { short: 'someone added text to it', why: 'someone added text to it in the input box before it was submitted. It was left there with their text and will not be sent again.',
    next: 'Check that session and send it again if it is still needed.' },
  stuck: { short: 'Enter did not submit it', why: 'pressing Enter did not submit it. It was still in the input box afterwards, and recovery will not press Enter again.',
    next: 'Check that session before sending it again: the text may still be in its box, or have been submitted since.' },
};
// A queued message recovery removed without submitting it will not be retried, and its sender is not watching: tell them. The feed
// always gets it (the owner, and senders with no route of their own); the manager gets an event, a session a kept wake. A sender's wake is typed
// directly, never queued, so a notice cannot raise another one. One failing route does not stop the others. -> the routes that took it
export async function tellUnsent(r, outcome, { managers = [], exists, feed, event, wake, log = () => {} }) {
  const by = String(r.by || 'owner');
  const text = r.keys.replace(/\s+/g, ' ').trim();
  const excerpt = text.length > 160 ? `${text.slice(0, 160)}…` : text;
  const { short, why, next } = UNSENT[outcome];
  const url = `/?s=${encodeURIComponent(r.session)}`;
  const told = [];
  const route = async (name, fn) => {
    try { await fn(); told.push(name); } catch (e) { log({ type: 'send-unsent-notice-failed', session: r.session, by, route: name, error: String(e?.message || e).slice(0, 160) }); }
  };
  await route('feed', () => feed({ title: `Queued message not sent: ${r.session}`, body: `From ${by}: "${excerpt}". Not sent: ${why}`, url, tag: `send-unsent-${r.queueId}` }));
  if (managers.includes(by)) {
    // the queue id comes first: two drops of the same words are two events
    await route('manager', () => event({ key: `${r.session}:send-unsent`, title: `${r.session}: your queued message was not sent`, body: `${r.queueId} to ${r.session} not sent, ${short}: "${excerpt}"`, url, priority: 'default' }));
  } else if (by !== r.session && by !== 'owner') {
    await route('session', async () => {
      if (!(await exists(by))) throw new Error('no session of that name');
      wake({ session: by, key: `send-unsent:${r.queueId}`, by: 'harness', text: `[mycodebox] Your queued message to ${r.session} was NOT sent: ${why} Message: "${excerpt}". ${next}` });
    });
  }
  log({ type: 'send-unsent-notice', session: r.session, by, id: r.queueId, outcome, told });
  return told;
}

// OpenCode's box: rows behind '┃' closed by a '╹▀▀▀' foot whose width bounds them (a wide pane has a sidebar to its right). The last row
// with text names the model, not the draft. '' = nothing typed; null = no such box.
export function opencodeBox(rawLines) {
  const plain = rawLines.map((l) => stripAnsi(l).replace(/\s+$/, ''));
  const bottom = plain.findLastIndex((l) => /^\s*╹▀{10,}/.test(l));
  if (bottom < 0 || plain.slice(bottom + 1).filter((l) => l.trim()).length > 4) return null;
  const [, indent, foot] = /^(\s*)╹(▀+)/.exec(plain[bottom]);
  const rows = [];
  for (let i = bottom - 1; i >= 0 && plain[i][indent.length] === '┃'; i--) rows.unshift(plain[i].slice(indent.length + 1, indent.length + 1 + foot.length).trim());
  while (rows.length && !rows.at(-1)) rows.pop();
  rows.pop();
  const text = rows.filter(Boolean).join('\n');
  return /^Ask anything(?:…|\.\.\.)/.test(text) ? '' : text;
}

// What the Enter check reads: the whole box ('' = empty, so the text left it), else stall.js's one-row reading; null = cannot tell.
export function promptDraft(pane) {
  const rows = String(pane).split('\n');
  return boxContent(rows) ?? opencodeBox(rows) ?? inputBox(rows).draft;
}

// In a Codex or MiniMax input box the prompt mark's style ENDS right after it and the typed words are plain; a menu's cursor row keeps one
// style over mark and words. That tells them apart: counting numbered rows took a draft like '1. ..' / '2. ..' for a menu (2026-11-30).
// Codex (0.172.0) draws no rules around its box: a bold '›' ('!' in shell mode) in column 0 that is the LAST thing in column 0 (output starts
// there too, the draft's other rows and the footer are indented). The footer follows a blank row; a tall draft scrolls and hides it.
const CODEX_GLYPH = /^(?:\x1b\[[0-9;]*m)*\x1b\[1m(?:\x1b\[(?:3\d|9\d|38;[0-9;]+)m)*[›!](?=\x1b\[0?m|\s*$)/;
const joined = (rawRows, glyph) => rawRows
  .map((l, n) => { const t = stripAnsi(l.replace(/\x1b\[7m[^\x1b]\x1b\[0;2m/, '\x1b[2m').replace(/\x1b\[(?:0;)?2m[\s\S]*?(?:\x1b\[(?:0|22)?m|$)/g, '')); return (n ? t : t.replace(glyph, '')).trim(); })
  .filter(Boolean).join('\n');
function codexBox(rawLines) {
  const plain = rawLines.map((l) => stripAnsi(l).replace(/\s+$/, ''));
  while (plain.length && !plain[plain.length - 1]) plain.pop();
  const i = plain.findLastIndex((l) => /^\S/.test(l));
  if (i < 0 || !CODEX_GLYPH.test(rawLines[i])) return null;
  const gap = plain.lastIndexOf('');
  const text = joined(rawLines.slice(i, gap > i && plain.length - gap <= 5 ? gap : plain.length), /^[›!]/);
  return plain[i].startsWith('!') ? `!${text}` : text;
}

// MiniMax's box: indented rules, the mark right under the top one, every row of it read. A rule typed or pasted INTO the draft is passed over.
// '' = the box is there and holds nothing a person typed; null = no such box (a plain capture, a menu, another agent).
function mcodeBox(rawLines) {
  const plain = rawLines.map((l) => stripAnsi(l).replace(/\s+$/, ''));
  while (plain.length && !plain[plain.length - 1]) plain.pop();
  const rules = plain.flatMap((l, n) => (/^\s+[─━]{3}/.test(l) ? [n] : []));   // a scrolled box's top: '─── ↑ 12 more ───'
  const bottom = rules.pop();
  if (bottom === undefined || plain.length - bottom > 14) return null;
  const top = rules.findLast((n) => n + 1 < bottom && /^\s+›(?:\s|$)/.test(plain[n + 1]));
  if (top === undefined || !/›\s?\x1b\[0?m/.test(rawLines[top + 1])) return null;
  const text = joined(rawLines.slice(top + 1, bottom), /^\s*›/);
  const own = PLACEHOLDERS.test(text) && !typedLookalike(rawLines.slice(0, top + 2));   // its placeholder: on the list AND coloured
  return own ? '' : text;
}

// MiniMax (0.6.3) colours its own placeholder; typed words keep the default colour, also with the cursor on the first one. A row the word
// list set aside but not drawn that way was typed. Only a colour capture can tell: a plain one is left to the list.
function typedLookalike(rawLines) {
  const end = rawLines.findLastIndex((l) => stripAnsi(l).trim()) + 1;   // a fresh pane has blank rows below the box
  for (let i = end - 1; i >= 0 && i >= end - 20; i--) {
    const m = /^((?:\x1b\[[0-9;]*m|\s)*[❯›>])(.*)$/.exec(rawLines[i]);
    if (!m) continue;
    const words = stripAnsi(m[2]).trim();
    if (!rawLines[i].includes('\x1b[') || !PLACEHOLDERS.test(words)) return null;
    const lead = /^(?:\x1b\[[0-9;]*m|\s)*/.exec(m[2].replace(/^(?:\x1b\[(?:0|39|49)?m|\s)+/, ''))[0];
    return /\x1b\[(?:2|3[0-7]|38;[0-9;]+|9[0-7])m/.test(lead) ? null : words;
  }
  return null;
}

// Is something typed in the box right now? Asked before a queued send, a kept wake, an integration or lease note and (draft-hold.js) any non-owner send is typed. Read off the live pane: status.stall exists only after a finished
// turn, so a draft in a fresh or working session was invisible and got submitted with the delivery (bug-959ac0b2, 2026-11-30).
export function typedDraft(pane) {
  const rows = String(pane).split('\n');
  const live = liveBox(rows), box = live?.text ?? null;
  const own = live ? null : codexBox(rows) ?? mcodeBox(rows) ?? opencodeBox(rows);
  if (own !== null) return own || null;
  // shell mode first: inputBox() does not know its prompt and would read an older row
  if (live?.shell) return box;
  // Claude draws its own placeholder dim, so in a colour capture of its box ('❯' and a no-break space) what is left was typed, even
  // words that look like a placeholder (a draft starting 'Message' or 'Try "' was submitted, 2026-11-30)
  if (box && live.prompt.startsWith('❯\u00a0') && rows.some((l) => l.includes('\x1b['))) return box;
  const row = inputBox(rows).draft ?? (box === null ? typedLookalike(rows) : null);
  // without a box of its own (two rules), a numbered row among other numbered rows is a menu's cursor
  if (row) return box === null && /^\d{1,2}[.)]\s/.test(row) && menuOptions(rows.map(stripAnsi)).length > 1 ? null : row;
  return box && !PLACEHOLDERS.test(box) ? box : null;   // a tall draft, or one that starts on its second row
}

const squash = (s) => String(s || '').replace(/\s+/g, '');
const IMAGE_PATH = /@?[^\s@]*\/[^\s]*\.(?:png|jpe?g|gif|webp)\b/gi;
const PASTE_ONLY = /^\[Pasted text #\d+(?: \+(\d+) lines)?\]$/;

// 'ours'  the box holds exactly what we typed          'mixed' our text plus something else (a person added to it)
// 'other' the box holds something else, or nothing
// The box is one placeholder, alone, with the line count our text would collapse to -> that placeholder, else null.
export function pasteLabel(box, text) {
  const label = String(box || '').trim(), m = label.match(PASTE_ONLY);
  return m && Number(m[1] || 0) === String(text).replace(/\n+$/, '').split('\n').length - 1 ? label : null;
}

// For the immediate Enter retry (send-verify.js): the box holds a paste placeholder that is not this send's, by the same rule as recovery.
export function otherPaste(box, text, paste = null) {
  return String(box || '').includes('[Pasted text') && matchDraft(box, text, { paste }) !== 'ours';
}

// 'paste' is the placeholder seen for this delivery before its Enter, null when none was seen.
export function matchDraft(box, text, { ageMs = 0, paste = null } = {}) {
  const have = squash(box), want = squash(text);
  if (!have || !want) return 'other';
  if (have === want) return 'ours';
  const images = (s) => s.replace(/\[Image#\d+\]/g, '\u0001');
  const wantImages = squash(String(text).replace(IMAGE_PATH, '\u0001'));
  if (wantImages.includes('\u0001') && images(have) === wantImages) return 'ours';
  if (PASTE_ONLY.test(String(box).trim())) {
    const label = pasteLabel(box, text);
    return label && (paste ? label === paste && ageMs <= PLACEHOLDER_MS : ageMs <= UNSEEN_PASTE_MS) ? 'ours' : 'other';
  }
  if (have.includes(want.slice(0, 40)) || /\[Pastedtext#\d+/.test(have)) return 'mixed';
  return 'other';
}

// deps: capture(session) -> pane text with ANSI; pressEnter(session); exists(session) -> bool;
// onResolved(record, outcome) for a delivery that was interrupted or left unsent:
//   'resubmitted' we pressed Enter and the box let go     'gone'      it was pasted and has left the box since (someone else sent or cleared it)
//   'edited'      a person added to it: left alone        'stuck'     still there after our one Enter
//   'not_typed'   it never reached the box (deliver again is safe)
export function createSendJournal({ file = null, now = Date.now, capture, pressEnter, exists = async () => true,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)), onResolved = () => {}, onEnded = () => {}, log = () => {}, stableMs = 600, graceMs = 1500 } = {}) {
  let records = [];   // { id, session, text, keys, by, queueId, at, touched, phase: typing|pasted|entered, resubmitted, paste? }
  const live = new Set();   // ids a send of THIS process is still typing or checking: the sweep leaves them alone
  let sweeping = null;
  const save = () => {
    if (!file) return;
    try { writeFileSync(`${file}.tmp`, JSON.stringify({ records }), { mode: 0o600 }); renameSync(`${file}.tmp`, file); }
    catch (e) { log({ type: 'send-journal-save-failed', error: String(e?.message || e).slice(0, 160) }); }
  };
  const orphans = new Set();   // ids read back from the file: the process that typed them is gone
  if (file) {
    try { const j = JSON.parse(readFileSync(file, 'utf8')); records = (j.records || []).filter((r) => r?.id && r.session && typeof r.text === 'string'); } catch { /* none yet */ }
  }
  records.forEach((r) => orphans.add(r.id));
  const find = (id) => records.find((r) => r.id === id);
  const drop = (id) => { live.delete(id); const n = records.length; records = records.filter((r) => r.id !== id); if (records.length !== n) save(); };
  const mark = (id, patch) => { const r = find(id); if (r) { Object.assign(r, patch, { touched: now() }); save(); } };
  const resolve = async (r, outcome) => {
    drop(r.id);
    try { await onResolved(r, outcome); } catch (e) { log({ type: 'send-journal-resolve-failed', session: r.session, error: String(e?.message || e).slice(0, 160) }); }
  };

  // A record held by awaitResult() that ends with no outcome to resolve: 'taken' (it left the box after our Enter) or 'unknown' (given up on)
  const end = async (r, how) => {
    drop(r.id);
    if (!r.awaiting) return;
    try { await onEnded(r, how); } catch (e) { log({ type: 'send-journal-resolve-failed', session: r.session, error: String(e?.message || e).slice(0, 160) }); }
  };

  const readBox = async (session) => { try { return boxContent(String(await capture(session)).split('\n')); } catch { return null; } };

  async function examine(r) {
    const age = now() - r.at;
    if (age > TTL_MS || !(await exists(r.session))) return end(r, 'unknown');
    if (!r.resubmitted && ((r.phase === 'entered' && age > ENTERED_MS) || (squash(r.text).length < SHORT_CHARS && age > SHORT_MS))) return end(r, 'unknown');
    const box = await readBox(r.session);
    // no box to read (another agent's screen, a menu): after our own Enter there is nothing left to check
    if (box === null) {
      if (r.phase === 'entered' && !orphans.has(r.id)) return end(r, 'taken');
      return age > UNREADABLE_MS ? end(r, 'unknown') : undefined;
    }
    const m = matchDraft(box, r.text, { ageMs: age, paste: r.paste });
    if (m !== 'ours') {
      if (r.resubmitted) return resolve(r, 'resubmitted');
      // the normal end: our Enter took it. After a restart, say so, or the send queue would deliver it a second time
      if (r.phase === 'entered') return orphans.has(r.id) ? resolve(r, 'gone') : end(r, 'taken');
      if (m === 'mixed') return resolve(r, 'edited');
      return resolve(r, r.phase === 'pasted' ? 'gone' : 'not_typed');
    }
    if (r.resubmitted) return resolve(r, 'stuck');     // one Enter only
    await sleep(stableMs);                             // still unchanged: nobody is typing into it right now
    if (live.size && records.some((x) => x.session === r.session && live.has(x.id))) return;
    if ((await readBox(r.session)) !== box) return;
    mark(r.id, { resubmitted: true });                 // saved before the key: a crash here must not press twice
    log({ type: 'send-resubmit', session: r.session, by: r.by, phase: r.phase, ageSec: Math.round(age / 1000) });
    await pressEnter(r.session);
  }

  return {
    begin({ session, text, keys = text, by = null, queueId = null }) {
      const t = now(), id = randomUUID();
      records.push({ id, session, text, keys: String(keys), by, queueId, at: t, touched: t, phase: 'typing', resubmitted: false });
      live.add(id); save();
      return id;
    },
    pasted(id) { mark(id, { phase: 'pasted' }); },
    // a capture taken between our paste and our Enter: remember which placeholder is ours. The latest non-empty box wins, so one that turns
    // out not to be alone (somebody's own placeholder was there before ours rendered) is forgotten again.
    shown(id, pane) {
      const r = find(id);
      const box = r && boxContent(String(pane).split('\n'));
      if (!box) return;
      const paste = pasteLabel(box, r.text);
      if (paste !== (r.paste ?? null)) mark(id, { paste });
    },
    // the placeholder shown() recorded for this delivery, null when none
    pasteOf(id) { return find(id)?.paste ?? null; },
    entered(id) { mark(id, { phase: 'entered' }); },
    // the queue typed this entry: true when its submit is not confirmed yet, so the report waits for the record's end (saved: a restart keeps it)
    awaitResult(queueId) {
      const r = records.find((x) => x.queueId === queueId);
      if (r) mark(r.id, { awaiting: true });
      return !!r;
    },
    // this process saw the text leave the box
    done(id) { drop(id); },
    // this process stops watching (unconfirmed, or the send threw): the sweep decides
    release(id) { if (find(id)) { mark(id, {}); live.delete(id); } },
    async sweep() {
      if (sweeping) return sweeping;
      sweeping = (async () => {
        for (const r of [...records]) {
          if (records.some((x) => x.session === r.session && live.has(x.id))) continue;
          if (now() - r.touched < graceMs) continue;
          try { await examine(r); } catch (e) { log({ type: 'send-journal-sweep-failed', session: r.session, error: String(e?.message || e).slice(0, 160) }); }
        }
      })().finally(() => { sweeping = null; });
      return sweeping;
    },
    // an earlier delivery to this session is not settled yet: the send queue must not type on top of it
    blocks: (session) => records.some((r) => r.session === session && (live.has(r.id) || now() - r.at < BLOCK_MS)),
    // shutdown: wait (bounded) until nothing is between its paste and its Enter
    async idle({ timeoutMs = 12000, pollMs = 100 } = {}) {
      for (let waited = 0; live.size && waited < timeoutMs; waited += pollMs) await sleep(pollMs);
      return live.size === 0;
    },
    typing: () => live.size,
    list: () => records.map((r) => ({ ...r })),
  };
}
