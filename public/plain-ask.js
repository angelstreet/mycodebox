// What reaches the owner is in plain words (owner 2026-11-30: "it is too technical ... i dont understand so i cannot answer").
// Approved suggestion 11 (2026-12-06): the labelled template (What happened / You decide / Choice 1 / I recommend / If you do nothing)
// and the harness-word list are gone. Two rules remain: it is the same question, and it is written in plain words with no ids or commands.
// A Summary written as bullet points is an accepted form (owner 2026-12-06). The STATUS line stays the harness's. Pure, no DOM:
// owner-stop-triage.js sends a failing text back, owner-asks.js checks the manager's own questions with the same word list.
import { summaryOf, summaryWhy, SUMMARY_MAX_LINES } from './reader-summary.js';

// The owner's question is read once, not skimmed in a pane: a clear bullet of two sentences is fine (owner 2026-12-14: a 5-bullet Summary
// with lines of 150-365 characters was sent back for a rewrite of something already clear). Only a wall of text is sent back.
export const PLAIN_LINE_MAX = 400, PLAIN_BLOCK_MAX = 1600;
const lengthWhy = (lines) => {
  const total = lines.reduce((n, l) => n + l.length, 0);
  return [
    ...(lines.length > SUMMARY_MAX_LINES ? [`it has ${lines.length} lines, the most is ${SUMMARY_MAX_LINES}`] : []),
    ...(total > PLAIN_BLOCK_MAX ? [`it has ${total} characters, the most is ${PLAIN_BLOCK_MAX}`] : []),
    ...lines.map((l, i) => ({ n: i + 1, len: l.length, head: l.slice(0, 40) })).filter((x) => x.len > PLAIN_LINE_MAX)
      .map((x) => `line ${x.n} ("${x.head}…") is ${x.len} characters, the most is ${PLAIN_LINE_MAX}`),
  ].join('; ');
};

