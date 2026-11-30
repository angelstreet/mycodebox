#!/usr/bin/env node
// Exit 0 when the pane on stdin (tmux capture-pane -p -e) holds a person's unsent text, 1 when it does not. For the shell scripts that type
// with tmux themselves instead of the dashboard's send API, which holds such a send on its own (draft-hold.js).
import { readFileSync } from 'node:fs';
import { typedDraft } from '../send-journal.js';
process.exit(typedDraft(readFileSync(0, 'utf8')) ? 0 : 1);
