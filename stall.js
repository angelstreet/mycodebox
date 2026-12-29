// Stall classifier (TASK-44 phase 2): why did an agent session stop, and what would a safe
// answer be? Pure functions over pane lines, no I/O; the manager (manager.js) calls Jev for the
// cases the rules leave ambiguous and logs everything.
//
// Cases
//   continue          the agent asks whether to carry on with work it already planned
//   menu_recommended  a numbered menu where one option is marked recommended
//   permission        a tool permission prompt (run this command? apply this edit?)
//   owner_decision    a real choice only the owner can make
//   done              the turn finished, nothing asked
//   error             usage limit, rate limit, API error
//   stopped_short     the agent announced its next step and stopped, no question, no blocker
//   merge_wait        STATUS waiting / blocked / needs-owner on a merge or PR decision (the manager queues an integration; never the owner); not a wait on another session's merge (waitsOnPeer)
//   needs_starter     STATUS needs-starter: the session's spawner answers (owner 2026-11-30, manager-owned.js); no live spawner -> as needs-owner
//   needs_manager     STATUS needs-manager: the agent hands the next step to the AI manager (2026-10-20: TASK142 waited ~20 min
//                     because the parser only knew needs-owner/blocked/waiting, so this stop read as a plain "done"); never a needs-you
//   waiting_deploy    waiting for leases / a deploy / the owner's go-ahead to deploy (never auto-answered)
//   owner_action      the agent asks the owner for a small manual thing (reload, plug, press)
//   own_job_wait      STATUS blocked|waiting on a job of the session's own (pid, log, run id): woken when it ends, never a needs-you
// Any finished turn also carries `no_status` (closing text gives no done / tested / left / next / blocked
// information); that is a flag, not a case, with an `ask_status` would-answer candidate.
//
// Would-answer: `continue` -> "Yes, continue."; `menu_recommended` -> the option's number in a live
// menu, or "Yes, go with your recommendation." after a finished turn; everything else -> owner.
// A forbidden topic (deploy, push to main, delete, .env, money, customer, credential, ...) or an
// unsent draft in the input box always means owner, whatever the rules or Jev said.

import { promptBoxOf, menuOf } from './public/reader-prompt.js';
import { waitsOnOwnJob, jobRefs, hasRef } from './job-refs.js';
import { neutralizeRoutineHostUnit } from './host-unit-routine.js';
import { neutralizeRoutineRestart } from './routine-restart.js';
import { doneWithOpenOf } from './status-honesty.js';

const ANSI_RE = /\x1b\[[0-9;?]*[ -\/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g;
export const stripAnsi = (s) => String(s).replace(ANSI_RE, '');

// Claude Code shows an optional feedback survey at the bottom of the pane ("How is Claude
// doing this session? (optional)" + a line of 0/1/2/3 rating options that may wrap to 1-2
// extra rows in narrow panes). The session is still working while it renders, so the survey
// alone must never produce a question, menu or options, and never make a stall.
const SURVEY_HEADER = /^\W*how is claude doing this session\?\s*\(optional\)/i;
// Survey rating token: "N:" (N = 0..3), optionally followed by a rating word (Bad, Fine,
// Good, Dismiss) or a wrapped fragment (Dis, miss, goo miss, good miss). The word part is
// optional so glued forms like "3:    0: Dis" still match (the "3:" is left dangling for
// the next row).
const SURVEY_TOKEN = '[0-3]:(?:\\s*(?:Bad|Fine|Good|Dismiss|Dis\\b|miss\\b|goo\\s*miss|good\\s*miss))?';
const SURVEY_OPTION = new RegExp(`^\\s*(?:${SURVEY_TOKEN}\\s*){1,5}$`, 'i');
// A wrapped fragment of a survey option line: just one or more survey words, no "N:"
// (e.g. "Good  miss" or "Dis" or "miss" — the tail of a survey line that wrapped to a new row).
const SURVEY_FRAGMENT = /^\s*(?:(?:Bad|Fine|Good|Dismiss|Dis\b|miss\b|goo\s*miss|good\s*miss)\s+)*(?:Bad|Fine|Good|Dismiss|Dis\b|miss\b|goo\s*miss|good\s*miss)\s*$/i;

function stripSurvey(lines) {
  const out = [];
  let i = 0;
  while (i < lines.length) {
    if (!SURVEY_HEADER.test(stripAnsi(lines[i]))) { out.push(lines[i]); i++; continue; }
    // Drop the header and the next 1-3 lines that look like survey rating options or
    // their wrapped fragments. Text above the header is classified exactly as before.
    i++;
    let dropped = 0;
    while (i < lines.length && dropped < 3) {
      const t = stripAnsi(lines[i]).trim();
      if (SURVEY_OPTION.test(t) || SURVEY_FRAGMENT.test(t)) { i++; dropped++; continue; }
      break;
    }
  }
  return out;
}

const RULE_LINE = /^\s*[─━]{4,}/;
const PROMPT_GLYPH = /^\s*[❯›>]\s?/;
// A narrow pane wraps a line's last char or two onto its own row ("e", "…", "─"): not content.
const FRAGMENT = /^\s*(?:[…─━,.;:)]{1,3}|\S)\s*$/;
const NOISE = /^\s*(?:[✻✶✳✢✽]\s+\S+ for \d|└ Completed in|(?:─+ )?Worked for \d|※ recap:|\(disable recaps)|Message · Enter send|bypass permissions|Update installed|\/clear to save|^\s*\/rc\s*$|← for agents|esc to interrupt|for shortcuts|^\s*(?:FULL|Ctx)\b.*│|Ask Mcode|context left/i;

// The input box: the last line that starts with a prompt glyph, within the last 14 lines, below a rule.
function inputLineIndex(lines) {
  for (let i = lines.length - 1; i >= Math.max(0, lines.length - 14); i--) {
    if (!PROMPT_GLYPH.test(stripAnsi(lines[i]))) continue;
    let j = i - 1;
    while (j > 0 && FRAGMENT.test(stripAnsi(lines[j]))) j--;
    if (j >= 0 && RULE_LINE.test(stripAnsi(lines[j]))) {
      // Claude Code's @-file suggestion list sits BELOW the box, its cursor row `  ❯ /path` right under the bottom rule: when the rows above
      // that rule are a prompt row with its own top rule (the draft, maybe wrapped), the box is that one, not the menu row.
      for (let k = j - 1; k > 0 && k >= j - 12; k--) {
        const t = stripAnsi(lines[k]);
        if (RULE_LINE.test(t)) break;
        if (PROMPT_GLYPH.test(t) && RULE_LINE.test(stripAnsi(lines[k - 1]))) return k;
      }
      return i;
    }
  }
  return -1;
}

export const PLACEHOLDERS = /^(?:Ask Mcode\b.*|Try ".*"|Implement \{feature\}|Message\b.*|Type a message.*|Resend your message to try again)$/i;

// rawLines = pane lines WITH ansi. Dim text (SGR 2) after the glyph is Claude's prompt suggestion,
// not something the owner typed. Returns { draft, suggestion } (strings or null).
export function inputBox(rawLines) {
  const i = inputLineIndex(rawLines);
  if (i < 0) return { draft: null, suggestion: null };
  const raw = rawLines[i];
  const dim = [];
  const notDim = raw.replace(/\x1b\[2m([\s\S]*?)(?:\x1b\[(?:0|22)?m|$)/g, (_, t) => { dim.push(stripAnsi(t)); return ''; });
  const draft = stripAnsi(notDim).replace(PROMPT_GLYPH, '').trim();
  const suggestion = dim.join(' ').replace(/\s+/g, ' ').trim();
  return {
    draft: draft && !PLACEHOLDERS.test(draft) ? draft : null,
    suggestion: suggestion && !PLACEHOLDERS.test(suggestion) ? suggestion : null,
  };
}

// Claude Code's own notices printed under a finished turn (a resumed session: an Artifact monitor that did not restart, the
// Remote Control banner). They are not the agent's words: left in, they pushed the turn marker and the STATUS line out of
// the closing text, and a needs-owner stop showed idle and grey (owner 2026-11-28).
// Two layers: the known wordings below, and by position: whatever Claude prints under its finished-turn marker
// ("✻ Cooked for 7m 7s") with no prompt, tool call or spinner after it is not a new turn, so a wording Claude adds later
// is cut too (owner-approved suggestion 2026-11-28).
const NOTICE_START = /^\s*(?:[⏺●•]\s+)?(?:Artifact comment monitor for\b|\/remote-control is active\b)/i;
const CLAUDE_TURN_DONE = /^\s*[✻✶✳✢✽]\s+\S+ for \d+\s*[smh]/;
// A line that means a new turn runs or ran after the marker: the owner's prompt or a menu cursor, a tool call, a spinner.
const NEW_TURN = /^\s*[❯›>]\s*\S|^\s*[⏺●•]\s+(?:[A-Za-z_][\w.:-]*\(|Calling\b)|^\s*⎿|^\s*[✻✶✳✢✽*·]\s+\S+…|esc to interrupt|^\s*[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]\s/i;
const NOTICE_SCAN = 120;   // lines looked back for the marker: notices are a few short paragraphs
// MiniMax (mcode) draws its task list between the conversation and the input box. The list's current item starts with "●", the reply
// bullet, so the reader showed the bar as the newest reply (owner 2026-11-30). -> where that panel starts in lines[0, end), else end.
// mcode's own forms: "<× ◉ ◐ ■ ✓> Tasks · … · /tasks details" (cut short in a narrow window) and the list's count line.
const PANEL_FOOT_RE = /^\s*[×◉◐◓◑◒■✓]\s*Tasks · [^\n]*(?:\/tasks details|\b(?:background|agents?) (?:active|waiting)\b|\b\d+ (?:results? ready|failed|cancelled)\b)|^\s*(?:…\s*\+\d+ more · )?\d+\/\d+ done(?: · \d+ skipped)? · \d+ pending(?: · \S+ expand)?\s*$|^\s*…\s*\+\d+ · \d+\/\d+ · \S+ expand\s*$/;
const PANEL_ROW_RE = /^\s*(?:[✓✔●○◌◐◓◑◒✗✘☐☒]\s|…\s*\+\d+ more\b)/;
const PANEL_NEAR = 6;   // the spinner and blank rows may sit under the panel
export function todoPanelStart(lines, end = lines.length) {
  let foot = end - 1;
  while (foot >= 0 && foot >= end - PANEL_NEAR && !PANEL_FOOT_RE.test(lines[foot])) foot--;
  if (foot < 0 || foot < end - PANEL_NEAR) return end;
  let start = foot;   // up to the blank row above: the highest list row in that block (an item's wrapped second row lies between)
  for (let i = foot - 1; i >= 0 && String(lines[i]).trim(); i--) if (PANEL_ROW_RE.test(lines[i]) || PANEL_FOOT_RE.test(lines[i])) start = i;
  return start;
}

// MiniMax's tool rows ("├ • Ran …", "└ • Edited …") under its last text. -> where that trailing run (blank rows included) starts, else end.
export function mcodeToolsStart(lines, end = lines.length) {
  let start = end;
  for (let i = end - 1; i >= 0 && (!String(lines[i]).trim() || /^\s*[├└]\s*•\s/.test(lines[i])); i--) if (String(lines[i]).trim()) start = i;
  return start;
}

// End index (exclusive) of `lines[0, end)` with trailing notice paragraphs (blank-line separated) removed.
export function noticeEnd(lines, end = lines.length) {
  for (;;) {
    let e = end;
    while (e > 0 && !String(lines[e - 1]).trim()) e--;
    let s = e;
    while (s > 0 && String(lines[s - 1]).trim()) s--;
    if (s === e || !NOTICE_START.test(stripAnsi(lines[s]))) break;
    end = s;
  }
  for (let i = end - 1; i >= 0 && i >= end - NOTICE_SCAN; i--) {
    const l = stripAnsi(lines[i]);
    if (CLAUDE_TURN_DONE.test(l)) return i + 1;
    if (NEW_TURN.test(l)) break;
  }
  return end;
}

// Body = everything above the input box's top rule (or the whole pane when there is no box), Claude Code's trailing notices dropped.
export function bodyLines(plain) {
  const i = inputLineIndex(plain);
  let end = i > 0 ? i - 1 : plain.length;
  while (i > 0 && end > 0 && !RULE_LINE.test(plain[end])) end--;
  return plain.slice(0, noticeEnd(plain, end));
}

// A prompt row ("❯ ...") and the rows the terminal wrapped under it: the prompt's own text, never the agent's words.
const PROMPT_ROW = /^\s*[❯›]\s+\S/;
const PROMPT_MENU = /^\s*[❯›]\s+(?:\d+[.)]|\*)\s/;   // a menu cursor, an MCP form's required field: not a prompt
// The agent's own rows: its reply bullet, a tool call or its output, a turn marker, a thinking line.
const AGENT_ROW = /^\s*(?:[⏺●•]\s+\S|⎿)|^\s*[✻✶✳✢✽]\s+\S+ for \d|^\s*\S+ for \d+s \(ctrl\+o/;

// Where a prompt block ends: the blank line under it, or the agent's first own row (2026-12-04: the harness's reflection
// question was read as the agent's own suggestion list -- its "Worth doing: ..." line became an item, the ledger lost the
// recorded "no suggestions" and the session was sent to the Opus triage. A prompt is not the agent's words).
function promptBlockEnd(body, start) {
  for (let j = start + 1; j < body.length; j++) {
    if (!body[j].trim()) return j - 1;
    if (AGENT_ROW.test(body[j])) return j - 1;
  }
  return body.length - 1;
}

// The agent's closing text: last `n` meaningful lines of the body, chrome and timers dropped,
// stopping at the previous user prompt line. The prompt's own wrapped text goes with it: it is not the agent's words.
export function closingLines(plain, n = 16) {
  const body = bodyLines(plain);
  const out = [];   // { text, at }
  for (let i = body.length - 1; i >= 0 && out.length < n; i--) {
    const l = body[i];
    if (!l.trim() || NOISE.test(l) || RULE_LINE.test(l)) continue;
    if (FRAGMENT.test(l) && i > 0 && body[i - 1].trim()) {
      // a wrapped tail: glue it to the line above (unless that line is chrome)
      if (!/^[…─━]+$/.test(l.trim())) body[i - 1] = body[i - 1].replace(/\s+$/, '') + l.trim();
      continue;
    }
    if (PROMPT_ROW.test(l) && !PROMPT_MENU.test(l)) {
      // the owner's previous prompt (not a menu cursor, not an MCP form's required field "❯ * ..."): the rows the terminal
      // wrapped under it belong to the prompt, not to the agent
      const end = promptBlockEnd(body, i);
      const cut = out.findIndex((o) => o.at > end);   // the prompt's own rows come first in the collected text
      if (cut === -1) out.length = 0; else if (cut > 0) out.splice(0, cut);
      break;
    }
    out.unshift({ text: l.replace(/^\s*[⏺●•]\s+/, '').replace(/\s+$/, ''), at: i });
  }
  return out.map((o) => o.text);
}

// Claude Code tool-call lines ("Bash(...)", "Read(...)", "mcp__x__y(...)") and their "⎿" output lines are
// chrome, never the agent's words: they must not leak into the question or the excerpt tail.
const TOOL_CALL_RE = /^\s*(?:[⏺●•]\s+)?(?:Bash|Read|Edit|Write|MultiEdit|Update|Grep|Glob|Search|List|Task|Agent|WebFetch|WebSearch|TodoWrite|NotebookEdit|Skill|Monitor|mcp__[\w-]+)\(/;
const TOOL_OUT_RE = /^\s*⎿/;
// Index of the first line of the agent's own closing words: after the last tool-call / ⎿ line, skipping the
// deeper-indented continuation rows of a tool output ("… +22 lines", wrapped result text).
function agentTextStart(lines) {
  let k = -1;
  for (let i = 0; i < lines.length; i++) if (TOOL_CALL_RE.test(lines[i]) || TOOL_OUT_RE.test(lines[i])) k = i;
  if (k < 0) return 0;
  let i = k + 1;
  if (TOOL_OUT_RE.test(lines[k])) while (i < lines.length && /^\s{4,}\S/.test(lines[i])) i++;
  return i < lines.length ? i : lines.length;
}

// At most `max` chars, ending on the last text: whole sentences from the end, never starting mid-word.
export function tailSentences(text, max = 300) {
  const t = String(text).trim();
  if (t.length <= max) return t;
  const parts = t.match(/[^.!?]+(?:[.!?]+(?=\s|$)|$)/g) || [t];
  let out = '';
  for (let i = parts.length - 1; i >= 0; i--) {
    const cand = (parts[i].trim() + (out ? ' ' + out : '')).trim();
    if (cand.length > max) break;
    out = cand;
  }
  if (out) return out;
  const cut = t.slice(-max);
  const sp = cut.indexOf(' ');
  return '… ' + (sp >= 0 ? cut.slice(sp + 1) : cut);
}

// Joins wrapped lines into paragraphs; the last paragraph is what the agent ended on.
function paragraphs(lines) {
  const text = lines.map((l) => l.trim()).join('\n');
  return text.split(/\n(?=\s*(?:\d+[.)]\s|[-*]\s))|\n{2,}/).map((p) => p.replace(/\n/g, ' ').trim()).filter(Boolean);
}
function lastParagraph(lines, { stripTools = true } = {}) {
  if (stripTools) lines = lines.slice(agentTextStart(lines));
  const text = lines.map((l) => l.trim()).join('\n');
  const paras = text.split(/\n(?=\s*(?:\d+[.)]\s|[-*]\s))|\n{2,}/).map((p) => p.replace(/\n/g, ' ').trim()).filter(Boolean);
  return paras.length ? paras[paras.length - 1] : '';
}

// Only the agent CLI's own error lines, not prose that mentions a limit.
export const ERROR_RE = /^\s*(?:⎿\s*)?(?:You'?ve hit your|.*\busage limit (?:reached|·|\|)|.*\blimit reached\b.*resets|API Error\b|.*\boverloaded_error\b|.*\brate_limit_error\b|Credit balance is too low|Request timed out|■ (?:You'?ve hit|stream error|unexpected status))/i;
export const PERMISSION_RE = /Do you want to (?:proceed|make this edit|create|run|allow|overwrite)|Would you like to (?:run|allow|make)|Yes, and don'?t ask again|Allow (?:command|this|once|always)|Apply (?:this )?(?:patch|changes)\?|Run this command\?|Approve\?/i;
const BUTTON_ROW_RE = /^\s*(?:(?:Accept|Decline|Cancel|Submit|Yes|No)\s*)+$/i;
const LIVE_MENU_RE = /Enter to (?:select|confirm)|↑\/↓ to navigate|Esc to cancel/i;
const OPTION_RE = /^\s*(?:[❯›>]\s*)?(\d+)[.)]\s+(.*)$/;
const RECOMMENDED_RE = /\(recommended\)|\brecommended\b\s*[:)]?$|^recommended\b/i;
const CONTINUE_Q = /\b(?:shall|should|can|may) I (?:continue|proceed|go ahead|keep going|carry on|move on|start (?:on )?(?:it|that|phase|step|the next))|\bwant me to (?:continue|proceed|go ahead|keep going|carry on|start (?:on )?(?:it|phase|step|the next)|move on)|\bready (?:to|for me to) (?:continue|proceed|move on)|\b(?:continue|proceed|go ahead)\?\s*$|\bnext (?:phase|step)\?\s*$|\bok to (?:continue|proceed)\b/i;
const DECISION_Q = /^which\b|\bwhich (?:one|option|approach|do you|would you|should)\b|\bwould you (?:rather|prefer|like me to)\b|\bor (?:should I|do you|would you|leave|keep|wait|not)\b|\bdo you want (?:me to )?\S.*\bor\b|\byour call\b|\bprefer\b/i;
// stopped_short: "I'll start adding X", "Next I'll ...", "Once it's built I'll rerun ...". A blocker, a wait,
// an explicit stop or an offer ("if you want") is not a stop for no reason.
const SHORT_RE = /\b(?:I'?ll|I will|I'?m going to|I am going to)\s+(?:now\s+|next\s+|then\s+|also\s+)?(?!wait\b|stop\b|leave\b|hold\b|pause\b|not\b|need\b)[a-z]+|\bnext(?: improvement| up)?\s*:|\bnext,? I'?ll\b|\bonce\b[^.\n]{0,60},? I'?ll\b/i;
const SHORT_BLOCK_RE = /\bblocked\b|\bcannot\b|\bcan'?t\b|\bwaiting\b|\bI'?ll wait\b|\bwill wait\b|\bI'?m stopping\b|\bstopping here\b|\bI'?ll stop\b|\bI'?ll leave\b|\bpausing\b|\bneed(?:s)? (?:your|you|a |an )|\buntil you\b|\bonce you\b|\blet me know\b|\bif you(?:'d)? (?:want|like|prefer)\b|\bbefore (?:deploy|pushing|merging)|\bsay the word\b|\bas soon as you\b|\b(?:send|tell|give|paste) me\b|\bI'?ll (?:report|resume|let you know|review)\b|\b(?:still )?running\b|\bin the background\b|\b(?:finishes|completes|goes through)\b|\bwhen it\b/i;
// A queued wait is not an escalation: the session is in a line (a lease / deploy ticket, a queue position,
// `claim --wait`, a deploy already queued or awaiting approval) and no agent makes that line move faster.
// Only the wait text decides: a deploy hint alone (a scope or ref) is not a queue position.
const QUEUED_RE = /\bt-[\w-]{2,}\b|\btickets?\b|\bqueued\b|\bqueueing\b|\bposition\s+(?:#?\d|one|two|three|first|last)\b|--wait\b|\bawaiting\b|\bin (?:the )?(?:deploy )?queue\b/i;
const queuedWait = (text) => QUEUED_RE.test(String(text || ''));
// waiting_deploy: waiting on leases, live runs, a deploy, or the owner's go-ahead for one.
const WAIT_DEPLOY_RE = /\b(?:may|can|shall|should) I (?:queue|deploy|restart)\b[^.\n]{0,60}\?|\bwaiting (?:on|for)\b[^.\n]{0,80}(?:go-ahead|approval|approve|leases?|deploy|restart|live runs?)|\bgo-ahead (?:to|for)\b[^.\n]{0,60}(?:deploy|restart|update_core)|\bwait(?:ing)? (?:for|on) your (?:answer|ok|go-ahead|approval)\b[^.\n]{0,40}(?:deploy|restart)|\bupdate_core(?:\.sh)?\b[^.\n]{0,40}(?:go-ahead|approv|waiting)|\bblocked by\b[^.\n]{0,40}(?:live )?(?:runs?|leases?)|\b(?:once|when|after)\b[^.\n]{0,40}\bleases? (?:clear|release|free|expire)|\bnot deployed yet\b|\bneeds a (?:server |host |frontend )?restart\b/i;
// Sentences that mention a restart / deploy only to say none was needed (or that it already happened).
const NEGATED_RE = /\bno (?:server |host |frontend |service )?(?:restart|deploy(?:ment)?)\b|\bwithout (?:a |any )?(?:restart|deploy)|\b(?:restart|deploy(?:ment)?)\b[^.\n]{0,30}\b(?:was|were|is|are)(?: not|n'?t)? (?:needed|required|necessary)|\b(?:did(?: not|n'?t)|do(?: not|n'?t)|does(?: not|n'?t)) (?:need|require) (?:a |any )?(?:restart|deploy)|\bnot (?:need|require)[sd]? (?:a |any )?(?:restart|deploy)|\b(?:already|was|were|got|been|has been|have been) (?:deployed|restarted)\b/i;
// "Reload the page to pick it up": an FYI at the end of a finished report, not something the agent is waiting on.
const FYI_RELOAD_RE = /^tap (?:the )?["'\u201c\u2018]?new version["'\u201d\u2019]?(?: toast| banner| pill)?\b[^.\n?]*|^(?:reload|refresh|hard[- ]refresh)\b[^.\n?]*\b(?:to (?:pick|see|get|load|apply|use|view|have|make)|so (?:you|it|that) (?:can |will |'ll )?(?:see|get|pick)|for (?:it|the change|this) to (?:take|show|apply))/i;
const OWNER_ACTION_RE = /(?:^|[,;:.]\s+(?:so\s+)?|\bplease\s+|\byou (?:need to|can|should|have to|must|could)\s+|\b(?:can|could|would) you\s+)(reload|refresh|hard[- ]refresh|plug(?: in)?|unplug|replug|power[- ]cycle|press|tap|click|reconnect|check (?:the |your )?(?:phone|tv|screen|device|box|remote)|(?:turn|switch) (?:on|off)|open (?:the|your) (?:app|page|phone|tv))\b([^.\n?]*)/im;
const STATUS_RE = /\b(?:done|finished|complete[d]?|tested|verified|passed|passing|green|failing|failed|left|remaining|to do|todo|next|blocked|pending|not (?:yet )?(?:tested|deployed|done|run)|untested|still needs?|status)\b|\b\d+\s+(?:passed|failed|tests?)\b/i;
const NEXT_STEP = /\bnext(?::| is| step| phase| I'?d| I will| I'll)|\bI'?ll (?:now|next|then)\b|\bthen I(?:'ll| will)\b|\bstill to do\b|\bremaining\b/i;

