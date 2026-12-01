// A file attached in codebox is a path here, which a cloud VM cannot read. The Claude program sends text only to a cloud session,
// so a text file goes inside the message; a picture or other binary is refused with the reason.
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';

export const CLOUD_ATTACH_MAX = 60_000;   // bytes over all files: cloud-start passes the first message as one argument
const MENTION = /(^|\s)(@?(\/(?!\/)[^\s@]*?\/\.ghosty\/(?:uploads|inputs)\/[^\s]+))/g;
const PICTURE = /\.(png|jpe?g|gif|webp|heic|bmp)$/i;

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
    if (PICTURE.test(name)) return { ok: false, error: `${name}: a picture cannot be sent to a cloud session (Claude's send command takes text only). Remove it, or use a local session` };
    let body;
    try {
      // only a file that really sits in an upload folder: this server has no login, and what it reads here leaves codebox
      const real = realpathSync(path);
      if (!roots.includes(dirname(path)) || !roots.some((r) => { try { return dirname(real) === realpathSync(r); } catch { return false; } }) || !statSync(real).isFile()) throw new Error('outside');
      if (statSync(real).size > left) return { ok: false, error: `${name}: too large for a cloud message (${CLOUD_ATTACH_MAX / 1000} KB over all files)` };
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
  const said = String(text).replace(MENTION, (all, gap, whole, path) => `${gap}[attached file: ${found.get(path)}]`);
  return { ok: true, text: `${said}\n\n${blocks.join('\n\n')}`, files: found.size };
}
