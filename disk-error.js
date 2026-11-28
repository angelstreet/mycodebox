// A write that failed because the disk is full (owner 2026-11-28: sending an image only said "failed · retry"): say so, with what is free.
import { statfs } from 'node:fs/promises';

export const DISK_FULL = 'disk_full';   // the reason code in the API answer
const CODES = new Set(['ENOSPC', 'EDQUOT']);

// A child process (tmux, git) reports it only in its text.
export const isDiskFull = (err) => CODES.has(err?.code) || /\bENOSPC\b|\bEDQUOT\b|no space left on device|disk quota exceeded/i.test(`${err?.message || ''} ${err?.stderr || ''}`);

export async function diskFullMessage(path, statfsImpl = statfs) {
  let free = '';
  try { const s = await statfsImpl(path); free = ` (${(s.bavail * s.bsize / 2 ** 30).toFixed(1)} GB free)`; } catch { /* no reading: say it without the number */ }
  return `codebox disk full${free}: free some space, then send again`;
}

// -> { status, body } for a failed send / upload.
export async function failureOf(err, path, statfsImpl) {
  if (isDiskFull(err)) return { status: 507, body: { ok: false, reason: DISK_FULL, error: await diskFullMessage(path, statfsImpl) } };
  return { status: err?.status || 500, body: { ok: false, error: String(err?.message || err) } };
}