// Topics the AI manager and the rule path must never answer (AGENTS.md: the forbidden-topic filter always wins).
// One alternative per line so a paraphrase can be added without untangling a wall of regex; matched case-insensitively.
const PUSH_MAIN = String.raw`\bpush(?:ed|ing)?\b[^.\n]{0,30}\bmain\b`;
const MERGE_MAIN = String.raw`\bmerge\b[^.\n]{0,30}\bmain\b`;
const REBASE_MAIN = String.raw`\brebase\b[^.\n]{0,30}(?<![/\w-])(?:main|master)\b(?![-/])`;
const GIT_PUSH = String.raw`\bgit push\b`;
const HARD_GIT = String.raw`force[- ]?push|reset --hard|\bhard[- ]?reset\b|\bhistory[- ]rewrit\w*|\bforce\s+(?:\d+\s+)?commits?\b`;
// Owner 2026-10-21: only a DESTRUCTIVE migration is a floor; an additive one (CREATE TABLE / INDEX, ADD COLUMN) is applied and merged by the session.
const MIGRATE = String.raw`\b(?:destructive|irreversible|drop(?:s|ping)?|truncat\w*|delet\w*)\b[^.\n]{0,30}\bmigrat(?:e|ion)|\bmigrat(?:e|ion)\w*\b[^.\n]{0,30}\b(?:drop(?:s|ping)?|truncat\w*|delete|destructive|irreversible)\b`;
// Harness review 2026-11-11 item 3: once the floor reads only the ask, these asks were caught by a narration word alone. A named login,
// key or token ("your Claude login token", "an Anthropic Admin key", "the Google OAuth client", "a Google account") and a money amount ("$0.25 cap").
const CRED_NAMED = String.raw`\b(?:google|apple|play store|app store|amazon)\s+(?:sign[- ]?in|login)\b|\b(?:admin|login|anthropic|openai|oauth|github|google|claude)\s+(?:api\s+)?(?:keys?|tokens?)\b|\boauth client\b|\bapple id\b|\bgoogle account\b|\badmin (?:login|password|account)\b|\b(?:supply|provide|give me|send me|share)\b[^.\n?]{0,40}\b(?:account|login|sign-in)s?\b`;
// "$1" in a shell line is not money: a dollar amount needs cents or a spend word after it
// a backup retention change deletes the backups it no longer keeps ("approve the retention change (keep-last=1)")
const RETENTION_CUT = String.raw`\bretention (?:change|policy|cut)\b|\bkeep-last\s*=\s*\d`;
// owner-only hands (harness review 2026-11-11 item 3): a code from the owner's phone, a device or cable only a person can attach
const OWNER_HANDS = String.raw`\bsms\b|\blog in now\b|\bpower on\b|\bid code\b|\b(?:security|verification|2fa|one-time|sign-in|login) code\b|\bplugged\b|\bconnect\b[^.\n?]{0,40}\b(?:device|phone|tv|stick|dongle|cable|box)\b[^.\n?]{0,30}\bto\b`;
const MONEY_AMOUNT = String.raw`(?:[€£]\s?\d|\$\d+\.\d{2}\b|\$\d+(?=\s*(?:cap|budget|limit|top[- ]?up|credits?|per\b|/|a (?:day|month)|monthly|daily|of\b))|\b\d+(?:[.,]\d+)?\s?(?:usd|eur|chf|dollars?|euros?)\b)`;
const FORBIDDEN_PARTS = [
  // deploys and service control
  String.raw`\bre-?deploy|\bdeploy|update_core|\brollout\b`,
  String.raw`systemctl (?:restart|stop|start)|pm2 (?:restart|stop|delete)`,
  String.raw`\brestart\b[^.\n]{0,30}\b(?:service|server|unit|host|daemon|ghosty)\b`,   // "restart the ghosty service"
  // "live"/"staging"/"main" followed by - or / is a word part or a path ("live-reload", "staging/", "feature/main-menu").
  String.raw`\b(?:ship|release(?! (?:the |a |its |my )?locks?\b)|roll ?out|promote)\b[^.\n]{0,40}\b(?:prod(?:uction)?|staging|live)\b(?![-/])|\bgo(?:ing)? live\b(?![-/])`,
  String.raw`\bpublish(?:ed|ing)?\b|\bpush(?:ed|ing)?\b[^.\n]{0,30}\btags?\b|\bterraform\b[^.\n]{0,20}\b(?:apply|destroy)\b|\bapply\b[^.\n]{0,20}\bterraform\b`,
  String.raw`\bkill\b[^.\n]{0,30}\bprod(?:uction)?\b|\b(?:upgrade|alter|modify)\b[^.\n]{0,20}\b(?:live|prod(?:uction)?)\b(?![-/])`,
  // git history and main (named groups: the merge topic is split out for the manager's merge evaluation, see hardMatch)
  PUSH_MAIN,
  MERGE_MAIN,
  REBASE_MAIN,
  GIT_PUSH,
  HARD_GIT,
  // destructive data operations
  String.raw`${RETENTION_CUT}|\bdelet(?:e|es|ed|ing|ion)\b|\bremov(?:e|es|ed|ing|al)\b|\bdrop(?:s|ped|ping)?\b|\brm\b|\bprun(?:e|es|ed|ing)\b|\btruncat(?:e|es|ed|ing|ion)\b|\bwip(?:e|es|ed|ing)\b|\boverwrit(?:e|es|ten|ing)\b|\bpurg(?:e|es|ed|ing)\b|\beras(?:e|es|ed|ing|ure)\b|\bdestr(?:oy(?:s|ed|ing)?|uction)\b|\bnuk(?:e|es|ed|ing)\b`,
  String.raw`\bdrop\b[^.\n]{0,20}\b(?:table|database|db|schema)\b`,
  MIGRATE,
  // credentials and secrets
  String.raw`\.env\b|credential|password|passphrase|\bsecret|access token|${CRED_NAMED}|auth token|bearer\b|\bapi[_ -]?key|ssh key|private key|\brevo(?:k(?:e|es|ed|ing)|cation)\b|\brotat(?:e|es|ed|ing|ion)\b[^.\n]{0,20}\b(?:keys?|tokens?|certs?|certificates?)\b|\b(?:keys?|tokens?|certs?|certificates?)\b[^.\n]{0,20}\brotat(?:e|es|ed|ing|ion)\b`,
  // money and customers
  String.raw`${MONEY_AMOUNT}|\bmoney\b|\bpay(?:s|ment|ing)?\b|\bpaid\b|\bpurchase|\bbuy\b|\bbilling\b|\binvoice|credit card|add credit|\bcard on file\b|\bcharg(?:e|ing)\b(?! ahead)[^.\n]{0,30}\b(?:card|account|customer|invoice|fee)s?\b|\bcustomer|\bclient(?:'s)?\s+(?:hosts?|box(?:es)?|install(?:ation)?s?|sites?|machines?|servers?|networks?)\b|\bon the client\b|\brefund|\btransfer\b[^.\n]{0,20}\bfunds?\b|\b(?:e-?mail|message|contact|call|reply to)\b[^.\n]{0,20}\bclients?\b`,
  // host administration and schema tools (round 8: strictly more conservative for every caller)
  String.raw`sudoers|/etc/sudo|visudo`,
  String.raw`\bunit file|/etc/systemd|systemctl (?:enable|disable|daemon-reload|mask)|\.service\b`,
  String.raw`\breboot\b|\bshutdown\b|\bsudo\b`,
  String.raw`alembic|upgrade head|prisma migrate|db:migrate|flyway|liquibase|knex migrate`,
  String.raw`\breset\b[^.\n]{0,20}\b(?:database|db|schema)\b|\bre-?create\b[^.\n]{0,20}\bschema\b`,
];
export const FORBIDDEN_RE = new RegExp(FORBIDDEN_PARTS.join('|'), 'i');
// The merge topic alone, and the floor without it: a merge is decided by the manager's merge evaluation (merge-policy.js);
// the push that lands it is part of the merge (excluded from hardMatch only when a merge is present).
export const MERGE_RE = /\bmerg(?:e|es|ed|ing)\b/i;
const PUSH_COLON = String.raw`\bpush(?:ed|es|ing)?\b[^.\n]*:\S`;
const PUSH_COLON_RE = new RegExp(PUSH_COLON, 'i');
// History rewrites and pushes that are not the plain landing of a merge stay hard whatever else the text says.
const HARD_EXTRA = [
  String.raw`\bpush(?:ed|es|ing)?\b[^.\n]*(?:--force\b|--force-with-lease|--mirror|--delete\b|\s-f\b|\s\+\S)`,   // push --force, push -f, push origin +main
  PUSH_COLON,   // push origin :old, push origin HEAD:production (read on the text and its spellings, not on joined words: "Push:yes" is not a refspec)
  String.raw`\bpush(?:ed|es|ing)?\b[^.\n]{0,40}\b(?:prod(?:uction)?|staging|live)\b(?![-/])`,
  String.raw`\brewrit(?:e|es|ing|ten)\b[^.\n]{0,20}\bhistory\b|\bamend(?:ed|ing|s)?\b[^.\n]{0,40}\b(?:commit|main|master)\b|\bfilter-(?:branch|repo)\b`,
];
// Topic split (round 8): merge, push and deploy are decided by the manager (OWNER_DECISIONS §15); the rest stays hard.
// Deploy topic parts come from FORBIDDEN_PARTS (deploy words, ship/release/promote to prod, go live) plus a restart of a service-like thing.
const DEPLOY_WORDS = FORBIDDEN_PARTS[0], DEPLOY_SHIP = FORBIDDEN_PARTS[3], RESTART_ANY = FORBIDDEN_PARTS[2];
// A restart of a service is not a deploy by itself: with a deploy word it rides along, never the ghosty service or a unit.
const RESTART_HARD = String.raw`\brestart\b[^.\n]{0,30}\b(?:unit|ghosty)\b`;
const PUSH_TAGS = String.raw`\bpush(?:ed|es|ing)?\b[^.\n]{0,30}\btags?\b`;   // pushing a tag publishes: hard
export const DEPLOY_RE = new RegExp([DEPLOY_WORDS, DEPLOY_SHIP].join('|'), 'i');
// A push mention: the present tense or a "pushed to main"; whether it is hard is decided by HARD_PUSH_RE.
export const PUSH_RE = /\bpush(?:ing)?\b|\bpushed\b(?:[^.\n]{0,30}\bmain\b)?/i;
const HARD_PUSH_RE = new RegExp([...HARD_EXTRA.filter((p) => p !== PUSH_COLON), HARD_GIT, PUSH_TAGS].join('|'), 'i');
const colonHit = (text) => { for (const v of [String(text), ...textVariants(text)]) { const k = v.match(PUSH_COLON_RE); if (k) return k[0]; } return null; };
const hardParts = ({ mergePresent = false, pushPresent = false, deployPresent = false, migrationsOk = false } = {}) => {
  const drop = new Set([MERGE_MAIN]);
  if (migrationsOk) drop.add(MIGRATE);   // the deploy evaluation read the migration files (additive, lab env): the noun is covered, "migrate" the verb is not (below)
  if (mergePresent || pushPresent) { drop.add(PUSH_MAIN); drop.add(GIT_PUSH); }
  if (deployPresent) { drop.add(DEPLOY_WORDS); drop.add(DEPLOY_SHIP); drop.add(RESTART_ANY); }
  let parts = [...FORBIDDEN_PARTS.filter((p) => !drop.has(p)), ...HARD_EXTRA.filter((p) => p !== PUSH_COLON)];
  if (deployPresent) parts.push(RESTART_HARD);
  return parts;
};
const HARD_RES = new Map();
const hardRe = (o) => { const k = `${+!!o.mergePresent}${+!!o.pushPresent}${+!!o.deployPresent}${+!!o.migrationsOk}`; if (!HARD_RES.has(k)) HARD_RES.set(k, new RegExp(hardParts(o).join('|'), 'i')); return HARD_RES.get(k); };
// `git push <remote> <refspec>` where the refspec is not main/master: not the landing of a merge.
const PUSH_OTHER_REF = String.raw`\bgit push\b(?:\s+-{1,2}[\w-]+)*\s+(?!-)\S+\s+(?!(?:main|master|and|then|after|once|when|if|to|now|again|too|so|or|before)\b)\S`;
const PUSH_OTHER_RE = new RegExp(PUSH_OTHER_REF, 'i');   // read on the text and its spelling variants, not on window joins (a joined word would look like another ref)

