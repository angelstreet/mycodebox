import { chmod, realpath, rename, stat, writeFile } from 'node:fs/promises';

// A plain writeFile empties the file first, and a reader in that gap falls back to its defaults: the disk guard dropped the
// owner's limits and switches (2026-11-30, 403 of 1005 reads unreadable). So: a temp file, then a rename. A link stays a link.
let writes = 0;
export async function writeFileAtomic(file, text) {
  const target = await realpath(file).catch(() => file);
  const mode = await stat(target).then((s) => s.mode & 0o777, () => null);
  const tmp = `${target}.${process.pid}.${++writes}.tmp`;   // two saves at once never share one
  await writeFile(tmp, text);
  if (mode !== null) await chmod(tmp, mode);
  await rename(tmp, target);
}

// manager.json is also edited while the server runs (hand edits, scripts), but manager.js keeps the
// copy it read at start. A settings save therefore writes: what this save changed > what the file says now > the copy in memory.
export function keepDiskKeys({ before, after, disk }) {
  if (!disk || typeof disk !== 'object' || Array.isArray(disk)) return after;
  const changed = Object.fromEntries(Object.entries(after).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(before[k])));
  return { ...after, ...disk, ...changed };
}
