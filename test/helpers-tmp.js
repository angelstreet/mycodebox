// Temp dirs for tests, tracked and removed when the importing test file ends. Untracked ones used to pile up in the
// system temp dir (codebox ran out of inodes): create dirs through tmp(), or makeTmp() with your own removal.
import { rmSync } from 'node:fs';
import { after } from 'node:test';
import { makeTmp } from '../scripts/tmp-mark.js';

const made = [];
export const tmp = (prefix, parent) => { const d = makeTmp(prefix, parent); made.push(d); return d; };
// maxRetries: an in-process server's async log append can land while the dir is removed (ENOTEMPTY, lane int-1a22864c726f2ee6d,
// 2026-11-29); rmSync retries ENOTEMPTY/EBUSY with a back-off instead of failing the whole file.
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });