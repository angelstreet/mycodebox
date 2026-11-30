// manager.json is also edited while the server runs (hand edits, scripts), but manager.js keeps the
// copy it read at start. A settings save therefore writes: what this save changed > what the file says now > the copy in memory.
export function keepDiskKeys({ before, after, disk }) {
  if (!disk || typeof disk !== 'object' || Array.isArray(disk)) return after;
  const changed = Object.fromEntries(Object.entries(after).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(before[k])));
  return { ...after, ...disk, ...changed };
}
