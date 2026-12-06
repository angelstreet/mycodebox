// What reaches the owner is in plain words (owner 2026-11-30: "it is too technical ... i dont understand so i cannot answer"). A stop that is the
// owner's carries, in its Summary block (reader-summary.js): what happened, what to decide, each choice and what it does, the recommended one and
// what happens if the owner does nothing. A Summary written as bullet points is an accepted form (owner 2026-12-06): it is not
// forced into those labelled lines, only kept short and free of words the owner cannot read. The STATUS line stays the harness's. Pure, no DOM:
// owner-stop-triage.js sends a failing text back, owner-asks.js checks the manager's own questions with the same word list.
import { summaryOf, summaryWhy, SUMMARY_MAX_CHARS, SUMMARY_MAX_LINES } from './reader-summary.js';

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
const WANTED = {
  happened: '`What happened:`', decide: '`You decide:`', choices: 'at least two `Choice 1:` / `Choice 2:` lines',
  recommend: '`I recommend:`', nothing: '`If you do nothing:`',
};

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
export function checkPlainAsk(text) {
  const ask = plainAskOf(text);
  if (!ask.sum) return { ok: false, gaps: [summaryWhy(null)], ask };
  // Bullet points are an accepted summary form (owner 2026-12-06): the labelled question lines are not required then, and a block
  // written this way is not sent back for missing them. It still has to be short and free of words the owner cannot read.
  if (ask.sum.bulleted) {
    const lines = ask.lines, gaps = [];   // the labels split out of a pane-wrapped bullet still count on their own row
    if (lines.length > SUMMARY_MAX_LINES || lines.some((l) => l.length > SUMMARY_MAX_CHARS)) gaps.push(`the block is too long: ${summaryWhy({ lines })}`);
    if (/<[a-z][^<>]*>/i.test(lines.join(' '))) gaps.push('the block still holds the <placeholders> of the template');
    const jargon = jargonIn(lines.join('\n'));
    if (jargon.length) gaps.push(`technical words the owner cannot read: ${jargon.slice(0, 8).join(', ')} (say what each thing is, in everyday words)`);
    return { ok: !gaps.length, gaps, ask };
  }
  const gaps = [];
  const missing = ['happened', 'decide', 'choices', 'recommend', 'nothing'].filter((k) => (k === 'choices' ? ask.choices.length < 2 : !ask[k].trim()));
  if (missing.length) gaps.push(`missing: ${missing.map((k) => WANTED[k]).join(', ')}`);
  const bare = ask.choices.filter((c) => c.text.split(/\s+/).filter((w) => /[a-z0-9]/i.test(w)).length < 3);
  if (bare.length) gaps.push(`choice ${bare.map((c) => c.n).join(', ')} does not say what it does`);
  if (ask.recommend && ask.choices.length >= 2 && !ask.choices.some((c) => new RegExp(`\\b${c.n}\\b`).test(ask.recommend))) gaps.push('`I recommend:` does not name one of the choice numbers');
  // counted on the lines split at their labels: the pane shows a labelled line under a bullet as part of it, the agent wrote it on its own row
  if (ask.lines.length > SUMMARY_MAX_LINES || ask.lines.some((l) => l.length > SUMMARY_MAX_CHARS)) gaps.push(`the block is too long: ${summaryWhy({ lines: ask.lines })}`);   // which line, how long (owner 2026-12-05: agents re-sent the block guessing)
  // the send-back's own template, still on the pane, is not an answer
  if (/<[a-z][^<>]*>/i.test(ask.sum.lines.join(' '))) gaps.push('the block still holds the <placeholders> of the template');
  const jargon = jargonIn(ask.sum.lines.join('\n'));
  if (jargon.length) gaps.push(`technical words the owner cannot read: ${jargon.slice(0, 8).join(', ')} (say what each thing is, in everyday words)`);
  return { ok: !gaps.length, gaps, ask };
}

// What the owner is shown, from a text that passed: the labelled lines, or the bulleted block as it was written.
export const plainAskText = (a) => a.sum?.bulleted ? a.sum.lines.map((l) => `• ${l}`).join('\n')
  : [`What happened: ${a.happened}`, `You decide: ${a.decide}`,
    ...a.choices.map((c) => `Choice ${c.n}: ${c.text}`), `I recommend: ${a.recommend}`, `If you do nothing: ${a.nothing}`].join('\n');

export const rewriteMessage = (gaps, ask = null) => {
  if (ask?.sum?.bulleted) {
    return `Plain-words check: your question is the owner's, but the owner cannot answer it as written (not shown to them yet). Wrong: ${gaps.join('; ')}. `
      + 'Send your final message again with the same bullet points under `Summary:`, one per row, each under '
      + `${SUMMARY_MAX_CHARS} characters, in everyday words, with no ids, codes, commands or file names. `
      + 'Then end with the same STATUS word. Change nothing else.';
  }
  return `Plain-words check: your question is the owner's, but the owner cannot answer it as written (not shown to them yet). Wrong: ${gaps.join('; ')}. `
    + 'Send your final message again with this block before the STATUS line, in everyday words, with no ids, codes, commands, file names or harness words. '
    + `Only these labelled lines go under Summary:, one per row, each under ${SUMMARY_MAX_CHARS} characters, no bullets above them:\n`
    + 'Summary:\nWhat happened: <one short sentence>\nYou decide: <the one question>\nChoice 1: <the answer> - <what then happens>\nChoice 2: <the answer> - <what then happens>\n'
    + 'I recommend: choice <n>, because <reason>\nIf you do nothing: <what happens>\n'
    + 'Then end with the same STATUS word. Change nothing else.';
};