// Internal ids. A name the owner cannot look up is not a word.
const IDS = [
  /\b(?:int|bug|dep|run|wf|ask)-(?=[a-z-]*\d)[0-9a-z]{6,}\b/gi,
  /\bT-\d{6}-[0-9a-f]+\b/gi, /\bTASK-?\d+\b/gi, /\bQ\d+\b/g, /\bD-\d{2,}\b/g,
  /\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b/gi,
];
// Code and harness words: commands, switches, setting and field names, files, paths, and the words only the agents use.
const CODE = [
  /`[^`]*`/g,
  /(?<![\w-])--[a-z][\w-]*/gi,
  /\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/g,
  /(?<![\w/])[\w.-]*\/(?:[\w.-]+\/)+[\w.-]*/g, /(?<![\w])~\/[\w./-]+/g,
  /\b[\w-]+\.(?:js|mjs|ts|tsx|py|md|jsonl?|sh|ya?ml|service)\b/gi,
  // the harness's and the developers' words, machine and service names, and setting names written as one word (the tester's four sentences, 2026-11-30)
  /\b(?:done[- ]check|harness|lanes?|e2e|tmux|panes?|soak|endpoints?|repos?|stderr|regex)\b/gi,
  /\b(?:PRs?|CI|HTTP(?: \d{3})?|JSON)\b|\bAPI\b(?![ -](?:key|token)s?\b)/g,
  /\b(?:vpt|labox|host)-[a-z0-9@-]*[a-z0-9]\b/gi,
  /\b(?!(?:macOS|tvOS|webOS|watchOS)\b)[a-z]{2,}[A-Z][A-Za-z0-9]*\b/g,
  // technology names and short forms: three suggestions with these passed the check (suggestion 1 of tester-98a5f465ab, 2026-11-30)
  /\b(?:(?:GPU|CPU|FIFO|PNG|SDK)s?|SSH|ADB|ffmpeg|ffprobe|H\.?26[45]|D-pad|command[- ]lines?|redroid|waydroid)\b/gi,
  /\b(?!(?:MP[34]|PS[345])\b)[A-Z]{2,}\d+\b/g,
  /\b(?:needs-(?:manager|owner)|accept[- ]final|claim released|closing review|leftovers?|done when|work ?tree|integrate request|integration lane|lease[ds]?|found-bug|time box|rebased?|commit(?:s|ted)?|merg(?:e[ds]?|ing)|branch(?:es)?|deploy(?:s|ed|ing|ment)?)\b/gi,
];
// What the owner cannot act on: commands, switches, paths, file names and setting names (not the harness's vocabulary:
// "branch", "lane" and "done check" are ordinary words to the person who runs this, approved suggestion 11, 2026-12-06).
const COMMANDS = [CODE[0], CODE[1], CODE[2], CODE[3], CODE[4], CODE[5]];
// a web address, with or without https, is how the owner looks at something
const URL_RE = /\bhttps?:\/\/\S+|\b[\w-]+(?:\.[\w-]+)*\.(?:com|org|net|io|ch|fr|dev|app|ai)\b(?:\/\S*)?/gi;
const found = (text, list) => {
  const t = String(text || '').replace(URL_RE, ' ');
  const all = [...new Set(list.flatMap((re) => t.match(re) || []))];
  return all.filter((w) => !all.some((o) => o !== w && o.includes(w) && /-/.test(o) && /\d/.test(w)));   // the hex tail of an id is that id
};
export const codeWordsIn = (text) => found(text, CODE);
export const jargonIn = (text) => found(text, [...IDS, ...CODE]);

const LABELS = [
  ['happened', /^what happened\s*:\s*/i],
  ['decide', /^(?:what )?you (?:must |have to |need to )?decide\s*:\s*/i],
  ['choice', /^choice\s+(\d)\s*[:.)-]\s*/i],
  ['recommend', /^(?:i recommend|recommended)\s*:\s*/i],
  ['nothing', /^if you do nothing\s*:\s*/i],
];
const MID_LABEL = /\s+(?=(?:what happened|(?:what )?you (?:must |have to |need to )?decide|choice\s+\d|i recommend|recommended|if you do nothing)\s*:)/i;

// The labelled lines of the last Summary block. A line with no label is the wrapped rest of the one above (a narrow pane).
export function plainAskOf(text) {
  const out = { happened: '', decide: '', choices: [], recommend: '', nothing: '' };
  const sum = summaryOf(text);
  let last = null;
  // A label in the middle of a line starts its own line: a labelled line written right under a bullet joins that bullet in markdown and in
  // summaryOf (int-wordy 2026-12-05: every label was "missing" and the block "too long" while all of them were there).
  const lines = (sum?.lines || []).flatMap((l) => l.replace(/\*\*/g, '').split(MID_LABEL));
  for (const raw of lines) {
    const line = raw.replace(/\*\*/g, '').trim();
    const hit = LABELS.find(([, re]) => re.test(line));
    if (!hit) { if (last) last.add(line); continue; }
    const [key, re] = hit, m = re.exec(line), rest = line.slice(m[0].length);
    if (key === 'choice') {
      const c = { n: m[1], text: rest };
      out.choices.push(c); last = { add: (x) => { c.text += ` ${x}`; } };
    } else { out[key] = rest; last = { add: (x) => { out[key] += ` ${x}`; } }; }
  }
  return { ...out, sum, lines };
}

// -> { ok, gaps: [plain sentences naming what is wrong], ask }
// ruleOn(id): the owner's per-line switches (public/rule-switches.js RULE_LINES, plain.*); a line turned off is not tested.
export function checkPlainAsk(text, { ruleOn = () => true } = {}) {
  const ask = plainAskOf(text);
  if (!ask.sum) return ruleOn('plain.summary') ? { ok: false, gaps: [summaryWhy(null)], ask } : { ok: true, gaps: [], ask };
  const gaps = [];
  const lines = ask.lines;
  // kept: a block the owner reads on a phone must stay short, and the send-back's own template is not an answer
  const why = lengthWhy(lines);
  if (ruleOn('plain.length') && why) gaps.push(`the block is too long: ${why}`);
  if (ruleOn('plain.placeholders') && /<[a-z][^<>]*>/i.test(lines.join(' '))) gaps.push('the block still holds the <placeholders> of the template');
  const bad = found(lines.join('\n'), [...IDS, ...COMMANDS]);
  if (ruleOn('plain.ids') && bad.length) gaps.push(`ids or commands the owner cannot look up: ${bad.slice(0, 8).join(', ')} (say the same thing in everyday words)`);
  return { ok: !gaps.length, gaps, ask };
}

// What the owner is shown, from a text that passed: its Summary lines as written (bullet points included).
export const plainAskText = (a) => (a.sum?.lines || []).map((l) => `• ${l}`).join('\n');

export const rewriteMessage = (gaps) => {
  return `Plain-words check: your question is the owner's, but the owner cannot answer it as written (not shown to them yet). Wrong: ${gaps.join('; ')}. `
    + 'Send your final message again with the same question under `Summary:`, in everyday words, one short row per line, each under '
    + `${PLAIN_LINE_MAX} characters, with no ids, codes or commands. Then end with the same STATUS word. Change nothing else.`;
};
