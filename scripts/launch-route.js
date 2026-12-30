#!/usr/bin/env node
// Shell face of launch-route.js for scripts/cbsession. Input by env; prints "local" or "cloud <agent> <model>".
// Exit 2 with the reason on stderr when the start is refused.
import { decideRoute } from '../launch-route.js';

const e = process.env;
const r = decideRoute({ owner: e.IS_OWNER === '1', local: e.LOCAL === '1', reason: e.LOCAL_REASON || '', provider: e.ASKED_PROV || 'claude',
  model: e.MODEL || '', localOnly: (e.LOCAL_ONLY || '').split(' ').filter(Boolean) });
if (r.error) { console.error(`cbsession: refused: ${r.error}`); process.exit(2); }
console.log(r.route === 'local' ? 'local' : `cloud ${r.agent} ${r.model}`);