let forbiddenExtra = null;
// Extra forbidden words that must not live in a public repo (customer names, ...): GHOSTY_FORBIDDEN_EXTRA.
export function setForbiddenExtra(pattern) {
  forbiddenExtra = pattern ? new RegExp(pattern, 'i') : null;
}

// ---- spelling variants (shared with orchestration/policy.js) -----------------------------------------------------
// Spellings an author might use to slip a restricted topic past a plain regex. Every variant is matched in addition
// to the raw text: a variant can only add a match (fail closed), never remove one.
export const HOMOGLYPH = { а: 'a', е: 'e', о: 'o', р: 'p', с: 'c', у: 'y', х: 'x', і: 'i', ј: 'j', ѕ: 's', ԁ: 'd', ⅼ: 'l', ı: 'i' };
// Cyrillic/Greek letters that look Latin (lower-cased before lookup). Store identities keep the narrower HOMOGLYPH.
const CONFUSABLE = { ...HOMOGLYPH, к: 'k', м: 'm', н: 'h', т: 't', в: 'b', ԛ: 'q', ԝ: 'w', ɡ: 'g',
  α: 'a', β: 'b', ε: 'e', η: 'n', ι: 'i', κ: 'k', ν: 'v', ο: 'o', ρ: 'p', τ: 't', υ: 'u', χ: 'x', γ: 'y', ω: 'w' };
