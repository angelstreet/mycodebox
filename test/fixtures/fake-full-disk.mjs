// node --import: while $FULL_DISK_FLAG exists every file write fails like on a full disk.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';

const full = () => fs.existsSync(process.env.FULL_DISK_FLAG);
const fail = () => Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
for (const n of ['writeFileSync', 'appendFileSync']) { const real = fs[n]; fs[n] = (...a) => { if (full()) throw fail(); return real(...a); }; }
for (const n of ['writeFile', 'appendFile']) { const real = fsp[n]; fsp[n] = async (...a) => { if (full()) throw fail(); return real(...a); }; }
syncBuiltinESMExports();
