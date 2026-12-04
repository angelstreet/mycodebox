// Is this file the one the process was started with?
//
// The plain comparison (import.meta.url === `file://${process.argv[1]}`) is false as soon as the path is not spelled the
// same way in both places. On macOS /tmp is a symlink to /private/tmp and /var to /private/var, so a script run from a
// temp folder or through a symlink never matched: it did nothing at all, silently, without a word. The real path of the
// entry is compared instead, so the guard holds wherever the script lives.
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export function isEntry(importMetaUrl, argv1) {
  if (!argv1) return false;
  try { return importMetaUrl === pathToFileURL(realpathSync(argv1)).href; } catch { return false; }
}
