// A file attached in codebox is a path here, which a cloud VM cannot read. The Claude program sends text only to a cloud session,
// so a text file goes inside the message; a picture is shrunk (ImageMagick) and goes in as base64; another binary is refused with the reason.
// A Claude cloud session has the message in its own transcript on the VM, so one short command cuts the picture out of it: the agent
// never retypes the data (owner 2026-12-17: told to write 8 KB of base64 into a file itself, it skipped that and asked for the picture again).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, extname, join } from 'node:path';
import { FILE_TYPES } from './files-route.js';

export const CLOUD_PICTURE_MAX = 24_000;  // base64 per picture: a 1600 px screenshot stays readable; it also costs the session's context, so not more
export const CODEX_PICTURE_MAX = 8_000;   // Codex Cloud has no Claude transcript: it writes the block into a file itself (25 KB was refused, 2026-12-01)
export const CLOUD_ATTACH_MAX = 60_000;   // bytes over all files: cloud-start passes the first message as one argument
const MENTION = /(^|\s)(@?(\/(?!\/)[^\s@]*?\/\.ghosty\/(?:uploads|inputs)\/[^\s]+))/g;
const PICTURE = /\.(png|jpe?g|gif|webp|heic|bmp)$/i;
const DECODED = /^\/tmp\/([A-Za-z0-9._-]+)\.webp$/;   // where the command in the message writes the picture on the VM
const stemOf = (name) => name.replace(/[^A-Za-z0-9._-]/g, '_').replace(/\.[^.]*$/, '');
const uploadRoots = (home) => ['uploads', 'inputs'].map((d) => join(home, '.ghosty', d));

// The reader shows that VM path as a picture, and the session never shared it: the original upload is here, so serve it
// instead of asking the session to send it. -> { file, path, type, size } | null
export function attachedPicture(path, { home = homedir() } = {}) {
  const stem = DECODED.exec(String(path))?.[1];
  if (!stem) return null;
  for (const root of uploadRoots(home)) {
    try {
      for (const name of readdirSync(root)) {
        const type = FILE_TYPES[extname(name).toLowerCase()];
        if (!type || !PICTURE.test(name) || stemOf(name) !== stem) continue;
        const file = realpathSync(join(root, name)), st = statSync(file);
        if (dirname(file) === realpathSync(root) && st.isFile()) return { file, path, type, size: st.size };
      }
    } catch { /* no such folder */ }
  }
  return null;
}

const WEBP_STEPS = [[1600, 50], [1600, 35], [1280, 35], [1000, 35], [800, 30], [640, 30], [480, 30], [320, 30], [200, 30]];
const JPEG_STEPS = [[800, 50], [640, 45], [480, 40], [400, 35], [320, 35], [260, 30], [200, 30]];
// Shrink a picture until its base64 fits `room` bytes: [longest side, quality] steps, best first. -> base64 string | null
function shrinkPicture(real, room, format, steps) {
  for (const [side, q] of steps) {
    let out;
    try {
      out = execFileSync('convert', [`${real}[0]`, '-auto-orient', '-background', 'white', '-flatten', '-resize', `${side}x${side}>`, '-strip', '-quality', String(q), `${format}:-`], { maxBuffer: 8 << 20, timeout: 20_000, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch { return null; }
    const b64 = out.toString('base64');
    if (b64.length <= room) return b64;
  }
  return null;
}

// The line that holds the picture is `PICTURE_<id>:<base64>`. The command holds the same words but never 60 base64 characters after them,
// so it cannot match itself in the transcript.
function transcriptBlock(name, stem, b64) {
  const key = `PICTURE_${createHash('sha256').update(b64).digest('hex').slice(0, 10)}`, out = `/tmp/${stem}.webp`;
  return { block: `----- attached picture: ${name} (data for the command above, nothing to retype) -----\n${key}:${b64}\n----- end of ${name} -----`,
    save: `grep -rhoE '${key}:[A-Za-z0-9+/=]{60,}' "\${CLAUDE_CONFIG_DIR:-$HOME/.claude}/projects" | head -n 1 | cut -d: -f2 | base64 -d > ${out}`, out };
}
const retypeBlock = (name, stem, b64) => {
  const jpg = `/tmp/${stem}.jpg`;
  return `----- attached picture: ${name} (shrunk to a JPEG, base64) -----\nSave this block to ${jpg} with: base64 -d > ${jpg} <<'EOF_PICTURE'\n${b64.replace(/(.{76})/g, '$1\n').replace(/\n$/, '')}\nEOF_PICTURE\nthen open ${jpg} with your Read tool (it shows images) and look at it. Do not judge the base64 by eye (flat areas make long runs of the same letters, that is normal): decode it and open the file.\n----- end of ${name} -----`;
};

// transcript: the session is Claude's (it can read the message back from its transcript); false = Codex Cloud.
// -> { ok: true, text, files } | { ok: false, error }
export function inlineAttachments(text, { home = homedir(), transcript = true } = {}) {
  const pictureMax = transcript ? CLOUD_PICTURE_MAX : CODEX_PICTURE_MAX;
  const roots = uploadRoots(home);
  const found = new Map();   // path -> name
  let left = CLOUD_ATTACH_MAX;
  const blocks = [], saves = [];
  let pictures = new Set([...String(text).matchAll(MENTION)].map((m) => m[3]).filter((p) => PICTURE.test(p))).size;   // still to place: they share the room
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
        const b64 = shrinkPicture(real, Math.min(Math.floor(left / pictures--) - 600, pictureMax), ...(transcript ? ['webp', WEBP_STEPS] : ['jpeg', JPEG_STEPS]));
        if (!b64) return { ok: false, error: `${name}: too large for a cloud message even shrunk to ${pictureMax / 1000} KB (${CLOUD_ATTACH_MAX / 1000} KB over all files). Use a simpler picture or fewer files` };
        left -= b64.length + 600;
        found.set(path, name);
        const stem = stemOf(name);
        if (transcript) { const p = transcriptBlock(name, stem, b64); saves.push(p); blocks.push(p.block); }
        else blocks.push(retypeBlock(name, stem, b64));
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
  // Before the data, so it is read first.
  const how = saves.length ? `\n\nThe attached picture${saves.length > 1 ? 's are' : ' is'} in this message. Before anything else, run this (it reads the data from this session's own transcript), then open ${saves.map((p) => p.out).join(' and ')} with your Read tool, which shows images:\n${saves.map((p) => p.save).join('\n')}\nDo not ask for the picture again unless this command fails; then say what it printed.` : '';
  return { ok: true, text: `${said}${how}\n\n${blocks.join('\n\n')}`, files: found.size };
}
