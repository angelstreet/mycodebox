// A file attached in codebox is a path here, which a cloud VM cannot read. The Claude program sends text only to a cloud session,
// so a text file goes inside the message; a picture is shrunk (ImageMagick) and goes in as base64; a PDF goes in as its text
// plus pictures of the pages that fit (poppler-utils); another binary is refused with the reason.
// A Claude cloud session has the message in its own transcript on the VM, so one short command cuts the picture out of it: the agent
// never retypes the data (owner 2026-12-17: told to write 8 KB of base64 into a file itself, it skipped that and asked for the picture again).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';

export const CLOUD_PICTURE_MAX = 24_000;  // base64 per picture: a 1600 px screenshot stays readable; it also costs the session's context, so not more
export const CODEX_PICTURE_MAX = 8_000;   // Codex Cloud has no Claude transcript: it writes the block into a file itself (25 KB was refused, 2026-12-01)
export const CLOUD_ATTACH_MAX = 60_000;   // bytes over all files: cloud-start passes the first message as one argument
const MENTION = /(^|\s)(@?(\/(?!\/)[^\s@]*?\/\.ghosty\/(?:uploads|inputs)\/[^\s]+))/g;
const PICTURE = /\.(png|jpe?g|gif|webp|heic|bmp)$/i;

const PDF = /\.pdf$/i;
const PDF_PICTURES = 8;   // pages drawn at most: each takes a moment of the server's time
const PDF_SIDE = 1000;    // px, longest side: a printed page is still readable in black and white (about 13 KB); smaller is not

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

