// The web app's version, bumped on every release (owner suggestion 2026-12-18, approved by Opus: "Bump the package.json
// version on each release so the number on the web actually changes"). The web corner reads /api/health.version, which
// server.js reads from package.json; a release is a merge the integration lane deploys to the live service (self deploy,
// not docs-only). The lane writes the bumped files and commits them on top of the tested merge (integration-lane.js).
//
// Pure helpers here, so tests need no git or lane.

export const VERSION_RE = /^(\d+)\.(\d+)\.(\d+)$/;

// "0.1.0" -> "0.1.1" (patch; minor/major reset the lower parts). null when the version is not x.y.z.
export function nextVersion(version, level = 'patch') {
  const m = VERSION_RE.exec(String(version ?? '').trim());
  if (!m) return null;
  let [major, minor, patch] = m.slice(1).map(Number);
  if (level === 'major') { major++; minor = 0; patch = 0; }
  else if (level === 'minor') { minor++; patch = 0; }
  else if (level === 'patch') patch++;
  else return null;
  return `${major}.${minor}.${patch}`;
}

// The new package.json text (and package-lock.json when one is given) for one release. -> { version, files } or null when
// package.json has no x.y.z version (a fixture or another repo: nothing to bump).
export function bumpManifests(pkgText, lockText = null, level = 'patch') {
  let pkg;
  try { pkg = JSON.parse(pkgText); } catch { return null; }
  const version = nextVersion(pkg?.version, level);
  if (!version) return null;
  pkg.version = version;
  const files = { 'package.json': JSON.stringify(pkg, null, 2) + '\n' };
  if (lockText) {
    try {
      const lock = JSON.parse(lockText);
      if (lock && typeof lock === 'object') {
        if (Object.hasOwn(lock, 'version')) lock.version = version;
        const root = lock.packages?.[''];
        if (root && typeof root === 'object' && Object.hasOwn(root, 'version')) root.version = version;
        files['package-lock.json'] = JSON.stringify(lock, null, 2) + '\n';
      }
    } catch { /* an unreadable lockfile is not overwritten: package.json alone moves the version */ }
  }
  return { version, files };
}
