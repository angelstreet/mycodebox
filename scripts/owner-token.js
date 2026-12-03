#!/usr/bin/env node
// Print the owner login token of Boards, Bots and Pages (creates it on first run, 0600 in <state>/secrets/owner-token).
//   node scripts/owner-token.js            print the token (paste it in the dashboard login box)
//   node scripts/owner-token.js --rotate   replace it: every existing login cookie stops working
// Run it on the box, in your own terminal: the token is a credential, never paste it into a chat or a commit.
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createSecretsStore } from '../secrets-store.js';
import { createAuth } from '../auth.js';

const stateDir = process.env.GHOSTY_STATE_DIR || join(homedir(), '.local', 'state', 'ghosty');
const secrets = createSecretsStore(stateDir);
const c = secrets.check();
if (!c.ok) { console.error(`refused: ${c.reason}`); process.exit(2); }
if (process.argv.includes('--rotate')) { secrets.remove('owner-token'); secrets.remove('auth-signing-key'); }
console.log(createAuth({ stateDir, secrets }).ensureOwnerToken());
