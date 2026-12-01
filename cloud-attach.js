// A file attached in codebox is a path here, which a cloud VM cannot read. The Claude program sends text only to a cloud session,
// so a text file goes inside the message; a picture is shrunk (ImageMagick) to a small JPEG and goes in as a base64 block the cloud
// session decodes and reads (owner 2026-12-01); another binary is refused with the reason.
import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';

export const CLOUD_PICTURE_MAX = 8_000;   // base64 per picture: the cloud session has to write the block into a file itself (25 KB it refused to retype, 2026-12-01)
export const CLOUD_ATTACH_MAX = 60_000;   // bytes over all files: cloud-start passes the first message as one argument
const MENTION = /(^|\s)(@?(\/(?!\/)[^\s@]*?\/\.ghosty\/(?:uploads|inputs)\/[^\s]+))/g;
const PICTURE = /\.(png|jpe?g|gif|webp|heic|bmp)$/i;

// Shrink a picture until its base64 fits `room` bytes: longest side 800 px down to 200, quality 50 down to 30. -> base64 string | null
function shrinkPicture(real, room) {
  for (const [side, q] of [[800, 50], [640, 45], [480, 40], [400, 35], [320, 35], [260, 30], [200, 30]]) {
    let out;
    try {
      out = execFileSync('convert', [`${real}[0]`, '-auto-orient', '-background', 'white', '-flatten', '-resize', `${side}x${side}>`, '-strip', '-quality', String(q), 'jpeg:-'], { maxBuffer: 8 << 20, timeout: 20_000, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch { return null; }
    const b64 = out.toString('base64');
    if (b64.length <= room) return b64;
  }
  return null;
}

// -> { ok: true, text, files } | { ok: false, error }
export function inlineAttachments(text, { home = homedir() } = {}) {
  const roots = ['uploads', 'inputs'].map((d) => join(home, '.ghosty', d));
  const found = new Map();   // path -> name
  let left = CLOUD_ATTACH_MAX;
  const blocks = [];
  for (const m of String(text).matchAll(MENTION)) {
    const path = m[3];
    if (found.has(path)) continue;
    const name = basename(path);
    const picture = PICTURE.test(name);
    let body;
    try {
      // only a file that really sits in an upload folder: this server has no login, and what it reads here leaves codebox
      const real = realpathSync(path);
      if (!roots.includes(dirname(path)) || !roots.some((r) => { try { return dirname(real) === realpathSync(r); } catch { return false; } }) || !statSync(real).isFile()) throw new Error('outside');
      if (!picture && statSync(real).size > left) return { ok: false, error: `${name}: too large for a cloud message (${CLOUD_ATTACH_MAX / 1000} KB over all files)` };
      if (picture) {
        const b64 = shrinkPicture(real, Math.min(left - 400, CLOUD_PICTURE_MAX));
        if (!b64) return { ok: false, error: `${name}: too large for a cloud message even shrunk to ${CLOUD_PICTURE_MAX / 1000} KB (the cloud session writes the picture out itself; ${CLOUD_ATTACH_MAX / 1000} KB over all files). Use a simpler picture or fewer files` };
        left -= b64.length + 400;
        found.set(path, name);
        const jpg = `/tmp/${name.replace(/[^A-Za-z0-9._-]/g, '_').replace(/\.[^.]*$/, '')}.jpg`;
        blocks.push(`----- attached picture: ${name} (shrunk to a JPEG, base64) -----\nSave this block to ${jpg} with: base64 -d > ${jpg} <<'EOF_PICTURE'\n${b64.replace(/(.{76})/g, '$1\n').replace(/\n$/, '')}\nEOF_PICTURE\nthen open ${jpg} with your Read tool (it shows images) and look at it. Do not judge the base64 by eye (flat areas make long runs of the same letters, that is normal): decode it and open the file.\n----- end of ${name} -----`);
        continue;
      }
      body = readFileSync(real);
    } catch { return { ok: false, error: `${name}: only a file attached here can be sent to a cloud session` }; }
    left -= body.length;
    let s;
    try { s = new TextDecoder('utf-8', { fatal: true }).decode(body); } catch { s = null; }
    if (s === null || s.includes('\0')) return { ok: false, error: `${name}: only text files can be sent to a cloud session` };
    found.set(path, name);
    blocks.push(`----- attached file: ${name} -----\n${s.replace(/\n$/, '')}\n----- end of ${name} -----`);
  }
  if (!found.size) return { ok: true, text, files: 0 };
  const said = String(text).replace(MENTION, (all, gap, whole, path) => `${gap}[attached ${PICTURE.test(found.get(path)) ? "picture" : "file"}: ${found.get(path)}]`);
  return { ok: true, text: `${said}\n\n${blocks.join('\n\n')}`, files: found.size };
}
