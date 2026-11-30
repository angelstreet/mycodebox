// cbsession asks this about the prompt file it wrote: prints the warning for a "Done when" line that bundles several numbered parts, else nothing.
import { readFileSync } from 'node:fs';
import { taskLinesOf, bundleWarning } from '../goal-check.js';

const warning = bundleWarning(taskLinesOf(readFileSync(process.argv[2], 'utf8')));
if (warning) console.log(warning);
