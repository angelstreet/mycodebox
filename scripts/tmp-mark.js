// The one way a test or test harness makes a temp folder: every name starts with TMP_MARK, and the cleanup (health-watch.js
// cleanTmp) removes that mark only. So there is no list of prefixes to keep. test/health-watch.test.js refuses the node call
// itself anywhere else in test/ and scripts/. Short on purpose: unix socket paths under these dirs must stay < 104 chars.
// cloud-launch.js uses it too, so a crash leftover of its folder is removed.
import { mkdtempSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const TMP_MARK = 'ghtmp-';
// parent stays os.tmpdir() unless the caller already owns another directory. homedir() is outside the test run's
// TMPDIR (removed on exit) and outside the old temp sweep, so those dirs were left in $HOME (2026-12-03).
export const makeTmp = (name, parent = tmpdir()) => mkdtempSync(join(parent, TMP_MARK + name));
export const makeTmpAsync = (name, parent = tmpdir()) => mkdtemp(join(parent, TMP_MARK + name));
