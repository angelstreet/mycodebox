// The Android app the dashboard serves (public/codebox.apk, not tracked): its package and version, read from the APK itself,
// so a newly built file is offered as an update with no second place to edit (owner 2026-12-16).
import { readFile, stat } from 'node:fs/promises';
import { inflateRawSync } from 'node:zlib';

// One entry of a zip, through its central directory. -> Buffer | null
export function zipEntry(zip, name) {
  let end = zip.length - 22;
  while (end >= 0 && zip.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0) return null;
  let at = zip.readUInt32LE(end + 16);
  for (let n = zip.readUInt16LE(end + 10); n > 0; n--) {
    if (zip.readUInt32LE(at) !== 0x02014b50) return null;
    const nameLen = zip.readUInt16LE(at + 28);
    if (zip.toString('utf8', at + 46, at + 46 + nameLen) === name) {
      const local = zip.readUInt32LE(at + 42);
      const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
      const data = zip.subarray(start, start + zip.readUInt32LE(at + 20));
      return zip.readUInt16LE(at + 10) === 0 ? data : inflateRawSync(data);
    }
    at += 46 + nameLen + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  return null;
}

function stringPool(b, at) {
  const count = b.readUInt32LE(at + 8), utf8 = !!(b.readUInt32LE(at + 16) & 0x100), base = at + b.readUInt32LE(at + 20);
  return (i) => {
    if (i >= count) return null;
    let p = base + b.readUInt32LE(at + 28 + i * 4);
    if (utf8) {
      p += b[p] & 0x80 ? 2 : 1;   // length in characters, not needed
      const long = b[p] & 0x80, len = long ? ((b[p] & 0x7f) << 8) | b[p + 1] : b[p];
      p += long ? 2 : 1;
      return b.toString('utf8', p, p + len);
    }
    const len = b.readUInt16LE(p);   // UTF-16; a string over 32767 characters does not occur in the attributes read here
    return b.toString('utf16le', p + 2, p + 2 + len * 2);
  };
}

// The attributes of the first element (<manifest>) of a binary AndroidManifest.xml. -> { package, version, versionCode } | null
export function manifestVersion(b) {
  let str = null;
  for (let at = b.readUInt16LE(2); at + 8 <= b.length;) {
    const type = b.readUInt16LE(at), size = b.readUInt32LE(at + 4);
    if (size < 8) return null;
    if (type === 0x0001) str = stringPool(b, at);
    if (type === 0x0102 && str) {
      const ext = at + b.readUInt16LE(at + 2);
      const first = ext + b.readUInt16LE(ext + 8), step = b.readUInt16LE(ext + 10), attrs = {};
      for (let i = 0; i < b.readUInt16LE(ext + 12); i++) {
        const a = first + i * step, data = b.readUInt32LE(a + 16);
        attrs[str(b.readUInt32LE(a + 4))] = b[a + 15] === 0x03 ? str(data) : data;   // 0x03 = string
      }
      if (typeof attrs.package !== 'string') return null;
      return { package: attrs.package, version: String(attrs.versionName ?? attrs.versionCode ?? ''), versionCode: Number(attrs.versionCode) || 0 };
    }
    at += size;
  }
  return null;
}

// -> async () => { package, version, versionCode } | null (no APK, or not readable); parsed once per version of the file
export function apkReader(file) {
  let key = '', info = null;
  return async () => {
    let st;
    try { st = await stat(file); } catch { return null; }
    const k = `${st.mtimeMs}|${st.size}`;
    if (k !== key) {
      let next = null;
      try { const xml = zipEntry(await readFile(file), 'AndroidManifest.xml'); next = xml && manifestVersion(xml); }
      catch (e) { console.warn(`[android] ${file} is not a readable APK: ${e.message}`); }
      info = next; key = k;
    }
    return info;
  };
}

// The web manifest with the app named in it: Chrome tells the page the installed version only for an app listed here.
export function withRelatedApp(manifest, pkg) {
  return pkg ? { ...manifest, prefer_related_applications: false, related_applications: [{ platform: 'play', id: pkg }] } : manifest;
}