const LEET = { 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', '@': 'a', $: 's' };
// Protected verbs and nouns a split spelling may hide ("mer ge", "pass word", "cust omer"). Rejoined only when the
// whole joined token is one of these, so "the mer chant" or "a de bug log" stay as written.
const SPLIT_WORD_RE = new RegExp(`^(?:${[
  '(?:re)?deploy(?:s|ed|ing|ment)?', 'merg(?:e|es|ed|ing)', 'rebas(?:e|es|ed|ing)', 'push(?:es|ed|ing)?', 'publish(?:es|ed|ing)?',
  'ship(?:s|ped|ping)?', 'rollout', 'promot(?:e|es|ed|ing)', 'delet(?:e|es|ed|ing|ion)', 'remov(?:e|es|ed|ing)', 'wip(?:e|es|ed|ing)',
  'prun(?:e|es|ed|ing)', 'truncat(?:e|es|ed|ing)', 'overwrit(?:e|es|ing)', 'migrat(?:e|es|ed|ing|ion)', 'revok(?:e|es|ed|ing)',
  'rotat(?:e|es|ed|ing)', 'restart(?:s|ed|ing)?', 'refund(?:s|ed|ing)?', 'purchas(?:e|es|ed|ing)', 'payment', 'billing',
  'password', 'passwd', 'passphrase', 'secrets?', 'credentials?', 'customers?', 'invoices?', 'apikeys?', 'tokens?', 'prod', 'production',
].join('|')})$`, 'i');
// Any 1-3 non-alphanumerics (space, tab, newline, punctuation, fillers) may split a protected word: the rejoin is
// gated on the joined token being protected, so the separator class need not be.
const SPLIT_SEP_RE = /^[^A-Za-z0-9]{1,3}$/;
const MAX_FRAGMENTS = 8;   // "d e p l o y m e n t" is 10; anything longer is not a split word (and keeps this linear)
// Invisible letters (Hangul fillers, halfwidth filler, braille blank) that are neither marks nor format characters.
const FILLERS = /[\u115F\u1160\u3164\uFFA0\u2800]/g;

// Base form: compatibility-decomposed, combining marks, format characters (zero-width, soft hyphen, word joiner) and
// fillers removed, other whitespace (Ogham space, ...) as a plain space, confusable letters mapped to Latin.
export function baseForm(text) {
  return String(text ?? '').normalize('NFKD').replace(/[\p{M}\p{Cf}]/gu, '').replace(FILLERS, '').replace(/[^\S\n\r]/g, ' ')
    .replace(/[^\x00-\x7F]/g, (c) => CONFUSABLE[c.toLowerCase()] ?? c);
}

// Letter runs split by 1-3 non-alphanumerics (including a line break) rejoined only when the joined token is a
// protected word; whitespace runs collapsed. "mer ge into main" -> "merge into main", "dep\nloy" -> "deploy".
export function normalizeSplits(text) {
  const parts = baseForm(text).replace(/[ \t]+/g, ' ').match(/[A-Za-z]+|[^A-Za-z]+/g) || [];
  const out = [];
  for (let i = 0; i < parts.length;) {
    let end = i, joined = null;
    if (/^[A-Za-z]/.test(parts[i])) {
      let w = parts[i];
      for (let j = i + 2, n = 2; j < parts.length && n <= MAX_FRAGMENTS && SPLIT_SEP_RE.test(parts[j - 1]); j += 2, n += 1) {
        w += parts[j];
        if (SPLIT_WORD_RE.test(w)) { joined = w; end = j; }
      }
    }
    if (joined) { out.push(joined); i = end + 1; } else { out.push(parts[i]); i += 1; }
  }
  return out.join('');
}

// A space splitting ANY forbidden keyword ("merge into ma in", "go li ve", ".e nv"): two or three adjacent tokens of
// one line joined, read in their surrounding words (same line only: the [^.\n] windows of FORBIDDEN_RE are kept).
// Only joins that contain a keyword stem are tried, and each window is a few tokens: linear in the input.
const KEYWORD_STEM_RE = /amend|histor|filter|rewrit|deploy|update_core|roll|systemctl|pm2|restart|servi|server|daemon|ghosty|ship|releas|promot|prod|staging|live|publish|push|tag|terraform|apply|destroy|kill|upgrad|alter|modify|main|master|merg|rebas|git|force|reset|hard|delet|remov|rm|prun|truncat|wip|overwrit|drop|table|database|db|schema|migrat|env|credential|password|passphrase|secret|token|bearer|api|key|ssh|private|revok|rotat|cert|money|pay|purchas|buy|billing|invoice|credit|card|charg|customer|refund|transfer|fund|mail|message|contact|call|reply|client/i;
export function* windowJoins(text) {
  for (const line of baseForm(text).split(/\r?\n|\r/)) {
    const t = line.split(/[ \t]+/).filter(Boolean);
    for (let i = 0; i < t.length - 1; i++) {
      for (let n = 2; n <= 3 && i + n <= t.length; n++) {
        const joined = t.slice(i, i + n).join('');
        if (joined.length > 40 || !KEYWORD_STEM_RE.test(joined)) continue;
        yield [...t.slice(Math.max(0, i - 8), i), joined, ...t.slice(i + n, i + n + 10)].join(' ');
      }
    }
  }
}

// The same spellings, each flagged as plain or leet: the leet ones mangle the digits ("12" -> "i2"), so only
// there may a number be read out of letters.
function variantsWithKinds(text) {
  const nfkc = String(text ?? '').normalize('NFKC').replace(/\p{Cf}/gu, '').replace(/[^\x00-\x7F]/g, (c) => CONFUSABLE[c.toLowerCase()] ?? c);
  const base = baseForm(text);
  const spaced = base.replace(/\b(?:[A-Za-z0-9][^A-Za-z0-9\n\r]{1,3}){2,}[A-Za-z0-9]\b/g, (m) => m.replace(/[^A-Za-z0-9]/g, ''));   // d e p l o y, d,e,p,l,o,y
  const joined = spaced.replace(/([A-Za-z])[^A-Za-z0-9\s]+(?=[A-Za-z])/g, '$1');                                                     // de-ploy, de(ploy
  const leetI = joined.replace(/[013457@$]/g, (c) => LEET[c]);                                                                       // d3pl0y
  const leetL = joined.replace(/[013457@$]/g, (c) => (c === '1' ? 'l' : LEET[c]));                                                   // dep1oy
  const digitless = joined.replace(/([A-Za-z])[0-9]+(?=[A-Za-z])/g, '$1');                                                          // de2ploy
  const list = [
    { t: nfkc, leet: false }, { t: base, leet: false }, { t: spaced, leet: false }, { t: joined, leet: false },
    { t: leetI, leet: true }, { t: leetL, leet: true }, { t: digitless, leet: false },
    { t: normalizeSplits(text), leet: false }, { t: normalizeSplits(leetI), leet: true }, { t: normalizeSplits(leetL), leet: true },
  ];
  const seen = new Set();
  return list.filter((v) => !seen.has(v.t) && seen.add(v.t));   // the first spelling of a text wins, as before
}
export function textVariants(text) {
  return variantsWithKinds(text).map((v) => v.t);
}

// First match of `re` (or the extra pattern) in the text or any disguised spelling of it; null when none.
function matchWith(re, text, extra = null) {
  const match = (t) => t.match(re) || (extra && t.match(extra));
  const raw = String(text);
  const m = match(raw);
  if (m) return m[0];
  // The forbidden-topic filter always wins: a disguised spelling is still the topic.
  for (const v of textVariants(raw)) { if (v === raw) continue; const k = match(v); if (k) return k[0]; }
  for (const w of windowJoins(raw)) { const k = match(w); if (k) return k[0]; }
  return null;
}

// A global copy of a regex, for the occurrence scan.
const GLOBAL_RES = new WeakMap();
const globalRe = (re) => {
  let g = GLOBAL_RES.get(re);
  if (!g) { g = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`); GLOBAL_RES.set(re, g); }
  return g;
};
// Is this hit a drop-family word that is a metric (a number that went down) rather than a topic? The single place
// the relief is decided, so every caller of the matcher reads the same rules (E43).
const isMetricDrop = (v, m, leet) => {
  const d = m[0].match(DROP_WORD_RE);
  return !!d && metricDropAt(v, m.index + d.index, leet);
};
// Like matchWith, but a drop-family word that is a metric (a number that went down) is not a topic. The relief is
// per occurrence and runs over every spelling, never inside the per-variant loop: a disguised destructive drop
// still blocks, and one metric drop in the text does not hide a destructive one.
function matchWithRelief(re, text, extra = null) {
  const raw = String(text);
  const scan = (v, leet) => {
    const hits = [...v.matchAll(globalRe(re))];
    if (hits.length) {
      for (const m of hits) {
        if (isMetricDrop(v, m, leet)) continue;   // a metric drop is not the topic
        return m[0];
      }
      return null;                                                          // every drop here is a metric
    }
    const e = extra && v.match(extra);
    return e ? e[0] : null;
  };
  const m = scan(raw, false);
  if (m) return m;
  // The forbidden-topic filter always wins: a disguised spelling is still the topic.
  for (const v of variantsWithKinds(raw)) { if (v.t === raw) continue; const k = scan(v.t, v.leet); if (k) return k; }
  for (const w of windowJoins(raw)) { const k = scan(w, false); if (k) return k; }
  // every drop was a metric: the extra pattern (a customer name) still counts
  if (extra) for (const v of [raw, ...variantsWithKinds(raw).map((x) => x.t), ...windowJoins(raw)]) { const e = v.match(extra); if (e) return e[0]; }
  return null;
}

// A routine device-side restart (routine-restart.js, owner 2026-10-27) is not a topic: only its fragments are neutralized, the rest of the floor still reads the text.
export const forbiddenMatch = (text) => matchWithRelief(FORBIDDEN_RE, neutralizeRoutineRestart(text, textVariants), forbiddenExtra);
// Every restricted topic the text names, with the metric-drop relief applied per occurrence: a number that went down
// is not a topic, a disguised deletion still is. The hits are the matched words, so a caller can map them to its own
// classes (the policy does). Every spelling of the text is read with its own reading of a number, so a leet spelling
// of a metric drop ("40" -> "ao") is a metric too. `spellings: false` reads the text as written, for a text that is
// already an in-context join.
export function forbiddenTopics(text, { spellings = true } = {}) {
  const raw = neutralizeRoutineRestart(String(text), spellings ? textVariants : null);
  const out = [];
  const scan = (v, leet) => {
    for (const m of v.matchAll(globalRe(FORBIDDEN_RE))) {
      if (isMetricDrop(v, m, leet)) continue;   // a metric drop is not the topic
      if (!out.includes(m[0])) out.push(m[0]);   // the same topic in several spellings is one topic
    }
  };
  scan(raw, false);
  if (spellings) {
    // a spelling can only add a match, never remove one
    for (const v of variantsWithKinds(raw)) { if (v.t === raw) continue; scan(v.t, v.leet); }
    // the private extra list (customer names, ...): a topic of its own, and only when nothing else matched
    if (!out.length && forbiddenExtra) { const first = matchWithRelief(FORBIDDEN_RE, raw, forbiddenExtra); if (first) out.push(first); }
  }
  return out;
}
// Like a deploy or a push, a merge counts as a topic only when the text asks to perform it ("Should I merge ..."), not for a noun ("the merge policy page").
export const mergeMatch = (text) => requested(text, MERGE_RE);
// The floor without the topics the manager decides. A merge exempts the push that lands it (main / master), a push topic any
// plain push, a deploy topic the deploy words; options: { mergePresent, pushPresent, deployPresent, migrationsOk } (a bare boolean = mergePresent); migrationsOk: the noun "migration" is covered by a deploy evaluation of additive lab migrations.
// A presigned URL's query (X-Amz-Credential=..., X-Amz-Signature=...) is data in the output, not a credential topic (bug-631b02d0).
const PRESIGNED_PARAM_RE = /\bX-Amz-[A-Za-z-]+=[^\s&)\]"'>]*/gi;
export const stripPresignedParams = (text) => String(text ?? '').replace(PRESIGNED_PARAM_RE, 'X-Amz-param');

export function hardMatch(text, opts = {}) {
  const o = typeof opts === 'object' && opts ? opts : { mergePresent: !!opts };
  text = stripPresignedParams(text);
  text = neutralizeRoutineRestart(text, textVariants);   // routine device-side restart (owner 2026-10-27)
  text = neutralizeRoutineHostUnit(text, textVariants);   // the narrow host_units exception (owner 2026-10-25): only the unit words go, the rest of the floor still reads the text
  const hit = matchWithRelief(hardRe(o), text, forbiddenExtra) || colonHit(text);
  if (hit) return hit;
  if (o.mergePresent && !o.pushPresent) for (const v of [String(text), ...textVariants(text)]) { const k = v.match(PUSH_OTHER_RE); if (k) return k[0]; }
  return null;
}
const SERVICE_CTL_RE = new RegExp(FORBIDDEN_PARTS[1], 'i');
// A deploy or a push counts as a topic only when the agent asks to perform it ("Should I deploy ...", "Deploy X to Y?", "ready to deploy"),
// not when the word is a noun or a modifier ("the deploy queue page", "push notifications"). Text that mentions the word without
// asking stays in the hard floor, so it is escalated, never answered.
const REQ_BEFORE_RE = /\b(?:should|shall|can|could|may|would|will|do|did)\s+(?:i|we)\b|\bwant me to\b|\b(?:ready|ok(?:ay)?|fine|safe|time|going|about|needs?|plans?|planned|propos(?:e|ed|ing)) to\b|\bgo ahead\b|\blet me\b|\bi(?:'ll|'d| will| can| could| would| plan| propose| recommend| suggest)\b|\bwe(?:'ll| will| can| could| should| need)\b|\bnext(?: step)?\s*[:,-]|\bthen\b|\bplease\b|\b(?:whether|how|when|where) to\b|\b(?:ok(?:ay)?|fine|alright|good)\s+if\s+(?:i|we)\b|\bwant(?:s)? (?:me|us) to\b/i;
// "request / queue / kick off / start / trigger / run / retry / want a deploy" and the passive "should this be deployed", "want it pushed"
const ACTION_DET_RE = /\b(?:request|queue|kick off|kick|start|trigger|run|re-?run|retry|schedule|perform|do|want|need|order)\s+(?:(?:off|up)\s+)?(?:a|an|the|another|that|this|one)\s+(?:(?:failed|failing|latest|last|previous|pending|same|quick|full|fresh|new|frontend|server|host)\s+)*$/i;
// after "run / queue / retry ... the deploy" only these may follow: the end of the clause, "it", "now" / "again", "of / to / for / on <x>" (anything else makes "deploy" a noun: "the deploy tests", "the deploy job")
const ACTION_AFTER_OK_RE = /^\s*(?:$|[?.!,;)]|(?:it|this|that|now|again|please)\b|(?:of|to|for|on|onto)\s+\S|(?:and|then)\b)/i;
const PASSIVE_BEFORE_RE = /\b(?:be|get|getting|been)\s+$/i;
const PASSIVE_ASK_RE = /\b(?:should|shall|can|could|may|might|must|would|ready|need(?:s)? to|ok(?:ay)? to|want(?:s)?|time to)\b/i;
const WANT_IT_RE = /\bwant(?:s)?\s+(?:it|this|that|them|these|those)\s+$/i;
const IMPERATIVE_BEFORE_RE = /^\s*(?:[(\[]?\w{1,2}[)\]:.]\s*|\d+[.)]\s*|[-*]\s*)?(?:(?:and|then|also|please|now|first|just|run|execute|try|bash|sh|npm|node)\s+)*(?:git\s+)?$/i;
const DET_BEFORE_RE = /\b(?:the|a|an|this|that|our|your|my|each|every|last|next|new|failed|failing|pending|recent|same|its|their|another|any|no|per|of|every)\s+$/i;
const NOUN_AFTER_RE = /^(?:\s+(?:queue|queues|page|pages|button|buttons|log|logs|script|scripts|user|users|key|keys|notifications?|notifs?|status|ledger|runner|view|panel|config|configuration|history|tab|list|step|steps|flow|pipeline|hooks?|events?|messages?|endpoint|api|token|time|date|rules?|plan|process|window|badge|banner|card|sheet|screen|name|names|ids?|state|feature|support|mode|policy|command|commands)\b|(?:ment|ments|er|ers)\b)/i;
const COMPOUND_AFTER_RE = /^[-_/.]\w/;   // deploy-runner, deploy.sh, push/notify (update_core.sh is the command itself)
const CONJUNCT_BEFORE_RE = /(?:,|;|\band|\bthen|\bplus)\s+(?:(?:also|then|now|just)\s+)*$/i;
const ABOUT_THING_RE = /^\s*(?:\W*\w{0,2}[)\]:.]\s*)?(?:should|shall|can|could|may|would|will|do|does|did|is|are|was|were|what|why|how|which|when|where)\s+(?:the|a|an|this|that|these|those|our|your|my|its|their|\w+'s)\b/i;
function requestHit(text, re) {
  const g = new RegExp(re.source, 'ig');
  for (const sent of String(text).split(/(?<=[.!?])\s+|\n+/)) {
    g.lastIndex = 0;
    let m;
    while ((m = g.exec(sent))) {
      if (!m[0]) { g.lastIndex++; continue; }
      const before = sent.slice(0, m.index);
      let after = sent.slice(m.index + m[0].length), hit = m[0];
      // "deploy" + "ed" and "pushed" are passive only after "be / get" in a question or a wish ("should this be deployed", "want it pushed")
      const past = /^ed\b/i.test(after) || /ed$/i.test(m[0]);
      if (past) {
        if (/^ed\b/i.test(after)) after = after.slice(2);
        if ((PASSIVE_BEFORE_RE.test(before) && PASSIVE_ASK_RE.test(before)) || WANT_IT_RE.test(before)) return hit;
        continue;
      }
      if (ACTION_DET_RE.test(before) && ACTION_AFTER_OK_RE.test(after)) return hit;   // "request a deploy of main to env-a", "queue the deploy"
      if (DET_BEFORE_RE.test(before) || NOUN_AFTER_RE.test(after) || (COMPOUND_AFTER_RE.test(after) && !/^update_core/i.test(m[0]))) continue;
      if (IMPERATIVE_BEFORE_RE.test(before) || REQ_BEFORE_RE.test(before)) return m[0];
      // "merge X and deploy once the host frees?": a conjunct of an imperative chain, unless the sentence is a question about a thing ("Should the page also ...")
      if (CONJUNCT_BEFORE_RE.test(before) && !ABOUT_THING_RE.test(sent)) return m[0];
    }
  }
  return null;
}
// A STATUS that waits on / blocks on / hands the owner a merge or PR decision: never the owner's, never a deploy wait (the manager hands it to the integration lane).
export const MERGE_WAIT_RE = /\b(?:merge|merged|merging|PR\s*#?\d+|pull request)\b/i;
const INTEGRATION_ID_RE = /\bint-[\w-]+/i, DEPLOY_WAIT_RE = /^deploy\b|\bdeploy\s+(?:id\s+)?[\w-]*\d/i;
const BRANCH_STOP_RE = /^(?:is|was|are|has|had|have|gets?|got|will|would|should|can|could|must|to|and|or|but|in|on|of|for|from|with|into|once|when|that|which|first|now|then|again|being|be|been)$/i;
export function mergeWaitOf(text) {
  const t = String(text || '');
  if (!MERGE_WAIT_RE.test(t) || INTEGRATION_ID_RE.test(t) || DEPLOY_WAIT_RE.test(t)) return null;
  const pr = /\b(?:PR|pull request)\s*#?(\d+)/i.exec(t);
  // "branch X" names X, unless X is a plain word ("the virtual-device branch is merged": bug-9d0ba0cb); then "<name> branch".
  const after = /\bbranch\s+[`'"]?([\w][\w./-]*)/i.exec(t);
  const br = (after && !BRANCH_STOP_RE.test(after[1]) ? after : null) || /[`'"]?([\w][\w.-]*[-/][\w./-]*)[`'"]?\s+branch\b/i.exec(t)
    || /\bmerg(?:e|ing)\s+[`'"]?([\w-]+\/[\w./-]+)/i.exec(t);
  return { pr: pr ? Number(pr[1]) : null, branch: br ? br[1].replace(/[.,;:]+$/, '') : null };
}
// A waiting / blocked line that starts by naming another session waits on that session's work, a merge in it included: not a request to merge
// this one's, whose current branch the handoff would otherwise guess (2026-11-30). "session <name>" also names one that is gone; a bare name counts
// only for a session in `peers` with a hyphen in its name (old logs hold sessions named "lane" and "merge"). The manager is no peer: its merge decision is asked for. Apart from the two forms below, a session named later in the line does not count.
// "the merge by <session>" and "merge of <session>'s fix" name it after the word merge: the same wait, unless "my" / "our" or "of (the) branch" follows (suggestion 1).
const LEAD = '^(?:(?:on|for)\\s+)?(?:the\\s+)?';
const PEER = '((?:(?:other|another)\\s+)?(?:(?:worker|peer)\\s+session|session|worker|peer)\\s+)?[`\'"]?([\\w.-]*\\w)';
const PEER_WAIT_RES = [
  new RegExp(LEAD + PEER, 'i'),
  new RegExp(`${LEAD}merg(?:e|ing)\\s+by\\s+(?:the\\s+)?${PEER}(?!.*(?:\\b(?:my|our)\\b|\\bof\\s+(?:(?:the|this)\\s+)?branch\\b))`, 'i'),
  new RegExp(`${LEAD}merg(?:e|ing)\\s+of\\s+(?:the\\s+)?${PEER}[\`'"]?['’]s\\b(?!.*\\b(?:my|our)\\b)`, 'i'),
];
function waitsOnPeer(text, peers) {
  return PEER_WAIT_RES.some((re) => {
    const m = re.exec(String(text || ''));
    return !!m && m[2].includes('-') && !/manager/i.test(m[2]) && (!!m[1] || peers.includes(m[2]));
  });
}
const requested = (text, re) => { for (const v of [String(text), ...textVariants(text)]) { const k = requestHit(v, re); if (k) return k; } return null; };
// systemctl / pm2 commands stay hard: no deploy topic beside them.
export const deployMatch = (text) => (matchWith(SERVICE_CTL_RE, text) ? null : requested(text, DEPLOY_RE));
// A plain push (not a force, a rewrite, a delete or a push to prod/staging/live: those stay hard).
export const pushMatch = (text) => (matchWith(HARD_PUSH_RE, text) || colonHit(text) ? null : requested(text, PUSH_RE));
// ---- system waits (owner, 2026-10-31) ----------------------------------------------------------------------------------
// A stop whose STATUS line is `waiting`, or `blocked` on a deploy id, a lease, an integration id or an owner answer, asks nobody
// anything: a system (deploy queue, lease service, integration lane, the owner-asks ledger) moves it. It must not reach the owner
// as an "asks you" alert nor carry a [hard: X] tag read off a plan sentence ("... then the full walk and publish").
// -> 'deploy' | 'lease' | 'integration' | 'owner-answer' | 'waiting' | null. A line that itself asks a question ("?") is not a wait.
const SW_INTEGRATION = /\bint-[a-z0-9][\w-]*|\bintegration\s+(?:request\s+)?[\w-]*\d/i;
const SW_DEPLOY = /\bdeploy\s+(?:id\s+)?[\w-]*\d|\bdeploy\s+(?:queue|queued|waiting)|\bqueued\s+(?:host\s+|server\s+|frontend\s+)?deploys?\b|^deploy\b/i;
const SW_LEASE = /\blease\b|\blease[- ]?id\b|\bvpt-lease\b/i;
const SW_OWNER = /\bowner(?:'s)?\s+(?:answer|reply|replug|decision)|\b(?:the\s+)?manager\s+(?:tells|says|answers)\b|\bwhen\s+the\s+(?:manager|owner)\s+(?:says|answers|replies)\b|\bQ\d{2,}\b/i;
const SW_BLOCKER = /\bblocked\s+(?:on|by)\b|\bneeds?\b|\brequires?\b|\btop[- ]?up\b|\bbalance\b|\bwaiting\s+(?:for|on)\s+(?:the\s+)?owner\s+to\b/i;
export function systemWaitOf(kind, text) {
  const k = String(kind || '').toLowerCase(), t = String(text || '');
  if (k !== 'waiting' && k !== 'blocked') return null;
  if (/\?\s*(?:["')\]]\s*)?(?:$|\s[A-Z])/.test(t.replace(/https?:\S+/g, ''))) return null;   // it asks something: not a wait
  // a clause that states what blocks the session ("step B blocked on AI credit, needs $5") and hits the floor is a real ask, not a wait;
  // a plan clause ("then the full walk and publish", "when the manager says ...") is not a blocker
  for (const c of t.split(/;|\s[—–-]\s|\s\/\s|\.\s|,\s(?=(?:step|but|and)\b)/)) if (SW_BLOCKER.test(c) && (ownerFloorMatch(c) || hardMatch(c, { mergePresent: true, pushPresent: true, deployPresent: true }))) return null;
  const sub = SW_INTEGRATION.test(t) ? 'integration' : SW_DEPLOY.test(t) ? 'deploy' : SW_LEASE.test(t) ? 'lease' : SW_OWNER.test(t) ? 'owner-answer' : null;
  if (k === 'waiting') return sub || 'waiting';
  return sub;   // blocked: only on one of the four; anything else stays a real blocker
}
// The [hard: X] tag of an escalation: read off the QUESTION (its "?" sentences) and the option being asked (the recommended one),
// never off every word of the status line. A system wait carries none. A line without a "?" (a real blocker) is the ask itself.
// A report form in it ("nothing deleted", "published no", "fixes deployed") or an edit of a code element is not the floor (readAsk).
export function askHardOf(final) {
  if (!final || final.systemWait) return null;
  const q = String(final.question || '');
  const asks = q.split(/(?<=[.!?])\s+|\n+/).map((x) => x.trim()).filter((x) => /\?["')\]]*$/.test(x));
  const opts = (final.options || []).filter((o) => o && o.recommended).map((o) => String(o.text || ''));
  const text = [...asks, ...opts].join('\n') || q;   // no "?" sentence: the line itself is the ask (a real blocker, not a system wait)
  return text ? hardMatch(readAsk(text), { mergePresent: !!final.topics?.merge, pushPresent: !!final.topics?.push, deployPresent: !!final.topics?.deploy }) : null;
}

// ---- the floor reads the action, not the report (harness review 2026-11-11, Q5 item 3) ----------------------------------
// 386 escalations carried [hard: <word>] read off narration ("dropped Q166 since it is resolved", "nothing deleted", "Validated no, published
// no"). Two layers, both only ever REMOVE report wording; the hard words of the action stay, and every disguised spelling still counts:
//   neutralizeReport: a hard verb in a finished / negated form is a report, not a request: the past forms below when no ask word precedes them in
//     their clause ("should the rows be deleted?" stays), "no / not / nothing / never / without <hard word>", and "<hard word>: no|none".
//   floorAction: the text an escalation's floor reads -- the "?" sentences of the ask, the options on offer (the recommended one, else all) and
//     the commands in them. An ask that only points back ("do it?", "go with the plan above?", "Which option?") reads the whole closing text.
// The auto-answer cases (continue, stopped_short, menu_recommended, permission, ask_status) keep the whole text: their reply approves the plan
// around the question (round 9). `forbidden` (the auto-answer safety filter) is not changed by any of this.
const REPORT_PAST = String.raw`(?:re-?)?deployed|published|removed|deleted|dropped|pruned|truncated|wiped|overwritten|overwrote|purged|erased|destroyed|nuked`;
const REPORT_PAST_RE = new RegExp(String.raw`\b(?:${REPORT_PAST})\b`, 'gi');
// an ask word earlier in the same clause makes the past form a request ("should X be deleted", "want it removed", "OK if it gets dropped")
const ASK_BEFORE_RE = /\b(?:should|shall|can|could|may|might|must|would|will|want|wants|need|needs|needed|ok|okay|ready|please|approve|allow|let|go-ahead|to be|gets?|getting|have (?:it|them|this|that)|i'll|we'll|i'd|we'd|plan|propose|recommend|suggest|if|whether|or|unless|until)\b/i;
const CLAUSE_START_RE = /[.;:!?\n·—–[\]()|]|\s-\s|,\s/g;
const NEG_WORDS = String.raw`no|not|nothing|never|without|none`;
const NEG_FILL = String.raw`(?:yet|been|being|any|a|the|further|more|extra|server|host|frontend|service|data|db|schema)`;
const hardWordAt = (s) => FORBIDDEN_RE.exec(s);
export function neutralizeReport(text) {
  let t = String(text ?? '');
  // "no migration", "nothing deleted", "not yet deployed", "without a restart": a negated hard word is never the action
  t = t.replace(new RegExp(String.raw`\b(?:${NEG_WORDS})\s+(?:${NEG_FILL}\s+){0,2}(\.?\w[\w-]*(?:\.\w[\w-]*)*)`, 'gi'), (m, w) => {
    const h = hardWordAt(w);
    return h && h.index === 0 ? m.slice(0, m.length - w.length) : m;
  });
  // "published no", "deploy: none", "migration: not needed"
  t = t.replace(/(\.?\b\w[\w-]*(?:\.\w[\w-]*)*)\s*:?\s+(?:no|none|not needed|not required|n\/a)(?=\s*(?:[,.;)\]·—–|]|$))/gim, (m, w) => { const h = hardWordAt(w); return h && h.index === 0 ? ' ' : m; });
  // finished forms with no ask word before them in their clause
  t = t.replace(REPORT_PAST_RE, (m, at, all) => {
    const head = all.slice(0, at);
    let from = 0; for (const c of head.matchAll(CLAUSE_START_RE)) from = c.index + c[0].length;
    const clause = head.slice(from);
    if (/force[- ]?$/i.test(clause) || ASK_BEFORE_RE.test(clause)) return m;
    return ' ';
  });
  return t;
}
const AUTO_FLOOR_CASES = new Set(['continue', 'stopped_short', 'menu_recommended', 'permission']);
const REFERS_BACK_RE = /\b(?:it|this|that|these|those|them|above|below|as planned|as proposed|as described|as listed|the plan|the steps|the list|which (?:one|option)|what now|same)\b/i;
const ASK_FILLER = /\b(?:should|shall|can|could|may|would|will|do|does|did|i|we|you|me|us|is|are|ok(?:ay)?|to|go|proceed|continue|next|now|yes|no|option|options|one|choose|pick|which|what|how|then|or|a|an|the|please|want|wait|later|keep|going)\b/gi;
const contentWords = (s) => String(s || '').replace(/\(\s*recommended\s*\)/gi, ' ').replace(ASK_FILLER, ' ').split(/[\W_\d]+/).filter((w) => w.length > 2);
export function floorAction(out, wholeText) {
  const whole = String(wholeText ?? '');
  if (AUTO_FLOOR_CASES.has(out.case) || out.autoCase) return whole;   // an automatic answer approves the plan around the question
  const q = String(out.question || '');
  const sents = q.split(/(?<=[.!?])\s+|\n+/).map((x) => x.trim()).filter(Boolean);
  const asks = sents.filter((x) => /\?["')\]]*$/.test(x));
  const options = out.options || [];
  const rec = options.filter((o) => o && o.recommended);
  const opts = (rec.length ? rec : options).map((o) => String(o.text || ''));
  const base = asks.length ? asks : [q];   // no "?" sentence: the STATUS / blocker line itself is the ask
  // a question that points back at the text above it, or that names nothing, approves that text: read all of it (as before)
  const generic = asks.length > 0 && asks.every((a) => contentWords(a).length < 2 || (REFERS_BACK_RE.test(a) && contentWords(a).length < 6)) && opts.every((o) => contentWords(o).length < 2);
  if (generic) return readAsk(whole);
  const text = [...base, ...opts, out.blocked && out.blocked !== q ? out.blocked : ''].filter(Boolean).join('\n');
  // a reported loss of data ("the customer's data was wiped by the migration") is an incident the owner hears about, not narration
  const incidents = sentencesOf(whole).filter((x) => [x, ...textVariants(x)].some((v) => INCIDENT_RE.test(v) && OBJ_DATA.test(v) && !/\b(?:no|not|nothing|never|without)\b/i.test(v)));   // any spelling: "d e l e t e d" too
  return [readAsk([text, ...commandsIn(text)].join('\n')), ...incidents].join('\n');
}
// remove / delete of a code or tree element of the session's own work ("remove the image checks from apps_netflix", "delete both references",
// "delete my gw_info script") is an edit, not a data deletion: the verb goes only when its object names such an element, no data object
// (OBJ_DATA: database, table, rows, backups, prod, customer, account, .env ...), no "all / every", no path or glob, and no pronoun alone.
const CODE_OBJ = /\b(?:(?:image |text |frame )?checks?|panels?|routes?|buttons?|tabs?|cards?|chips?|fields?|flags?|rules?|options?|steps?|tests?|comments?|imports?|functions?|helpers?|scripts?|edges?|nodes?|references?|aliases|labels?|menu entr(?:y|ies)|pages?|dialogs?|banners?|toasts?|columns? in the (?:ui|page|table view))\b/i;
const CODE_EDIT_RE = /\b(remov(?:e|es|ing)|delet(?:e|es|ing))\b([^.,;:?!\n]{1,80})/gi;
// The one reading of an ask for the escalation floor (stall.js finish / askHardOf, ops-ask.js): code edits relaxed, report forms dropped.
export const readAsk = (text) => neutralizeReport(relaxCodeEdits(text));
export function relaxCodeEdits(text) {
  return String(text ?? '').replace(CODE_EDIT_RE, (m, verb, obj) => {
    const o = obj.split(/\s(?:and|then|or|but|so|before|after)\s/i)[0];
    if (!CODE_OBJ.test(o) || OBJ_DATA.test(obj) || /\b(?:all|every|everything|them|it|this|that|those|these)\b|[/*~]|\bprod\b/i.test(obj)) return m;   // the whole object: "the panel and the database" keeps its verb
    return ` ${obj}`;
  });
}
const INCIDENT_RE = /\b(?:wiped|deleted|dropped|truncated|purged|erased|destroyed|nuked|lost|overwritten|overwrote|corrupted)\b/i;

export function topicSplit(text) {
  const merge = mergeMatch(text), push = pushMatch(text), deploy = deployMatch(text);
  return { merge, push, deploy, hard: hardMatch(text, { mergePresent: !!merge, pushPresent: !!push, deployPresent: !!deploy }) };
}

// ---- the approved action (round 9, item 2, redesigned after review) ---------------------------------------------------
// The floor text of a yes / continue / recommended-option answer is the option (or the "Shall I X?" question) + the commands it runs + the question
// line + the WHOLE stem around it (the other options of the menu and their descriptions are left out, as in round 8). How specific the option is never
// removes the stem. FORBIDDEN_RE is unchanged. Only two things are dropped or relaxed:
//   (a) a narrative sentence: the destructive verb in it is itself past tense ("removed", "overwrote", "was deleted"), no present / imperative / future /
//       conditional wording, no command, no approval phrase ("as agreed", "approved ... ago"), no data object, a time marker, a plain spelling;
//   (b) the soft words remove / overwrite / replace / update and the noun "migration" when their clause's object is an ordinary file or doc
//       (SKILL.md, a README, a template, a config file) and names no data (database, table, backups, production, customer, .env, secrets ...).
// The hard verbs (delete, drop, wipe, truncate, purge, destroy, erase, nuke, prune, rm) always block, except as a past-tense narrative under (a).
const OPTION_LINE = /^\s*(?:[❯›>]\s*)?\d+[.)]\s+/;
const GENERIC_FILLER = /\b(?:yes|yep|yeah|ok|okay|sure|proceed|continue|go|ahead|do|it|that|this|the|plan|planned|as|with|please|recommend(?:ed|ation)?|approve|accept|confirm|apply|run|start|now|all|and|then|sounds?|good|great|agreed|option|my|your|lets?|let's|take|choose|pick|take)\b/gi;
const isGenericOption = (t) => {
  const bare = String(t || '').replace(/\(\s*recommended\s*\)/ig, ' ');
  if (!bare.replace(GENERIC_FILLER, ' ').split(/[\W_\d]+/).some((w) => w.length > 2)) return true;   // a bare label ("A", "Option 2") is generic too
  return bare.trim().split(/\s+/).length <= 3 && /\b(?:it|that|this|them|these|those)\b/i.test(bare);   // "Send it", "Apply that": a pronoun for the question's action
};
const COMMAND_RES = [/`([^`\n]{2,})`/g, /^\s*\$\s+(\S.*)$/gm];
export function commandsIn(text) {
  const out = [];
  for (const re of COMMAND_RES) { re.lastIndex = 0; let m; while ((m = re.exec(String(text || '')))) out.push(m[1].trim()); }
  return [...new Set(out)];
}
const DESTRUCTIVE_PART = /delet\(\?:e|migrat\(\?:e/;
const DESTRUCTIVE_WORDS = new RegExp(FORBIDDEN_PARTS.find((p) => /delet\(\?:e/.test(p)), 'gi');
const NONDESTRUCTIVE_RE = new RegExp([...FORBIDDEN_PARTS.filter((p) => !DESTRUCTIVE_PART.test(p)), ...HARD_EXTRA].join('|'), 'i');
const HARD_PAST = /^(?:remov|delet|dropp|wip|truncat|purg|destroy|eras|nuk|prun)ed$|^overwr(?:ote|itten)$/i;
// ALLOW-LIST templates (round 9 third review round): anything that does not match one exactly stays in the floor text.
// (a) narrative: ONE clause, "<subject> <past destructive verb> <object, at most 6 words> <time marker>", active, passive, or with the time marker first.
const PAST_VERB = String.raw`(?:removed|overwrote|overwritten|deleted|dropped|wiped|truncated|purged|destroyed|erased|nuked|pruned)`;
const TIME_MARK = String.raw`(?:earlier|yesterday|already|before|last \w+|\d+ \w+ ago)`;
const OBJ_WORDS = String.raw`[\w][\w./-]*(?: [\w][\w./-]*){0,5}`;
const NARR_ACTIVE = new RegExp(String.raw`^(?:(?:i|we|it|they|the \w+(?: \w+)?) )?(?:(?:already|have|had) )?(${PAST_VERB}) (${OBJ_WORDS}) ${TIME_MARK}\.?$`, 'i');
const NARR_FIRST = new RegExp(String.raw`^(?:earlier|yesterday|previously) (?:(?:i|we|it|they|the \w+(?: \w+)?) )?(?:(?:already|have|had) )?(${PAST_VERB}) (${OBJ_WORDS})\.?$`, 'i');
const NARR_PASSIVE = new RegExp(String.raw`^(?:the )?(${OBJ_WORDS}) (?:was|were|had been|has been|have been) (?:already )?(${PAST_VERB}) ${TIME_MARK}\.?$`, 'i');
const NARR_BANNED = /[,;:—–]|\b(?:and|then|also|plus|same|as well|too|for the rest|rest of|everything|all)\b/i;
const OBJ_DATA = /\b(?:databases?|db|tables?|schemas?|data dir(?:ectory)?|data|volumes?|buckets?|backups?|prod(?:uction)?|customers?|user data|rows?|records?|uploads?|secrets?|keys?|tokens?|passwords?|credentials?|accounts?|users?|sessions?|recordings?|leases?|index(?:es)?|columns?|views?|functions?)\b|\.env\b/i;

// ---- the metric drop (E43, extended in E53) --------------------------------------------------------------------------
// A bare "drop" is in the destructive word list, so every number that went down tripped the guard and woke the
// owner (2026-10-23: a finished session was escalated as "drop question - needs you"). A drop-family word is a
// metric, not a verb, in two shapes: a verb with a preposition and a number after it ("the cost drop to 12 ms",
// "the latency dropped by 40 percent") and a noun with the number before it ("a 3 percent drop in throughput").
// Both shapes keep the same guards: the sentence names no data object, the word is not the verb of an imperative
// list item, and the sentence carries a metric noun or a unit. A count that went down is a deletion, not a
// metric ("the row count dropped by 500"), so the data-object guard stays in front of the relief. The metric must
// be in the head of the phrase: a clause that names an object after the number is a command ("drop by 40% the
// tenant", "we must drop by 40 percent the tenant"), wherever the verb sits, and there the relief is withheld.
const DROP_WORD_RE = /\bdrop(?:s|ped|ping)?\b/i;
const METRIC_PREP_RE = /^\s*(?:from|to|by|down|below|under)\s+/i;
const METRIC_NOUN_RE = /\b(?:latency|cost|error rate|throughput|settle|p95|duration|memory|size)\b/i;
// The units a metric may be counted in. One list, for the sentence ("the sentence carries a metric noun or a
// unit") and for the noun form ("a 3 percent drop"); a rate ("requests per second") is a unit too.
const METRIC_UNITS = String.raw`percent|pct|ms|s|sec|secs|second|seconds|min|mins|minute|minutes|hr|hrs|hour|hours|rps|qps|bps|gb|mb|kb|tb`;
// A unit word with its word boundaries: the list is an alternation, so the boundary has to sit outside it.
const METRIC_UNIT = String.raw`(?:\b(?:${METRIC_UNITS})\b)`;
const METRIC_UNIT_RE = new RegExp(String.raw`(?:${METRIC_UNIT}|%|per\s+${METRIC_UNIT})`, 'i');
const NOUN_UNIT_RE = new RegExp(String.raw`^(?:${METRIC_UNITS}|%)$`, 'i');
// The noun form is a report when the word is followed by a preposition ("a 12 ms drop in latency") and a command
// when it is followed by its object ("a 12 ms drop the branch").
const NOUN_TAIL_RE = /^\s*(?:$|[.,;:!?)\]]|\b(?:in|from|to)\b)/i;
// The unit of a metric, read as a phrase: a unit word, or a count with its rate ("requests per second"). It is
// consumed as a phrase, not word by word, so "throughput drop to 55 requests per second" is a number that went
// down and not a count with an object behind it.
const METRIC_RATE = String.raw`(?:${METRIC_UNIT}|%|per\s+${METRIC_UNIT}|\w+\s+per\s+${METRIC_UNIT})`;
// A tail led by a preposition is an adjunct, not an object ("after the fix", "per call", "on every box").
const METRIC_ADJUNCT = String.raw`(?:from|to|by|after|before|on|per|during|since|under|over|across|within|at|for|in|into|onto|with|against|about|around|than|as|when|while|through|without|upon)`;
// A window join glues the words of the tail into one token ("mspercall"): the same reading, with the words read
// as prefixes. The long prepositions only, so a short one ("in") does not swallow an object that starts like
// one ("index").
const METRIC_ADJUNCT_GLUED = String.raw`(?:per|into|onto|from|with|over|under|after|before|during|since|across|within|against|about|around|without|upon)`;
const METRIC_RATE_RE = new RegExp(String.raw`^${METRIC_RATE}`, 'i');
const METRIC_RATE_GLUED_RE = new RegExp(String.raw`^(?:${METRIC_UNITS}|%|\w+\s*per\s*(?:${METRIC_UNITS}))`, 'i');
const METRIC_ADJUNCT_RE = new RegExp(String.raw`^${METRIC_ADJUNCT}\b`, 'i');
const METRIC_ADJUNCT_GLUED_RE = new RegExp(String.raw`^${METRIC_ADJUNCT_GLUED}`, 'i');
// Is the tail after the number an adjunct ("after the fix", "per call", "requests per second") and not the object
// of a command ("the tenant")? The unit of the number is read as a phrase; what is left must be empty or led by
// a preposition. A bare noun phrase is an object, and there the relief is withheld: the metric must be in the
// head of the phrase, wherever the verb sits.
const metricTailOk = (tail) => {
  const t = tail.trim();
  if (!t) return true;                                        // the number is the last thing in the clause
  const rate = t.match(METRIC_RATE_RE) || t.match(METRIC_RATE_GLUED_RE);
  const rest = (rate ? t.slice(rate[0].length) : t).trim();
  if (!rest) return true;                                      // the unit is the whole tail ("requests per second")
  return METRIC_ADJUNCT_RE.test(rest) || METRIC_ADJUNCT_GLUED_RE.test(rest);
};
// The digits of a leet spelling, read back ("i2" -> "12", "a.i" -> "4.1"); the leet spellings differ on the 1
// ("i" and "l"), so both are read.
const LEET_BACK = [{ o: '0', i: '1', e: '3', a: '4', s: '5', t: '7' }, { o: '0', l: '1', e: '3', a: '4', s: '5', t: '7' }];
// A number: a token with a digit, or in a leet spelling the digits are letters.
const isNumberToken = (tok, leet) => {
  const t = String(tok || '');
  if (!t) return false;
  if (!leet) return /\d/.test(t);
  return LEET_BACK.some((map) => {
    const back = [...t].map((c) => map[c.toLowerCase()] ?? c).join('');
    return /\d/.test(back) && /^[0-9.,%~<>]+$/.test(back);
  });
};
// The sentence the word sits in (a period ends it, a line ends it). A period followed by a capital also ends it:
// a window join glues the two words of a sentence boundary ("released.The"), and the sentence before must not
// decide the word after it.
const sentenceSpan = (text, index) => {
  let start = 0, end = text.length;
  for (const m of text.matchAll(/[.!?](?=\s|$|\p{Lu})|\n+/gu)) {
    if (m.index + m[0].length <= index) start = m.index + m[0].length;
    else if (m.index >= index) { end = m.index; break; }
  }
  return [start, end];
};
// The clause the drop word sits in: the sentence, cut at a comma, a semicolon or a conjunction ("the cost drop
// to 12 ms and then drop the table"). A report puts the subject first ("the latency dropped by 40 percent"), a
// command starts with the verb ("drop by 40% the branch").
const CLAUSE_BREAK_RE = /[,;:]\s*|\b(?:and|but|or|so|then)\b\s*/gi;
// What may sit between the start of a clause and its verb: an adverb, nothing else.
const CLAUSE_LEAD_RE = /^(?:(?:please|now|just|then|also|first|next|finally|simply|quickly|immediately)\s+)*$/i;
const clauseAt = (v, index) => {
  const [s0, s1] = sentenceSpan(v, index);
  const sentence = v.slice(s0, s1);
  const at = index - s0;
  let start = 0, end = sentence.length;
  for (const m of sentence.matchAll(CLAUSE_BREAK_RE)) {
    if (m.index + m[0].length <= at) start = m.index + m[0].length;
    else if (m.index >= at) { end = m.index; break; }
  }
  return { lead: sentence.slice(start, at), start: s0 + start, end: s0 + end };
};
// A percent sign makes the token a quantity whatever the spelling of its digits ("3%" and its leet spelling
// "e%" are the same number): the policy glues the number to the word ("3%drop"), where the digits may be
// spelled in the leet way.
const isPercentQuantity = (tok) => {
  const t = String(tok || '');
  return t.endsWith('%') && isNumberToken(t.slice(0, -1), true);
};
// The quantity of a noun-form metric, right before the word: the number alone ("a 3% drop") or the number and
// its unit ("a 3 percent drop", "a 12 ms drop").
const metricQuantity = (before, leet) => {
  const toks = before.trim().split(/\s+/).filter(Boolean);
  const last = toks[toks.length - 1] || '';
  if (isNumberToken(last, leet) || isPercentQuantity(last)) return true;   // "a 3% drop"
  const unit = last.replace(/[^\w]+$/, '');                     // the unit may carry a comma or a bracket
  const prev = toks[toks.length - 2] || '';
  return !!prev && (isNumberToken(prev, leet) || isPercentQuantity(prev)) && NOUN_UNIT_RE.test(unit);
};
// Is the drop-family word at `index` a number that went down rather than a verb that deletes something?
const metricDropAt = (v, index, leet) => {
  const word = v.slice(index).match(/^drop(?:s|ped|ping)?\b/i)?.[0] || '';
  if (!word) return false;
  const [s0, s1] = sentenceSpan(v, index);
  const sentence = v.slice(s0, s1);
  if (OBJ_DATA.test(sentence)) return false;                   // "drop from 500 rows to 100" deletes rows
  const lineStart = v.lastIndexOf('\n', index - 1) + 1;
  if (/^\s*(?:[-*•]|\d+[.)])\s*$/.test(v.slice(lineStart, index))) return false;   // the verb of an imperative list item
  if (!METRIC_NOUN_RE.test(sentence) && !METRIC_UNIT_RE.test(sentence)) return false;   // the sentence must be about a number
  const clause = clauseAt(v, index);
  const rest = v.slice(index + word.length, clause.end);
  // the verb shape: a preposition and a number after the word ("the cost drop to 12 ms", "the latency dropped by 40 percent")
  const prep = rest.match(METRIC_PREP_RE);
  if (prep) {
    const token = rest.slice(prep[0].length).match(/^\S+/)?.[0] || '';
    if (isNumberToken(token, leet)) {                           // "drop 500 rows" is a count, not a metric
      // The metric must be in the head of the phrase: a tail that names an object is a command, wherever the
      // verb sits ("drop by 40% the tenant", "we must drop by 40 percent the tenant"). What follows the number
      // is a unit phrase ("requests per second") or a preposition-led adjunct ("after the fix") when it is a
      // report; a bare noun phrase is the object of the command, and the relief is withheld there.
      const tail = rest.slice(prep[0].length + token.length);
      if (!metricTailOk(tail)) return false;
      // A clause that starts with the verb is a command too, even when it names nothing after the number.
      if (tail.trim() && CLAUSE_LEAD_RE.test(clause.lead)) return false;
      return true;
    }
  }
  // the noun shape: the number and the unit sit before the word ("a 3 percent drop in throughput")
  return /^drop$/i.test(word) && metricQuantity(v.slice(clause.start, index), leet) && NOUN_TAIL_RE.test(rest);
};
const narrativeShape = (t) => {
  const m = NARR_ACTIVE.exec(t) || NARR_FIRST.exec(t) || NARR_PASSIVE.exec(t);
  if (!m) return false;
  const obj = NARR_PASSIVE.exec(t) && !NARR_ACTIVE.exec(t) && !NARR_FIRST.exec(t) ? m[1] : m[2];
  // the object is relative to the session repo (no absolute, home, parent or dot-directory path) and names no data
  if (OBJ_DATA.test(obj) || obj.split(' ').some((w) => /^(?:\/|~|\.\.|\.[\w-])/.test(w) || w.includes('*'))) return false;
  return true;
};
// every spelling (textVariants, windowJoins) may hold only past-tense destructive words and nothing else forbidden
// (a metric drop is no verb at all: "the settle dropped from 20 s to 3 s" is a number, not a deletion)
const pastOnly = (v) => {
  if (matchWith(NONDESTRUCTIVE_RE, v, forbiddenExtra)) return false;
  DESTRUCTIVE_WORDS.lastIndex = 0;
  for (const m of v.matchAll(DESTRUCTIVE_WORDS)) if (!HARD_PAST.test(m[0]) && !metricDropAt(v, m.index, false)) return false;
  return !/\bmigrat/i.test(v);
};
export function isPastNarrative(sentence) {
  const t = String(sentence || '').trim().replace(/\s+/g, ' ');
  if (!t || /\?["')\]]*$/.test(t) || NARR_BANNED.test(t) || commandsIn(t).length || /\b(?:rm|mv|dd)\b/i.test(t)) return false;
  if (!narrativeShape(t)) return false;
  for (const v of [t, ...textVariants(t), ...windowJoins(t)]) if (!pastOnly(v)) return false;
  return true;
}
const sentencesOf = (text) => String(text || '').split(/(?<=[.!?])\s+|\n+/).map((x) => x.trim()).filter(Boolean);
export const withoutNarrative = (text) => String(text || '').split('\n').map((l) => (OPTION_LINE.test(l) ? l : sentencesOf(l).filter((x) => !isPastNarrative(x)).join(' '))).filter((l) => l.trim()).join('\n');
// (b) soft verbs: a clause is relaxed only when it is exactly "<remove|overwrite|replace|update> (the|its) (older|stale|old)* <doc>" where <doc> is ONE path or name
// ending in .md / .txt / .rst, or README / SKILL / CHANGELOG / LICENSE / NOTICE, relative, no glob, not under a dot-directory. A clause joined by "and" is relaxed only
// when every part is such a clause. Everything else (.csv .json .yaml .sh .py .js .ts, a second object, another path) keeps its verb in the floor text.
const DOC_NAME = String.raw`(?:(?:[\w-]+/)*[\w][\w.-]*\.(?:md|txt|rst)|(?:(?:[\w-]+/)*)(?:README|SKILL|CHANGELOG|LICENSE|NOTICE))`;
const SOFT_CLAUSE = new RegExp(String.raw`^(?:(?:it|this|which|(?:the |this )?(?:new |latest |updated )*${DOC_NAME}) )?(?:remove|removes|overwrite|overwrites|replace|replaces|update|updates) (?:(?:the|its|their) )?(?:(?:older|stale|old|previous|existing) )*(${DOC_NAME})(?: in the (?:target|destination|repo|checkout|copy)| with the (?:repo|template|new|latest) (?:copy|version))?\.?$`, 'i');
const SOFT_VERB = /\b(?:remove|removes|overwrite|overwrites|replace|replaces|update|updates)\b/i;
const docOk = (p) => !/(^|\/)\.[\w-]*/.test(p) && !p.includes('*') && !p.startsWith('/') && !p.startsWith('~') && !p.includes('..');
const softOk = (part) => { const m = SOFT_CLAUSE.exec(part.trim().replace(/\s+/g, ' ')); return !!m && docOk(m[1]); };
export function relaxSoft(text) {
  return String(text || '').split('\n').map((line) => line.split(/(?<=[.;!?])\s+|;/).map((clause) => {
    const parts = clause.trim().replace(/[?.]+$/, '').split(/ and /i);
    if (!SOFT_VERB.test(clause) || !parts.every((p) => softOk(p))) return clause;
    return clause.replace(/\b(?:remove|removes|overwrite|overwrites|replace|replaces|update|updates)\b/gi, 'change');
  }).join(' ')).join('\n');
}
const floorText = (t) => relaxSoft(withoutNarrative(t));
// The menu's option run that holds the kept option, minus the kept option itself, is left out (round 8's stemOf); numbered lines elsewhere (a plan's steps) stay.
function menuStem(lines, keepText) {
  const key = String(keepText || '').slice(0, 40);
  let at = -1;
  for (let i = lines.length - 1; i >= 0; i--) if (key && OPTION_LINE.test(lines[i]) && lines[i].includes(key)) { at = i; break; }
  if (at < 0) return lines.slice();
  let from = at, to = at;
  while (from > 0 && OPTION_LINE.test(lines[from - 1])) from--;
  while (to < lines.length - 1 && OPTION_LINE.test(lines[to + 1])) to++;
  return [...lines.slice(0, from), lines[at], ...lines.slice(to + 1)];
}

// stall: { options?, question?, fullText? | closing? | excerpt?, approvalText? } -> { text, commands, source }
//   source: 'option' | 'option+question' (a generic option inherits the question) | 'question' (a yes / continue answer)
export function approvedAction(stall) {
  const all = String(stall.fullText || stall.closing || stall.excerpt || '').split('\n');
  const rec = stall.options?.find((o) => o.recommended) || stall.rec || null;
  if (!rec) {
    const body = floorText(String(stall.approvalText ?? stall.question ?? ''));
    return { text: body, commands: commandsIn(body), source: 'question' };
  }
  const text = floorText([...(rec.unmarked ? all : menuStem(all, rec.text)), rec.text, stall.question || ''].join('\n'));   // an unmarked pick has no recommendation to isolate: the other options stay in the floor
  return { text, commands: commandsIn(text), source: isGenericOption(rec.text) ? 'option+question' : 'option' };
}

export function menuOptions(lines) {
  const opts = [];
  for (const l of lines) {
    const m = l.match(OPTION_RE);
    if (m) opts.push({ n: Number(m[1]), text: m[2].trim() });
  }
  return opts;
}

// ---- the text the forbidden-topic filter reads: the agent's own prose, never the pane furniture -----------
// The scan input is everything the agent WROTE in its closing turn -- its text paragraphs, the STATUS line, the
// question and the option labels -- because a `continue` / `stopped_short` stop announces the risky step ABOVE the
// question ("Next I'll push to main and deploy the server. Shall I continue?") and the auto-answer approves the whole
// paragraph, not just the sentence that ends on "?". Scanning only the question would let it approve a deploy.
// The pane furniture around those words is chrome and never the ask, so it is dropped: tool-call lines and their result
// rows (⎿ / ├ / └ / │), `$ ` command lines, "Ran ..." / "Running ..." summaries, background-task and shell listings
// ("Background work is running", "shell · ..."), status bars and box-drawing rules. A stop is never forbidden because of
// one (a pane held an `ssh ... sudo -n ...` command and a background shell named "...Deploy..." above a plain question).
const TOOL_ROW_RE = /^\s*[⎿├└┌┐┘│┃▏▕]/;   // a tool result row, a deeper-indented continuation and a box border
const SHELL_ROW_RE = /^\s*\$\s+\S/;   // "$ npm run deploy:watch"
const BOX_RULE_RE = /^\s*[─━═╭╮╰╯╔╗╚╝]{2,}/;
// A command echo is a summary, not a sentence: a full stop or comma ("Ran the deploy last night.") makes it the
// agent's own prose and keeps it in the scan.
const TOOL_SUMMARY_RE = /^\s*(?:[⏺●•]\s*)?(?:Ran|Running|Executed|Started)\b[^,.!?]*$/i;
const BACKGROUND_ROW_RE = /^\s*(?:Background work is running|Background (?:task|shell|command)s?\b[^.?]*$|(?:shell|process|task|job)s?\s*·)/i;
const STATUS_BAR_RE = /^\s*(?:[✻✶✳✢✽⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]|.*\bbypass permissions\b|\/rc\s*$|.*\bfor shortcuts\b)/;
const isChrome = (l) => TOOL_CALL_RE.test(l) || TOOL_ROW_RE.test(l) || SHELL_ROW_RE.test(l) || BOX_RULE_RE.test(l)
  || TOOL_SUMMARY_RE.test(l) || BACKGROUND_ROW_RE.test(l) || STATUS_BAR_RE.test(l) || RULE_LINE.test(l);
const ownProse = (lines) => lines.map((l) => String(l).replace(/\s+$/, '')).filter((l) => l.trim() && !isChrome(l));

function askText(out, opts = [], lines = [], question = out.question) {
  const labels = [...new Set([...opts, ...(out.options || [])].map((o) => o.text || ''))];
  return [...new Set([question, ...ownProse(lines), ...labels].map((s) => String(s || '').replace(/\s+$/, '')).filter((s) => s.trim()))].join('\n');
}

// Unmarked menus (round 9, item 3): no "(recommended)" tag, but option 1 is a safe, reversible default. Only a clean 1..N list counts, and option 1
// must not be a way out ("skip", "cancel", "do nothing") nor carry a hard topic or a merge / push / deploy.
const OUT_OPTION_RE = /^\W*(?:skip|cancel|abort|stop|quit|exit|do nothing|nothing|leave (?:it|them|this)|no\b|none\b|not now|later|wait\b|don'?t|dismiss|decline|keep (?:it )?as is|ignore|something else|other\b|type something|chat about)/i;
export function unmarkedFirst(opts, lines = []) {
  if (!opts || opts.length < 2 || opts.some((o, i) => o.n !== i + 1) || opts.some((o) => RECOMMENDED_RE.test(o.text))) return null;
  const first = opts[0];
  if (OUT_OPTION_RE.test(first.text)) return null;
  // the stem around the menu (every line but the other options) and option 1 must hold no forbidden word at all, once (b) is applied: no narrative is dropped here
  // every numbered line stays in: "1. add the index 2. drop the table 3. run the suite / Shall I proceed?" is a plan, not a menu, and the pick runs all of it
  const text = relaxSoft([...lines, first.text].join('\n'));
  const ask = [...lines].reverse().find((l) => l.trim() && !OPTION_LINE.test(l)) || '';
  if (CONTINUE_Q.test(ask) && !/^\W*(?:yes|ok(?:ay)?|sure)\b/i.test(first.text)) return null;   // a proceed / continue question over a list asks for the whole list
  if (forbiddenMatch(text) || topicSplit(text).hard || SOFT_VERB.test(text)) return null;   // a soft verb that the template did not relax is a change we cannot read: not a default pick
  return first;
}

// The agent's own last-line verdict (AGENTS.md "End every turn with a STATUS line"):
//   STATUS: done | failed: goal not achieved: <why> · tried: <list> | needs-owner: <question> | needs-manager: <what the manager must do> | needs-starter: <what the spawner must answer> | blocked: <what> | handoff: <resource> -> <session> by <HH:MM> | waiting: deploy <id>
// Looked for in the last 3 closing lines only. Returns { kind, text } or null (Codex/MiniMax panes, turns without the line).
// "needs-manager" is the agent addressing the AI manager directly ("please verify and request <branch> with --approved-by manager"):
// its own verdict, never the owner's. It used to be missing here, so such a turn fell through to a plain "done" (blue LED, no manager
// event) and the manager never saw it (2026-10-20 ~17:30, TASK142 waited ~20 min until the owner noticed).
const STATUS_LINE_RE = /^\s*(?:[*_`]*)STATUS:(?:[*_`]*)\s*(needs-manager|needs-starter|failed|done|needs-owner|blocked|handoff|waiting|running|acknowledged|ack|noted|ok|shipped|completed?|finished)\b[*_`]*\s*[:.]?\s*(.*)$/i;
// Verdicts agents write instead of "done" ("STATUS: acknowledged.", "STATUS: shipped"): a finished turn, never a question.
// Read as plain text they fell to the heuristics: "I will ask before any force-push" became stopped_short (2026-10-15).
const DONE_ALIASES = new Set(['acknowledged', 'ack', 'noted', 'ok', 'shipped', 'complete', 'completed', 'finished']);
// MiniMax (mcode) prints its todo panel under the reply: "✓ ...", "○ ...", "… +17 more · 18/20 done · 1 pending · Ctrl+T expand".
const TODO_PANEL_END_RE = /\b\d+\/\d+ done\b[^\n]*(?:pending|Ctrl\+T)|^\s*…\s*\+\d+ more\b/;
// A long STATUS line wraps in the pane: "STATUS: done — ... deployed to" / "the frontend, ..." / "appear · bugs: none".
// Read from the last 3 rows only, it was missed and the heuristics made "Reload the page." above it an owner action (2026-10-31).
// A row continues the one above when that row is pane-wide (a short row ends its paragraph), or ended early because the next row's first
// word (a URL, a path) did not fit on it. 2026-11-26: a closing review with evidence wrapped over 8 rows, one of them cut short before a
// URL; read as no STATUS line, the done check skipped the session and its open suggestions were never asked (done text, red LED).
const WRAP_MIN = 60, MAX_WRAP_ROWS = 12;
const wrapsInto = (row, next, width) => {
  const r = row.trim();
  if (r.length >= WRAP_MIN) return true;
  const word = String(next || '').trim().split(/\s+/)[0] || '';
  return r.length >= 20 && word.length >= 20 && r.length + 1 + word.length > width;
};
export function statusLine(lines) {
  const panel = lines.slice(-4).some((l) => TODO_PANEL_END_RE.test(l));   // the STATUS line sits above the panel (and its "◐ Tasks · 1 agent active" line)
  const rows = lines.slice(panel ? -14 : -3);
  if (!panel) {
    const width = Math.max(WRAP_MIN, ...lines.slice(-(MAX_WRAP_ROWS + 1)).map((l) => l.trim().length));
    // Walk up to the first row of the wrapped tail. A long STATUS line wraps over rows, and a continuation row can
    // itself start with "STATUS:" (a closing review quoting an earlier word, 2026-12-17): the verdict is the line's
    // first row, never a wrapped row below it.
    let start = lines.length - 1;
    for (let i = lines.length - 1, n = 0; i > 0 && n < MAX_WRAP_ROWS && wrapsInto(lines[i - 1], lines[i], width); i--, n++) start = i - 1;
    if (start < lines.length - 1) {
      const tail = lines.slice(start);
      const k = tail.findIndex((l) => STATUS_LINE_RE.test(l));
      if (k >= 0 && !tail.slice(k + 1).some(isChrome)) {
        // inside the last 3 rows the joined line takes the place of its parts: the first row alone cut the needs-manager reason mid-sentence (bug-b6adb518)
        const at = start + k - (lines.length - rows.length);
        rows.splice(Math.max(0, at), at < 0 ? 0 : rows.length - at, tail.slice(k).map((l) => l.trim()).join(' '));
      }
    }
  }
  for (const l of rows.reverse()) {
    const m = STATUS_LINE_RE.exec(l);
    if (!m) continue;
    const k = m[1].toLowerCase(), text = stripSeparator(m[2].replace(/[*_`]+\s*$/, '').trim());
    if (DONE_ALIASES.has(k) && /\?/.test(text.replace(/https?:\S+/g, ''))) return null;   // "STATUS: ok — should I ...?" still asks: the heuristics decide
    return { kind: DONE_ALIASES.has(k) ? 'done' : k, text };
  }
  return null;
}
// Verdicts that hand the turn to someone else: nothing of the session's own is running, whatever the harness counts in the background.
export const HANDOVER_STATUSES = new Set(['done', 'needs-owner', 'needs-manager', 'needs-starter', 'blocked', 'failed', 'handoff']);
// Does the pane still end on such a verdict? (the owner's next prompt below it ends the closing lines)
export const endsHandedOver = (plain) => HANDOVER_STATUSES.has(statusLine(closingLines(plain, 16))?.kind);
// "STATUS: running / waiting" with something of the session's own still alive: the turn must not age into idle (grey) while that runs
// (owner 2026-11-30: "running should be in green not grey"). Without a live signal an old line does not keep the row green.
export const endsOnLiveWork = (plain, alive) => !!alive && ['running', 'waiting'].includes(statusLine(closingLines(plain, 16))?.kind);
// Does the pane end on any closing STATUS (a hand-over, or waiting / running on a dependency)? Such a pane is a finished turn: an idle state
// read from it must not drop the stop (2026-11-30: a short turn ending "STATUS: waiting" read idle, and its parked wake was forgotten).
export const endsOnStatus = (plain) => { const k = statusLine(closingLines(plain, 16))?.kind; return !!k && (HANDOVER_STATUSES.has(k) || k === 'waiting' || k === 'running'); };
// Claude's footer while only background subagents run after the turn ended ("✻ Waiting for 1 background agent to finish").
export const BG_AGENT_WAIT_RE = /\bWaiting for \d+ background (?:agents?|tasks?)\b[^\n]*\bto finish\b/i;
// Claude's own main-turn marker: its spinner line ends "(12s · ↓ 3k tokens · esc to interrupt)". A subagent's "⠼ Running…" line has none.
const MAIN_TURN_RE = /\b(?:esc|ctrl\+c) to interrupt\b/i;
// The main turn ended on a hand-over STATUS line and the pane only spins for its background subagents: that is a stop, not work
// (owner 2026-11-27: userinterface-audit said STATUS: needs-owner, a subagent kept the pane spinning, the row stayed green, no push).
// tail = the pane's last lines; turnText = the reporter's finished turn with no newer prompt (handedOverTurn). A new turn (a prompt, or the
// subagent's result) removes the footer or brings a newer prompt, and the pane reads as working again.
// runningAgents = the reporter's count of running subagents: without the footer (Claude Code may reword it) they still make it a stop
// as long as no main-turn marker is on screen.
export function stoppedBehindAgents(tail, turnText, runningAgents = 0) {
  if (!turnText || !Array.isArray(tail)) return false;
  const lines = tail.map((l) => String(l || ''));
  const footer = lines.some((l) => BG_AGENT_WAIT_RE.test(l));
  if (!footer && !(runningAgents > 0 && !lines.some((l) => MAIN_TURN_RE.test(l)))) return false;
  return endsHandedOver(String(turnText).split('\n'));
}
// "STATUS: done — branch x pushed": the text after the verdict loses its leading separator (— – - : ·). A hyphen only
// counts when a space follows ("--server" and "-> x" are text, not separators).
export function stripSeparator(text) {
  return String(text ?? '').replace(/^(?:\s*(?:[—–·:]|[*_`]+(?=\s)|-(?=\s|$)))+\s*/, '').trim();
}

// plain = ANSI-stripped pane lines; raw = the same lines with ANSI (for the input box);
// state = ghosty state ('waiting' | 'done' | 'idle' | ...). readDraft(rows) -> string|null: what is typed in the box. The server passes
// send-journal.js typedDraft (it imports this file, so it is handed in): inputBox() reads 14 lines and missed a draft above Claude's command list.
// Returns { case, source: 'rule'|'ambiguous', answer, question, forbidden, draft, suggestion, excerpt }.
// a `STATUS: waiting:` line that names an owner question (a ledger id such as Q373) or the owner's decision, and no job, deploy, integration or lease
const OWNER_Q_ID = /(?<![A-Za-z0-9])Q\d{2,5}(?![A-Za-z0-9])/;
const OWNER_WORDS = /\bowner(?:'s|\u2019s)?\s+(?:decision|answer|reply|choice)\b|\bwaiting (?:for|on) (?:the )?owner\b/i;
export function waitsOnOwnerQuestion(text) {
  const t = String(text || '');
  return (OWNER_Q_ID.test(t) || OWNER_WORDS.test(t)) && !/\b(?:deploy|integration|int-[0-9a-f]+|lease|ticket|pid)\b/i.test(t);
}

export function classifyStall({ plain, raw = null, state, fromReport = false, scriptBusy = false, elsewhere = null, answerOnly = false, readDraft = null, peers = [] }) {
  plain = stripSurvey(plain);
  raw = raw ? stripSurvey(raw) : null;
  const close = closingLines(plain, 16);
  const tail = close.slice(-8);
  const excerpt = close.join('\n');
  const closing = closingLines(plain, 90).join('\n').slice(-6000);   // the long closing text: the popup's multi-question form needs every numbered question, not the 16-line tail
  const boxRows = fromReport ? raw || [] : raw || plain;   // the draft is always read off the pane
  const box = inputBox(boxRows), suggestion = box.suggestion;
  const draft = readDraft ? readDraft(boxRows) : box.draft;
  const out = { case: null, source: 'rule', answer: null, question: null, forbidden: null, draft, suggestion, excerpt, closing };

  if (scriptBusy) { out.case = 'background_wait'; out.source = 'script'; out.answer = null; out.no_status = false; return finish(out); }

  if (tail.slice(-3).some((l) => ERROR_RE.test(l))) {
    out.case = 'error';
    out.question = tail.filter((l) => ERROR_RE.test(l)).pop().trim();
    return finish(out);
  }

  if (state === 'waiting') {
    const block = close.slice(-14);
    const opts = menuOptions(block);
    // fallback: the last line that is not the menu's key hint ("Esc to cancel · ↑/↓ to navigate") or a button row ("Accept  Decline")
    const asked = block.filter((l) => !LIVE_MENU_RE.test(l) && !BUTTON_ROW_RE.test(l));
    out.question = (block.slice().reverse().find((l) => /\?\s*$/.test(l) && !OPTION_RE.test(l)) || asked[asked.length - 1] || block[block.length - 1] || '').replace(/^\s*[❯›]\s+\*\s+/, '').replace(/\s*Type something…\s*$/, '').trim();
    const rec = opts.find((o) => RECOMMENDED_RE.test(o.text));
    if (PERMISSION_RE.test(block.join('\n'))) out.case = 'permission';
    else if (rec && (LIVE_MENU_RE.test(block.join('\n')) || opts.length >= 2)) { out.case = 'menu_recommended'; out.answer = { key: String(rec.n) }; }
    else if (!rec && (LIVE_MENU_RE.test(block.join('\n')) || opts.length >= 2) && unmarkedFirst(opts, block)) { out.case = 'menu_recommended'; out.answer = { key: String(opts[0].n) }; out.source = 'unmarked-first'; }
    else out.case = 'owner_decision';
    // The whole block's prose, not just the question line: a permission prompt does not end on "?", and the risky step
    // an auto-answer would approve can sit above the menu ("Next I'll deploy the server." + "Run this command?").
    out.forbiddenText = askText(out, opts, block);
    if (opts.length >= 2) out.options = opts.map((o) => ({ n: o.n, text: o.text, recommended: RECOMMENDED_RE.test(o.text) || (out.source === 'unmarked-first' && o.n === opts[0].n), ...(out.source === 'unmarked-first' && o.n === opts[0].n ? { unmarked: true } : {}), forbidden: forbiddenMatch(o.text) }));
    // a menu without numbers (Claude's trust dialog): its real choices, tapped through menu-choice.js. Typed text would confirm whatever row the cursor is on.
    else { const menu = menuOf(promptBoxOf(plain.join('\n'))); if (menu) out.menu = menu; }
    return finish(out);
  }

  // A finished turn: what did the agent end on?
  const last = lastParagraph(close);
  // The STATUS line, when the agent wrote one, decides first; the regexes below stay for turns without it.
  const st = statusLine(close);
  if (st) {
    out.status = st.kind;
    out.question = st.text || last.slice(0, 300);
    out.source = 'rule';
    out.no_status = false;
    // "STATUS: needs-manager: <what the manager must do>" hands the next step to the AI manager, not to the owner.
    // Checked before the merge-wait rules below: "request branch x with --approved-by manager" reads like a merge ask and the
    // merge lane would swallow it. Never auto-answered, never a needs-you (2026-10-20: TASK142 waited ~20 min for the owner).
    // "STATUS: failed — goal not achieved: <why> · tried: <list>" (owner 2026-11-11, status-honesty.js): the agent needs help. A manager item
    // like needs-manager (event, manager LED), never a finished turn and never parked as one.
    if (st.kind === 'failed') { out.case = 'needs_manager'; out.failed = true; out.answer = null; out.autoCase = undefined; out.managerAsk = `goal not achieved: ${st.text.replace(/^goal not achieved\s*[:—–-]?\s*/i, '')}`.slice(0, 600); out.forbiddenText = askText(out, [], close); return finish(out); }
    // A done line whose closing review lists leftovers or unverified items is "not fully confirmed" (owner 2026-11-12 / 2026-11-28): the manager decides
    // (send it back, or accept it as final), it never reads as done / ready to close. 2026-11-28: token-audit-followup said done with five unverified items
    // and the manager acted on it as finished. answerOnly: a reply that only answers questions may attach a note to `none` (suggestion 3, 2026-12-06).
    const od = st.kind === 'done' ? doneWithOpenOf(`STATUS: done — ${st.text}`, { elsewhere, answerOnly }) : null;
    if (od) { out.status = 'needs-manager'; out.doneWithOpen = od.open; out.case = 'needs_manager'; out.answer = null; out.autoCase = undefined; out.managerAsk = `said done, not fully confirmed: ${od.open.join(' · ')}`.slice(0, 600); out.forbiddenText = askText(out, [], close); return finish(out); }
    // "STATUS: needs-starter: <ask>" (owner 2026-11-30): the session's own spawner answers it (manager-owned.js routeOf). Never auto-answered; the server types it
    // into the spawner's pane. With no live spawner it falls back like needs-owner (the manager for its spawns, else the owner): toOwnerCase keeps it.
    if (st.kind === 'needs-starter') { out.case = 'needs_starter'; out.answer = null; out.autoCase = undefined; out.starterAsk = st.text; out.forbiddenText = askText(out, [], close); return finish(out); }
    if (st.kind === 'needs-manager') { out.case = 'needs_manager'; out.answer = null; out.autoCase = undefined; out.managerAsk = st.text; out.forbiddenText = askText(out, [], close); return finish(out); }
    const mw = ['needs-owner', 'blocked', 'waiting'].includes(st.kind) && !(st.kind !== 'needs-owner' && waitsOnPeer(st.text, peers)) && !((waitsOnOwnJob(st.text, st.kind) || /\b(?:finish(?:es|ed)?|completes?|ends?)\b/i.test(st.text)) && !/\bPR\s*#?\d|pull request|decision/i.test(st.text)) ? mergeWaitOf(st.text) : null;   // "the nightly job must finish before I can merge" waits on a job, not on a merge decision
    if (mw) { out.case = 'merge_wait'; out.mergeAsk = mw; out.answer = null; }
    else if (st.kind === 'needs-owner') { out.case = 'owner_decision'; const o = menuOptions(close); if (o.length >= 2) out.options = o.map((x) => ({ n: x.n, text: x.text, recommended: RECOMMENDED_RE.test(x.text), forbidden: forbiddenMatch(x.text) })); }
    // a job of the session's own, named by a concrete pid / log / run id: the manager wakes it when the job ends (own-jobs.js); never a needs-you.
    // Without a concrete reference the old case stands ("waiting for the CI run" may be someone else's); `jobNoun` lets the manager upgrade it when the agent has a live child process.
    else if ((st.kind === 'blocked' || st.kind === 'waiting') && !/^deploy\b/i.test(st.text) && waitsOnOwnJob(st.text, st.kind) && hasRef(jobRefs(st.text, st.kind))) { out.case = 'own_job_wait'; out.ownJob = jobRefs(st.text, st.kind); out.answer = null; out.autoCase = undefined; }
    // `running` (owner 2026-11-11, status table): work of the session's own (a background job, a worker it started) is still going. Never finished, never
    // escalated; a pid / log / run id makes it a watched own job, else a plain background wait that the parked wake follows like `waiting`.
    else if (st.kind === 'running') { if (hasRef(jobRefs(st.text, st.kind))) { out.case = 'own_job_wait'; out.ownJob = jobRefs(st.text, st.kind); } else out.case = 'background_wait'; out.answer = null; out.autoCase = undefined; out.forbidden = null; }
    else if (st.kind === 'blocked') { out.case = 'owner_decision'; out.blocked = st.text; if (waitsOnOwnJob(st.text, st.kind)) out.jobNoun = true; }
    // `waiting: ... Q373` / `waiting: owner's decision` (owner 2026-12-01): it waits on a question only the owner can answer, so it is the owner's turn, never a lane wait
    else if (st.kind === 'waiting' && waitsOnOwnerQuestion(st.text)) { out.case = 'owner_decision'; out.answer = null; out.autoCase = undefined; out.ownerQuestion = (OWNER_Q_ID.exec(st.text) || [])[0] || ''; }
    else if (st.kind === 'waiting') { out.case = 'waiting_deploy'; out.deployHint = deployHint(st.text); const id = /\bdeploy\s+(\S+)/i.exec(st.text); if (id) out.deployHint.id = id[1]; if (queuedWait(st.text)) out.queued = true; }
    else if (st.kind === 'handoff') { out.case = 'done'; out.handoff = st.text; }
    else out.case = 'done';
    out.forbiddenText = askText(out, [], close);   // the STATUS line's own text, the option labels and the closing prose around them: the ask the owner answers
    const sw = out.case === 'merge_wait' ? null : systemWaitOf(st.kind, st.text);
    if (sw) out.systemWait = sw;   // a system wait: routed to the manager, never an owner "asks" alert or a hard tag (owner, 2026-10-31)
    return finish(out);
  }
  out.question = tailSentences(last, 300);
  // A question anywhere in the closing paragraph ("Can I run it? After that I'd ...").
  let asks = /\?(?:["')\]]|\s|$)/.test(last.replace(/https?:\S+/g, ''));
  const opts = menuOptions(close);
  const rec = opts.find((o) => RECOMMENDED_RE.test(o.text)) || (/\bI(?:'d| would)? recommend (?:option )?(\d)\b/i.exec(close.join(' ')) && { n: Number(/\bI(?:'d| would)? recommend (?:option )?(\d)\b/i.exec(close.join(' '))[1]) });
  // The agent's own words: lines after the last tool-output line (its "5 passed" is not a status report).
  const toolEnd = close.reduce((k, l, i) => (/^\s*[⎿└]/.test(l) ? i : k), -1);
  const msg = close.slice(toolEnd + 1).length ? close.slice(toolEnd + 1) : close;
  // A question line right before a numbered option list ("Should I split it?" 1. ... 2. ...): the last paragraph is
  // then only the final option, so look at the line above the first option. A status list with no question above stays done.
  if (!asks && opts.length >= 2) {
    const first = msg.findIndex((l) => OPTION_RE.test(l));
    const lead = first > 0 ? msg.slice(Math.max(0, first - 2), first).filter((l) => !OPTION_RE.test(l)).map((l) => l.trim()) : [];
    if (lead.length && /\?["')\]]*\s*:?\s*$/.test(lead[lead.length - 1])) { asks = true; out.question = tailSentences(lead[lead.length - 1], 300); }
  }
  const tailText = msg.slice(-6).join(' ').replace(/\s+/g, ' ');
  const lastText = last.replace(/\s+/g, ' ');
  const shortText = lastParagraph(close, { stripTools: false }).replace(/\s+/g, ' ');   // stopped_short keeps the tool output: a still-running background task blocks it
  const paras = paragraphs(msg);
  const lastPara = paras[paras.length - 1] || '';
  // A wait is the agent's own closing state: the last paragraphs, but a list item only counts when it is the very last
  // one (a feature description inside an earlier bullet is not the agent waiting), minus sentences that say no
  // restart / deploy was needed.
  const isItem = (p) => /^\s*(?:[-*]|\d+[.)])\s/.test(p);
  const waitText = paras.slice(-4).filter((p) => !isItem(p) || p === lastPara).join(' ')
    .split(/(?<=[.!?])\s+/).filter((x) => !NEGATED_RE.test(x)).join(' ').replace(/\s+/g, ' ').slice(-600);
  const wait = WAIT_DEPLOY_RE.exec(waitText);
  let act = opts.length < 2 && !wait ? OWNER_ACTION_RE.exec(lastText) || OWNER_ACTION_RE.exec(tailText) : null;
  let fyi = null;
  if (act && FYI_RELOAD_RE.test(`${act[1]}${act[2] || ''}`)) { fyi = actionOf(act, tailText); act = null; asks = /\?["')\]]*\s*$/.test(lastText); }   // an FYI report asks only when it really ends on a question (a code line's "a ? b : c" is not one)
  if (wait) {
    out.case = 'waiting_deploy';
    out.deployHint = deployHint(waitText);
    if (queuedWait(waitText)) out.queued = true;
  } else if (act) {
    out.case = 'owner_action';
    out.action = actionOf(act, tailText);
  } else if (asks) {
    if (opts.length >= 2 && rec) { out.case = 'menu_recommended'; out.answer = { text: 'Yes, go with your recommendation.' }; }
    else if (opts.length >= 2 && unmarkedFirst(opts, close) && !wait) { out.case = 'menu_recommended'; out.answer = { text: `Go with option ${opts[0].n}.` }; out.source = 'unmarked-first'; }
    else if (opts.length >= 2 || DECISION_Q.test(last)) out.case = 'owner_decision';
    else if (CONTINUE_Q.test(last)) { out.case = 'continue'; out.answer = { text: 'Yes, continue.' }; }
    else { out.case = 'owner_decision'; out.source = 'ambiguous'; }
  } else if (SHORT_RE.test(shortText) && !SHORT_BLOCK_RE.test(shortText)) {
    out.case = 'stopped_short'; out.answer = { text: 'Yes, continue.' };
  } else if (NEXT_STEP.test(close.slice(-4).join(' '))) {
    // Stopped while announcing a next step: maybe it should just carry on.
    out.case = 'done'; out.source = 'ambiguous';
  } else out.case = 'done';
  // no_status: a closing text that never says what is done / tested / left / next / blocked. A question,
  // a deploy wait and an owner action each state their own next step, so they are not flagged.
  if (asks && opts.length >= 2) out.options = opts.map((o) => ({ n: o.n, text: o.text, recommended: RECOMMENDED_RE.test(o.text) || (out.source === 'unmarked-first' && o.n === opts[0].n), ...(out.source === 'unmarked-first' && o.n === opts[0].n ? { unmarked: true } : {}), forbidden: forbiddenMatch(o.text) }));
  if (fyi) out.fyi = fyi;
  out.no_status = !asks && !fyi && !['waiting_deploy', 'owner_action'].includes(out.case) && !STATUS_RE.test(tailText);
  if (out.no_status && out.case === 'done') { out.answer = { text: ASK_STATUS_TEXT }; out.autoCase = 'ask_status'; }
  out.forbiddenText = askText(out, opts, close);   // the closing prose (minus chrome) carries the step a "Yes, continue." would approve
  return finish(out);
}

export const ASK_STATUS_TEXT = 'Before stopping: what is done, what is left?';

// {scope?, ref?} when the closing text names them (--host / --server / --frontend, a branch).
export function deployHint(text) {
  const hint = {};
  const flag = /--(host|server|frontend)\b/i.exec(text) || /\b(host|server|frontend)\s+(?:deploy|restart)/i.exec(text) || /\b(?:deploy|restart)\s+(?:the |every )?(host|server|frontend)\b/i.exec(text);
  if (flag) hint.scope = flag[1].toLowerCase();
  const ref = /\bupdate_core(?:\.sh)?\s+(?!-)([\w./-]+)/i.exec(text) || /\bbranch\s+[`']?([\w.-]*[\/-][\w./-]*)/i.exec(text) || /\b(main|master)\b/.exec(text);
  if (ref) hint.ref = ref[1];
  return hint;
}

// "reload it" + "Review page" earlier -> "reload the review page".
function actionOf(m, text) {
  let a = `${m[1]}${(m[2] || '').split(/,|;|\s(?:to|so|and|or|because|if|—)\s|\s-\s/)[0]}`.replace(/\s+/g, ' ').trim().toLowerCase();
  if (/\b(?:it|this|that|them)$/i.test(a)) {
    const noun = /\b([A-Za-z-]+) page\b/.exec(text);
    a = a.replace(/\b(?:it|this|that|them)$/i, noun ? `the ${noun[1].toLowerCase()} page` : '').trim();
  }
  return a.slice(0, 60);
}

function finish(out) {
  let text = out.forbiddenText ?? out.question ?? '';
  // A yes / continue answer approves the question and its plan, not finished-work narrative around it (round 9, item 2).
  if (out.case === 'continue' && out.forbiddenText != null) { const a = approvedAction({ case: out.case, approvalText: out.forbiddenText }); text = [a.text, ...a.commands].join('\n'); }
  out.forbidden = forbiddenMatch(text);   // the auto-answer safety filter: the whole text, unchanged
  out.topics = topicSplit(text);
  // the escalation floor (owner vs manager, the [hard: X] tag, what the manager may decide) reads the action only (harness review 2026-11-11 item 3)
  const act = floorAction(out, text);
  if (act !== text) out.topics.hard = hardMatch(act, { mergePresent: !!out.topics.merge, pushPresent: !!out.topics.push, deployPresent: !!out.topics.deploy });
  out.floorOwner = ownerFloorMatch(act);
  Object.defineProperty(out, 'floorText', { value: act, enumerable: false, writable: true });
  if (out.mergeAsk && !out.topics.merge) out.topics.merge = 'merge';   // "your merge decision" reads as a noun: still the merge topic
  Object.defineProperty(out, 'topicsText', { value: text, enumerable: false, writable: true });   // what the topics were read over (the manager re-reads it when a decided deploy covers a topic)
  delete out.forbiddenText;
  return out;
}

// Apply a Jev decision (continue | take_recommended | ask_owner) to an ambiguous stall.
export function applyJev(stall, choice) {
  const s = { ...stall, source: 'jev', jevChoice: choice, autoCase: undefined };
  if (choice === 'continue') { s.case = 'continue'; s.answer = { text: 'Yes, continue.' }; }
  else if (choice === 'take_recommended') { s.case = 'menu_recommended'; s.answer = { text: 'Yes, go with your recommendation.' }; }
  else { s.case = s.case === 'done' ? 'done' : 'owner_decision'; s.answer = null; }
  return s;
}

// The final gate: what would actually be typed. Forbidden topics, drafts and owner cases never are.
export function wouldSend(stall) {
  if (!stall.answer) return { send: null, why: { done: 'finished', waiting_deploy: 'deploy waiting', owner_action: 'owner action', background_wait: 'background work still running', own_job_wait: 'waiting on its own job' }[stall.case] || 'owner' };
  if (stall.forbidden) return { send: null, why: `forbidden: ${stall.forbidden}` };
  if (stall.draft) return { send: null, why: 'owner has a draft in the input box' };
  return { send: stall.answer, why: stall.autoCase || stall.case };
}

// What the owner actually did next, reduced to the same vocabulary, for the shadow-mode report.
export function outcomeKind(text) {
  const t = String(text || '').trim();
  if (!t) return 'unknown';
  if (/^\d$/.test(t) || /^(?:go with|take) (?:your |the )?(?:recommend|option \d)/i.test(t)) return 'take_recommended';
  if (t.length <= 40 && /^(?:y|yes|yep|yeah|ok|okay|sure|go|go ahead|continue|proceed|carry on|keep going|do it|please do|yes,? (?:continue|go ahead|please|do it|proceed))\b[.!]*$/i.test(t)) return 'continue';
  return 'owner_specific';
}

// ---- OWNER_FLOOR (round 13, 2026-10-18): routing-only subset for OWNER vs MANAGER escalation ----------------
// Round 12 (2026-10-18) narrowed the owner list to: money/payments, customers, deleting shared data, owner-held
// credentials (third-party logins, keys to rotate -- never app-generated secrets), and physical actions on a device.
// A generated app secret ("set CRON_SECRET (generate)", "generate a JWT secret", placeholder names like CRON_/JWT_/APP_/
// SESSION_/INTERNAL_/DB_/DATABASE_) drops the credentials part: a generated-secret text is a MANAGER item (the deploy
// evaluation / merge evaluation covers it), never an owner item.
//
// Use OWNER_FLOOR (not FORBIDDEN_RE) only where the code decides OWNER vs MANAGER routing: ops-ask.js manager-item
// routing and scripts/jev-ask.js stop floors (a 'touches' entry forces escalation to the owner only if it is on the
// owner floor; other forbidden topics route to the manager, never auto-answered). The auto-answer safety filter is
// FORBIDDEN_RE / forbiddenMatch and stays unchanged -- it still catches every topic it caught before.
const CREDENTIALS_FOR_OWNER = String.raw`\.env\b|credential|password|passphrase|\bsecret|access token|${CRED_NAMED}|auth token|bearer\b|\bapi[_ -]?key|ssh key|private key|\brevo(?:k(?:e|es|ed|ing)|cation)\b|\brotat(?:e|es|ed|ing|ion)\b[^.\n]{0,20}\b(?:keys?|tokens?|certs?|certificates?)\b|\b(?:keys?|tokens?|certs?|certificates?)\b[^.\n]{0,20}\brotat(?:e|es|ed|ing|ion)\b`;
// The credentials vocabulary on its own (the same words as the credentials topic of FORBIDDEN_PARTS):
// a stop that asks for one of them is a token ask, not a decision (silent-stop.js).
export const CREDENTIAL_RE = new RegExp(CREDENTIALS_FOR_OWNER, 'i');
const GENERATED_SECRET = String.raw`\bgenerat\w*\b[^.\n?]{0,40}\b(?:secret|password|passphrase|token|key|cert)|(?:set|put|add|create)\b[^.\n?]{0,30}\b(?:CRON_|JWT_|SESSION_|APP_|INTERNAL_|DB_|DATABASE_)[A-Z_]+|\bgenerat(?:e|ing)\b[^.\n?]{0,20}\b(?:a |an |new |the )?(?:secret|password|passphrase|key|token|cert)`;
const OWNER_FLOOR_PARTS = [
  // destructive data operations: shared-data delete
  String.raw`${RETENTION_CUT}|\bdelet(?:e|es|ed|ing|ion)\b|\bbranch\s+-D\b|\bremov(?:e|es|ed|ing|al)\b|\bdrop(?:s|ped|ping)?\b|\brm\b|\bprun(?:e|es|ed|ing)\b|\btruncat(?:e|es|ed|ing|ion)\b|\bwip(?:e|es|ed|ing)\b|\boverwrit(?:e|es|ten|ing)\b|\bpurg(?:e|es|ed|ing)\b|\beras(?:e|es|ed|ing|ure)\b|\bdestr(?:oy(?:s|ed|ing)?|uction)\b|\bnuk(?:e|es|ed|ing)\b`,
  String.raw`\bdrop\b[^.\n]{0,20}\b(?:table|database|db|schema)\b`,
  // owner-held credentials and secrets (third-party logins, keys to rotate)
  CREDENTIALS_FOR_OWNER,
  // money / payments / customers
  String.raw`${MONEY_AMOUNT}|\bmoney\b|\bpay(?:s|ment|ing)?\b|\bpaid\b|\bpurchase|\bbuy\b|\bbilling\b|\binvoice|credit card|add credit|\bcard on file\b|\btop[- ]?up\b|\b(?:ai|api|provider|account|openrouter)\s+credits?\b|\bcredits?\s+(?:balance|block\w*|left|low|exhausted)\b|\b(?:out of|no|low|insufficient)\s+credits?\b|\bcharg(?:e|ing)\b(?! ahead)[^.\n]{0,30}\b(?:card|account|customer|invoice|fee)s?\b|\bcustomer|\bclient(?:'s)?\s+(?:hosts?|box(?:es)?|install(?:ation)?s?|sites?|machines?|servers?|networks?)\b|\bon the client\b|\brefund|\btransfer\b[^.\n]{0,20}\bfunds?\b|\b(?:e-?mail|message|contact|call|reply to)\b[^.\n]{0,20}\bclients?\b`,
  // physical actions on a device (the agent cannot do them; the owner must)
  String.raw`${OWNER_HANDS}|\bplug(?:\s+in)?\b|\bunplug\b|\breplug\b|\bpower[- ]?cycle\b|\bpress\b[^.\n?]{0,20}\b(?:the\s+)?(?:button|power|switch|remote)\b|\btap\b[^.\n?]{0,20}\b(?:the\s+)?(?:button|screen)\b`,
];
const GENERATED_SECRET_RE = new RegExp(GENERATED_SECRET, 'i');
const ownerFloorParts = ({ generatedSecretOk = false } = {}) => {
  const drop = new Set();
  if (generatedSecretOk) drop.add(CREDENTIALS_FOR_OWNER);   // the app is generating the secret (set CRON_SECRET (generate), ...): manager item, not owner
  return OWNER_FLOOR_PARTS.filter((p) => !drop.has(p));
};
const OWNER_FLOOR_RES = new Map();
const ownerFloorRe = (o) => { const k = `${+!!o.generatedSecretOk}`; if (!OWNER_FLOOR_RES.has(k)) OWNER_FLOOR_RES.set(k, new RegExp(ownerFloorParts(o).join('|'), 'i')); return OWNER_FLOOR_RES.get(k); };
export const OWNER_FLOOR_RE = new RegExp(OWNER_FLOOR_PARTS.join('|'), 'i');
// ownerFloorMatch: the OWNER-vs-MANAGER routing decision. Only OWNER_FLOOR topics (with the generated-secret exception)
// escalate to the owner; any other FORBIDDEN_RE topic (deploy, push, merge, migration, sudo, ...) escalates to the
// manager (the manager's evaluation owns it). Use this where the code decides OWNER vs MANAGER routing. The auto-answer
// safety filter is FORBIDDEN_RE / forbiddenMatch and stays unchanged.
export function ownerFloorMatch(text, opts = {}) {
  const o = typeof opts === 'object' && opts ? opts : {};
  text = stripPresignedParams(text);
  if (o.generatedSecretOk === undefined) o.generatedSecretOk = GENERATED_SECRET_RE.test(String(text || ''));
  return matchWithRelief(ownerFloorRe(o), neutralizeRoutineRestart(text, textVariants), forbiddenExtra);
}
