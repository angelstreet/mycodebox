// Which bot launched a session (owner 2026-12-30): recorded on every start and read by the cloudFirst score.
import { matchBot } from './bot-scoring.js';

export const OWNER_BOT = 'owner';
export const BOT_ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;

// explicit (CBSESSION_BOT) > starter `bot:<id>` > owner launch > the parent session's bot > the starter's name > the session's own name/folder.
// -> bot id | 'owner' | null (nothing says)
export function launchingBot({ explicit = null, startedBy = '', owner = false, parentBot = null, name = '', cwd = '' } = {}) {
  if (typeof explicit === 'string' && BOT_ID_RE.test(explicit)) return explicit;
  const starter = String(startedBy || '');
  if (starter.startsWith('bot:') && BOT_ID_RE.test(starter.slice(4))) return starter.slice(4);
  if (owner) return OWNER_BOT;
  if (parentBot && parentBot !== OWNER_BOT && BOT_ID_RE.test(parentBot)) return parentBot;
  return matchBot(starter) || matchBot(name, cwd);
}