const tool = (cmd, args, input) => execFileSync(cmd, args, { input, maxBuffer: 64 << 20, timeout: 20_000, stdio: ['pipe', 'pipe', 'ignore'] });
// One page as base64 WebP: in colour when that fits, else in black and white (a full page of text is 80 KB in colour). -> string | null
function pagePicture(real, page, room) {
  try {
    const png = tool('pdftoppm', ['-png', '-scale-to', String(PDF_SIDE), '-f', String(page), '-l', String(page), real]);
    for (const how of [['-quality', '35'], ['-colorspace', 'Gray', '-threshold', '65%', '-define', 'webp:lossless=true']]) {
      const b64 = tool('convert', ['png:-', '-strip', ...how, 'webp:-'], png).toString('base64');
      if (b64.length <= room) return b64;
    }
  } catch { /* a page that cannot be drawn is named as left out */ }
  return null;
}
const pageList = (ns) => ns.map((n, i) => (ns[i - 1] === n - 1 && ns[i + 1] === n + 1 ? '' : ns[i - 1] === n - 1 ? `-${n}` : `${i ? ', ' : ''}${n}`)).join('');
// The text of each page first (exact, and small), then pictures in the room left: pages without text (a scan) before the others.
// -> { block, pictures: [{ page, b64 }], used } | { error }
function pdfParts(real, name, room, withPictures) {
  let pages, texts;
  try {
    pages = Number(/^Pages:\s+(\d+)/m.exec(tool('pdfinfo', [real]).toString())?.[1]);
    texts = tool('pdftotext', ['-layout', '-enc', 'UTF-8', real, '-']).toString().split('\f').slice(0, pages).map((s) => s.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '').replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim());
  } catch (e) {
    return { error: e.code === 'ENOENT' ? `${name}: codebox cannot read PDFs, poppler-utils is not installed` : `${name}: this PDF cannot be read (damaged, or protected by a password)` };
  }
  let used = 600;   // the lines around it
  const all = Array.from({ length: pages }, (_, i) => i + 1), sent = [], pictures = [];
  let body = '';
  for (const n of all) {
    if (!texts[n - 1]) continue;
    const part = `[page ${n}]\n${texts[n - 1]}\n`, size = Buffer.byteLength(part);
    if (used + size > room) break;
    used += size; body += part; sent.push(n);
  }
  if (withPictures) for (const n of [...all.filter((p) => !texts[p - 1]), ...all.filter((p) => texts[p - 1])].slice(0, PDF_PICTURES)) {
    const b64 = pagePicture(real, n, Math.min(room - used - 600, CLOUD_PICTURE_MAX));
    if (!b64) continue;
    used += b64.length + 600; pictures.push({ page: n, b64 });
  }
  const drawn = pictures.map((p) => p.page).sort((a, b) => a - b), lost = all.filter((n) => !sent.includes(n) && !drawn.includes(n));
  if (!sent.length && !drawn.length) return { error: withPictures ? `${name}: too large for a cloud message, not one page fits (${CLOUD_ATTACH_MAX / 1000} KB over all files)` : `${name}: no text that fits a Codex Cloud message (a scan has none, and its pages are too large as pictures)` };
  const facts = [`${pages} page${pages > 1 ? 's' : ''}`, sent.length ? `text of page ${pageList(sent)} below` : 'no text in it (a scan)', drawn.length ? `picture of page ${pageList(drawn)}` : 'no pictures',
    ...(lost.length ? [`NOT SENT: page ${pageList(lost)}. Tell the user which pages you did not get`] : [])];
  return { used, pictures, block: `----- attached PDF: ${name} (${facts.join('; ')}) -----\n${body}----- end of ${name} -----` };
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
  const roots = ['uploads', 'inputs'].map((d) => join(home, '.ghosty', d));
  const found = new Map();   // path -> name
  let left = CLOUD_ATTACH_MAX;
  let files = new Set([...String(text).matchAll(MENTION)].map((m) => m[3])).size;   // still to place: a PDF takes its share of the room, not all
  const blocks = [], saves = [];
  let pictures = new Set([...String(text).matchAll(MENTION)].map((m) => m[3]).filter((p) => PICTURE.test(p))).size;   // still to place: they share the room
  for (const m of String(text).matchAll(MENTION)) {
    const path = m[3];
    if (found.has(path)) continue;
    const name = basename(path);
    const picture = PICTURE.test(name), pdf = PDF.test(name), share = Math.floor(left / files--);
    let body;
    try {
      // only a file that really sits in an upload folder: this server has no login, and what it reads here leaves codebox
      const real = realpathSync(path);
      if (!roots.includes(dirname(path)) || !roots.some((r) => { try { return dirname(real) === realpathSync(r); } catch { return false; } }) || !statSync(real).isFile()) throw new Error('outside');
      if (!picture && !pdf && statSync(real).size > left) return { ok: false, error: `${name}: too large for a cloud message (${CLOUD_ATTACH_MAX / 1000} KB over all files)` };
      if (pdf) {
        const p = pdfParts(real, name, share, transcript);
        if (p.error) return { ok: false, error: p.error };
        left -= p.used;
        found.set(path, name);
        blocks.push(p.block);
        for (const { page, b64 } of p.pictures) {
          const t = transcriptBlock(`${name} page ${page}`, `${name.replace(/[^A-Za-z0-9._-]/g, '_').replace(/\.[^.]*$/, '')}-p${page}`, b64);
          saves.push(t); blocks.push(t.block);
        }
        continue;
      }
      if (picture) {
        const b64 = shrinkPicture(real, Math.min(Math.floor(left / pictures--) - 600, pictureMax), ...(transcript ? ['webp', WEBP_STEPS] : ['jpeg', JPEG_STEPS]));
        if (!b64) return { ok: false, error: `${name}: too large for a cloud message even shrunk to ${pictureMax / 1000} KB (${CLOUD_ATTACH_MAX / 1000} KB over all files). Use a simpler picture or fewer files` };
        left -= b64.length + 600;
        found.set(path, name);
        const stem = name.replace(/[^A-Za-z0-9._-]/g, '_').replace(/\.[^.]*$/, '');
        if (transcript) { const p = transcriptBlock(name, stem, b64); saves.push(p); blocks.push(p.block); }
        else blocks.push(retypeBlock(name, stem, b64));
        continue;
      }
      body = readFileSync(real);
    } catch { return { ok: false, error: `${name}: only a file attached here can be sent to a cloud session` }; }
    left -= body.length;
    let s;
    try { s = new TextDecoder('utf-8', { fatal: true }).decode(body); } catch { s = null; }
    if (s === null || s.includes('\0')) return { ok: false, error: `${name}: only text files, pictures and PDFs can be sent to a cloud session` };
    found.set(path, name);
    blocks.push(`----- attached file: ${name} -----\n${s.replace(/\n$/, '')}\n----- end of ${name} -----`);
  }
  if (!found.size) return { ok: true, text, files: 0 };
  const said = String(text).replace(MENTION, (all, gap, whole, path) => `${gap}[attached ${PICTURE.test(found.get(path)) ? "picture" : PDF.test(found.get(path)) ? "PDF" : "file"}: ${found.get(path)}]`);
  // Before the data, so it is read first.
  const how = saves.length ? `\n\nThe attached picture${saves.length > 1 ? 's are' : ' is'} in this message. Before anything else, run this (it reads the data from this session's own transcript), then open ${saves.map((p) => p.out).join(' and ')} with your Read tool, which shows images:\n${saves.map((p) => p.save).join('\n')}\nDo not ask for the picture again unless this command fails; then say what it printed.` : '';
  return { ok: true, text: `${said}${how}\n\n${blocks.join('\n\n')}`, files: found.size };
}
