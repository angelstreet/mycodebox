// One message bar for sessions and bots (TASK-280, owner 2026-12-06: "reuse the same exact discussion bar ... for bot and
// session"). The bar targets the bot of the open bot card, else the session as before. Pure, no DOM: app.js paints it and
// the tests check it.
import { summaryOf, spokenSummaryOf } from './reader-summary.js';

export const SHARED_ID = 'shared';     // the Shared row of the bot list: a setup, not a chat
export const SPEAK_MAX = 8000;         // tts.js MAX_TEXT

// The bot the bar sends to: the bot the card shows, when it is a bot that chats (not the Shared row, not a disabled
// Native / Linked row, not a bot gone from the list). Multi-target sending is sessions only.
export function dockBot({ cardBot = null, bots = [], multi = false } = {}) {
  if (!cardBot || cardBot === SHARED_ID || multi) return null;
  const b = (bots || []).find((x) => x.id === cardBot);
  return b && !b.disabled ? b : null;
}

// A bot reads a picture with its Vision tools and a text file with its Files tools (the file is copied to its host).
// A webhook bot (a Grok Bot agent) downloads the file itself, so it takes every attachment a session takes.
export const botReadsFiles = (b) => !!b && (b.type === 'webhook' || (b.toolsets || []).some((t) => t === 'vision' || t === 'file'));

// What the bar offers for a bot target. Anything a bot cannot take is greyed (disabled), never explained in a line:
// the terminal keys, multi-target, a picture without Vision / Files. Send stays on while the bot answers: the message
// is queued and runs after the reply (owner 2026-12-08); `running` says Escape stops this thread's turn.
export function botBar(b, thread = null) {
  const running = !!thread && (b.runningThreads || []).includes(thread);
  return { name: b.label, send: true, running, attach: botReadsFiles(b), voice: true, keys: false, multi: false };
}

// What the play button of a bot reply reads: the reply's `Summary:` lines when it has some (as for a session), else the
// reply itself (a bot answers in chat), as plain sentences; '' when too long to read aloud (the chip shows greyed).
export function botSpeech(text) {
  const sm = summaryOf(text);
  const s = sm && sm.lines.length ? spokenSummaryOf(sm.lines)
    : String(text || '').replace(/```[\s\S]*?```/g, ' ').replace(/`([^`]*)`/g, '$1').replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/^\s{0,3}(?:#{1,6}\s+|[-*+]\s+|\d+[.)]\s+|>\s?)/gm, '').replace(/[*_~|]+/g, '').replace(/\s+/g, ' ').trim();
  return s.length > SPEAK_MAX ? '' : s;
}
