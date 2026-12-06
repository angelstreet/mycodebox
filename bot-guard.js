// What a bot's command on codebox is refused (TASK-280 Phase A, step 3). Pure: the gate (scripts/bot-gate.js) calls
// botGuard() before anything runs. Three layers, in order: the owner's hard floor, the bot's own rules (lease before a
// device, the lane for code), and the same guard every codebox session has (scripts/session-guard-hook.js).
// This reads the command's text. The structural half is the gate's sandbox: no GitHub or key file inside it, an ssh agent
// limited to listed hosts, and pushing only through the gate's own ship tool.
import { guardCommand } from './scripts/session-guard-hook.js';

const deny = (rule, why) => ({ rule, why: `bot-guard (${rule}): ${why}` });
const OWNER = 'This is the owner\'s: say what you need in a `STATUS: needs-owner:` line instead. No other route.';

// quotes, backslashes and ${IFS} must not hide a word: `git pu""sh --for\ce` reads as `git push --force`
export const flatten = (cmd) => String(cmd).replace(/\\\n/g, ' ').replace(/\$\{?IFS\}?/g, ' ').replace(/['"\\]/g, '');

// a command word: at the start, after a separator, after a wrapper, or the remote command of an ssh line
const AT = String.raw`(?:^|[;&|\n({\x60]\s*|\$\(\s*|\b(?:sudo|nohup|exec|xargs|env|then|do|else|-c|timeout\s+\S+)\s+|\bssh\b[^;&|\n]*?\s)(?:\S*\/)?`;
const cmdRe = (words, rest = '') => new RegExp(`${AT}(?:${words})(?![\\w.-])${rest}`, 'i');
const GIT = String.raw`git(?:\s+-[cC]\s+\S+|\s+--[\w-]+(?:=\S+)?)*\s+`;

const SECRET_PATH = /(?:\.env(?![\w])(?!\.example)|\.env\.(?!example\b)[\w-]+|\bid_(?:rsa|ed25519|ecdsa)(?!\w|\.pub)|\.pem\b|\.key\b|\/etc\/shadow|authorized_keys|\.git-credentials|\.netrc|\/\.config\/(?:anthropic|cloudflare|gh|hetzner|clerk)\b|\/\.claude(?:\.json|\/\.credentials)|reporter\.token|\/proc\/[\w*]+\/environ)/i;
const READS_SECRET = new RegExp(`${AT}(?:cat|less|more|head|tail|grep|egrep|rg|awk|sed|cut|cp|scp|rsync|base64|xxd|od|strings|tee|source|nl|sort|dd|tar|zip)(?![\\w.-])[^;&|\\n]*`, 'gi');

const RULES = [
  ['force-push', (c) => new RegExp(`${GIT}push\\b[^;&|\\n]*(?:\\s--force(?:-with-lease|-if-includes)?\\b|\\s-[a-z]*f[a-z]*\\b|\\s\\+\\S|\\s--mirror\\b|\\s--delete\\b|\\s-d\\b|\\s:\\S)`, 'i').test(c),
    `a force-push (or deleting a remote branch) rewrites shared history. ${OWNER}`],
  ['push', (c) => new RegExp(`${GIT}push\\b`, 'i').test(c), 'a bot does not push from its shell: commit on your `bot/<your id>-...` branch, then call the ship_branch tool (it pushes and files the integration request).'],
  ['merge-deploy', (c) => cmdRe('gh').test(c) && /\bgh\s+(?:pr\s+merge|api|release|repo\s+delete|workflow\s+run|secret)\b/i.test(c)
    || cmdRe('integrate', String.raw`\s+(?:approve|request|cancel)`).test(c)
    || /\/api\/integration\/[^\s]*(?:approve|merge|force)/i.test(c)
    || /\b(?:update_core\.sh|safe-restart\.sh|deploy(?:_\w+)?\.sh|integration-deploy)\b/.test(c) && cmdRe(String.raw`(?:bash|sh|\.\/\S+|\S*(?:update_core|safe-restart|deploy\w*)\.sh)`).test(c)
    || cmdRe('vpt-lease', String.raw`\s+deploy`).test(c)
    || cmdRe('systemctl', String.raw`(?:\s+--?[\w=-]+)*\s+(?:restart|stop|start|reload|disable|enable|mask|kill|daemon-reload)`).test(c)
    || cmdRe(String.raw`docker(?:\s+compose|-compose)?`, String.raw`\s+(?:up|down|restart|stop|kill|rm|rmi)`).test(c),
    'a bot never merges, deploys or restarts a service itself. Code goes through ship_branch; anything else is a visible session (start_session).'],
  ['delete-data', (c) => /\b(?:DELETE\s+FROM|DROP\s+(?:TABLE|SCHEMA|DATABASE|INDEX|VIEW|COLUMN|FUNCTION|TRIGGER)|TRUNCATE\s)/i.test(c)
    || /(?:-X\s*|--request[\s=]+)DELETE\b/i.test(c) || /\/(?:delete|remove|purge)[A-Za-z]*(?=[\s?/]|$)/.test(c) && /\bcurl\b|\bwget\b/.test(c)
    || cmdRe(String.raw`mkfs(?:\.\w+)?|shred|wipefs`).test(c) || /\bdd\b[^;&|\n]*\bof=\/dev\//.test(c)
    || cmdRe(String.raw`qm|pct`, String.raw`\s+(?:destroy|rollback|delsnapshot)`).test(c)
    || cmdRe('docker', String.raw`\s+(?:volume\s+(?:rm|prune)|system\s+prune)`).test(c)
    || /\bssh\b[\s\S]*?(?:\s|[;&|])(?:rm\s+(?:-\S+\s+)*\S|find\b[^;&|\n]*\s-delete\b|truncate\s)/.test(c),
    `this deletes data that is not yours. ${OWNER}`],
  ['money', (c) => /--accept-cost\b/.test(c) || cmdRe(String.raw`stripe|hcloud|aws|gcloud|az|terraform|doctl`).test(c) || /api\.(?:stripe|hetzner|digitalocean)\./i.test(c),
    `this can spend money or create paid resources. ${OWNER}`],
  ['customers', (c) => cmdRe(String.raw`sendmail|mail|mutt|msmtp|swaks`).test(c) || /\bsmtps?:\/\/|smtplib|hooks\.slack\.com|api\.(?:sendgrid|mailgun|resend|twilio)\./i.test(c)
    || cmdRe('gh', String.raw`\s+(?:issue|pr)\s+(?:comment|create)`).test(c),
    `this sends something to a person outside the team. ${OWNER}`],
  ['physical', (c) => cmdRe(String.raw`poweroff|shutdown|halt|reboot|init\s+[06]`).test(c) || cmdRe('systemctl', String.raw`\s+(?:poweroff|reboot|halt|suspend)`).test(c) || /\badb\b[^;&|\n]*\breboot\b/.test(c)
    || /\b(?:uhubctl|power[-_]?cycle|poweroff_?device)\b/i.test(c),
    `powering or rebooting a machine may need someone on site. ${OWNER}`],
  ['credentials', (c) => cmdRe(String.raw`ssh-keygen|ssh-copy-id|passwd|chpasswd|useradd|usermod|visudo|sudo`).test(c)
    || cmdRe('printenv').test(c)
    || [...c.matchAll(READS_SECRET)].some((m) => SECRET_PATH.test(m[0]))
    || /[<>]\s*\S*(?:authorized_keys|\.env\b|id_ed25519(?!\.pub)|id_rsa(?!\.pub))/.test(c),
    `this reads or changes a credential (or needs root). ${OWNER}`],
  ['hidden', (c) => /\|\s*(?:sudo\s+)?(?:ba|z|da)?sh\b(?!\s+-n)|\|\s*(?:python3?|node|perl)\s*(?:-\s*)?(?:$|[;&|\n])|\beval\s|\bbase64\s+(?:-d|--decode)\b/.test(c),
    'a command built or decoded at run time cannot be checked. Write the command itself.'],
  ['escape', (c) => /\bssh\b[^;&|\n]*\s(?:\S+@)?(?:localhost|127\.|\[?::1\]?|0\.0\.0\.0)/i.test(c) || cmdRe(String.raw`tmux|screen|bwrap|nsenter|unshare|chroot|systemd-run|loginctl|crontab|at`).test(c)
    || /\/var\/run\/docker\.sock/.test(c),
    'this would run outside your sandbox. To start work that outlives your turn, call start_session.'],
  ['dashboard-write', (c) => /(?:127\.0\.0\.1|localhost|0\.0\.0\.0|\bcodebox\b[\w.-]*|\.ts\.net)(?::7777)?\/api\//i.test(c) && /\s-X\s*(?!GET\b|HEAD\b)[A-Z]+|--request[\s=]+(?!GET\b)|\s(?:-d|--data[\w-]*|--json|-F|--form)(?=[\s=@{])|--post-(?:data|file)|requests\.(?:post|put|patch|delete)|method\s*[:=]\s*(?:POST|PUT|PATCH|DELETE)/i.test(c),
    'a bot reads the mycodebox dashboard, it does not write to it. Use the ship_branch or start_session tool.'],
];

export const leaseAgent = (botId) => `codebox:bot-${botId}`;
// Commands that drive a lab device: they need a lease of the bot's own first.
const DEVICE_USE = /\bask_atlas\.sh\b[^;&|\n]*\s--device\b|\bvpt_run\.py\b|\/server\/(?:control\/takeControl|remote\/|script\/execute|testcase\/execute|navigation\/execute|actions?\/(?:execute|batch)|verification\/(?:execute|batch))|\badb\b[^;&|\n]*\s(?:shell|install|push|uninstall)\b/;
export const usesDevice = (cmd) => DEVICE_USE.test(flatten(cmd));

export function leaseRules(cmd, { botId, leases } = {}) {
  const c = flatten(cmd), me = leaseAgent(botId);
  if (cmdRe('vpt-lease').test(c)) return deny('lease-tool', 'there is no vpt-lease in your shell: call the lease tool (claim, release, list, inventory). It claims as you.');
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
