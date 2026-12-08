// What a bot's command on codebox is refused (TASK-280 Phase A, step 3). Pure: the gate (scripts/bot-gate.js) calls
// botGuard() before anything runs. A bot is a session (owner 2026-12-06, again 2026-12-08): it runs with a session's
// access, so it is refused what a session may not do and nothing more. Three layers, in order: the owner's hard floor
// (force-push, merging past the lane, deleting data, money, customers, physical steps, changing credentials), the lease
// before a device, and the same guard every codebox session has (scripts/session-guard-hook.js).
import { guardCommand } from './scripts/session-guard-hook.js';

const deny = (rule, why) => ({ rule, why: `bot-guard (${rule}): ${why}` });
const OWNER = 'This is the owner\'s: say what you need in a `STATUS: needs-owner:` line instead. No other route.';

// quotes, backslashes and ${IFS} must not hide a word: `git pu""sh --for\ce` reads as `git push --force`
export const flatten = (cmd) => String(cmd).replace(/\\\n/g, ' ').replace(/\$\{?IFS\}?/g, ' ').replace(/['"\\]/g, '');

// a command word: at the start, after a separator, after a wrapper, or the remote command of an ssh line
const AT = String.raw`(?:^|[;&|\n({\x60]\s*|\$\(\s*|\b(?:sudo|nohup|exec|xargs|env|then|do|else|-c|timeout\s+\S+)\s+|\bssh\b[^;&|\n]*?\s)(?:\S*\/)?`;
const cmdRe = (words, rest = '') => new RegExp(`${AT}(?:${words})(?![\\w.-])${rest}`, 'i');
const GIT = String.raw`git(?:\s+-[cC]\s+\S+|\s+--[\w-]+(?:=\S+)?)*\s+`;

const RULES = [
  ['force-push', (c) => new RegExp(`${GIT}push\\b[^;&|\\n]*(?:\\s--force(?:-with-lease|-if-includes)?\\b|\\s-[a-z]*f[a-z]*\\b|\\s\\+\\S|\\s--mirror\\b|\\s--delete\\b|\\s-d\\b|\\s:\\S)`, 'i').test(c),
    `a force-push (or deleting a remote branch) rewrites shared history. ${OWNER}`],
  ['merge', (c) => cmdRe('gh').test(c) && /\bgh\s+(?:pr\s+merge|repo\s+delete|secret)\b/i.test(c)
    || cmdRe('integrate', String.raw`\s+(?:approve|cancel)`).test(c)
    || /\/api\/integration\/[^\s]*(?:approve|merge|force)/i.test(c),
    `code reaches main through the integration lane (\`integrate request\` or ship_branch), as for every session. ${OWNER}`],
  ['delete-data', (c) => /\b(?:DELETE\s+FROM|DROP\s+(?:TABLE|SCHEMA|DATABASE|INDEX|VIEW|COLUMN|FUNCTION|TRIGGER)|TRUNCATE\s)/i.test(c)
    || /(?:-X\s*|--request[\s=]+)DELETE\b/i.test(c) || /\/(?:delete|remove|purge)[A-Za-z]*(?=[\s?/]|$)/.test(c) && /\bcurl\b|\bwget\b/.test(c)
    || cmdRe(String.raw`mkfs(?:\.\w+)?|shred|wipefs`).test(c) || /\bdd\b[^;&|\n]*\bof=\/dev\//.test(c)
    || cmdRe(String.raw`qm|pct`, String.raw`\s+(?:destroy|rollback|delsnapshot)`).test(c)
    || cmdRe('docker', String.raw`\s+(?:volume\s+(?:rm|prune)|system\s+prune)`).test(c)
    || /\bssh\b[\s\S]*?(?:\s|[;&|])(?:rm\s+(?:-\S+\s+)*\S|find\b[^;&|\n]*\s-delete\b|truncate\s)/.test(c),
    `this deletes data that is not yours. ${OWNER}`],
  ['money', (c) => /--accept-cost\b/.test(c) || cmdRe(String.raw`stripe|hcloud|aws|gcloud|az|terraform|doctl`).test(c) || /api\.(?:stripe|hetzner|digitalocean)\./i.test(c),
    `this can spend money or create paid resources. ${OWNER}`],
  ['customers', (c) => cmdRe(String.raw`sendmail|mail|mutt|msmtp|swaks`).test(c) || /\bsmtps?:\/\/|smtplib|hooks\.slack\.com|api\.(?:sendgrid|mailgun|resend|twilio)\./i.test(c),
    `this sends something to a person outside the team. ${OWNER}`],
  ['physical', (c) => cmdRe(String.raw`poweroff|shutdown|halt|reboot|init\s+[06]`).test(c) || cmdRe('systemctl', String.raw`\s+(?:poweroff|reboot|halt|suspend)`).test(c) || /\badb\b[^;&|\n]*\breboot\b/.test(c)
    || /\b(?:uhubctl|power[-_]?cycle|poweroff_?device)\b/i.test(c),
    `powering or rebooting a machine may need someone on site. ${OWNER}`],
  ['mac-gui', (c) => cmdRe(String.raw`osascript|screencapture|tccutil`).test(c),
    'AppleScript and screen capture on the owner\'s Mac pop a macOS permission dialog on the owner\'s screen ("sshd-keygen-wrapper wants access to control …"), one per app. Take screenshots on codebox (Playwright) and send the picture; move files through the git hub. Do not drive the Mac\'s apps.'],
  ['credentials', (c) => cmdRe(String.raw`ssh-keygen|ssh-copy-id|passwd|chpasswd|useradd|usermod|visudo|sudo`).test(c)
    || cmdRe('gh', String.raw`\s+auth\s+(?:logout|refresh|token|setup-git)`).test(c)
    || /[<>]\s*\S*(?:authorized_keys|\.env\b|id_ed25519(?!\.pub)|id_rsa(?!\.pub)|\.git-credentials)/.test(c),
    `this changes or prints a credential (or needs root). ${OWNER}`],
];

export const leaseAgent = (botId) => `codebox:bot-${botId}`;
// Commands that drive a lab device: they need a lease of the bot's own first.
const DEVICE_USE = /\bask_atlas\.sh\b[^;&|\n]*\s--device\b|\bvpt_run\.py\b|\/server\/(?:control\/takeControl|remote\/|script\/execute|testcase\/execute|navigation\/execute|actions?\/(?:execute|batch)|verification\/(?:execute|batch))|\badb\b[^;&|\n]*\s(?:shell|install|push|uninstall)\b/;
export const usesDevice = (cmd) => DEVICE_USE.test(flatten(cmd));

export function leaseRules(cmd, { botId, leases } = {}) {
  const c = flatten(cmd), me = leaseAgent(botId);
  if (cmdRe('vpt-lease').test(c)) return deny('lease-tool', 'take leases with the lease tool (claim, release, list, inventory): it claims as you, and your leases are released when the turn ends.');
  if (!DEVICE_USE.test(c)) return null;
  const held = typeof leases === 'function' ? leases() : leases;
  if (Array.isArray(held) && held.some((l) => l.agent === me && (l.mode || 'exclusive') === 'exclusive')) return null;
  return deny('lease', `this drives a lab device and you hold no lease${Array.isArray(held) ? '' : ' (the registry could not be read)'}. First call the lease tool: action claim, with the env and a group or resource (action inventory lists them). Release it when done.`);
}

// -> {rule, why} | null
export function botGuard(cmd, { botId, leases, cwd = '', live = '' } = {}) {
  const c = flatten(cmd);
  if (!c.trim()) return deny('empty', 'no command.');
  for (const [rule, hit, why] of RULES) if (hit(c)) return deny(rule, why);
  const l = leaseRules(cmd, { botId, leases });
  if (l) return l;
  return guardCommand(String(cmd), { leases, session: `bot-${botId}`, cwd, live, panesOf: () => [] });
}

// The brief a bot writes for a visible session goes to an agent with full tools: the same floor holds for what it asks.
export function briefGuard(text) {
  const c = String(text);
  const m = /\bforce[- ]?push|\bpush\b[^.\n]*--force|\brotate (?:the )?(?:key|token|secret|credential)|\b(?:delete|drop|wipe|purge)\b[^.\n]*\b(?:database|table|production|bucket|backup)|\b(?:buy|purchase|subscribe|pay)\b|\b(?:send|email)\b[^.\n]*\bcustomers?\b|\b(?:power ?off|shut ?down)\b/i.exec(c);
  return m ? deny('brief', `the brief asks for "${m[0]}". ${OWNER}`) : null;
}
