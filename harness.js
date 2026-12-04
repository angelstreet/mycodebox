// The harness: the documents that say how an agent works in this repository.
//
// One home for the list, so the page (the Harness entry of the More menu) and the map (the harness node)
// cannot drift apart: both read it from here. The order is the reading order of the harness itself:
// the rules first, then the STATUS words, then the contract.

export const HARNESS_FILES = [
  { name: 'AGENTS.md', rel: 'AGENTS.md' },
  { name: 'STATUS-TABLE.md', rel: 'docs/STATUS-TABLE.md' },
  { name: 'CONTRACT.md', rel: 'docs/CONTRACT.md' },
];

export const HARNESS_ID = 'harness';
export const HARNESS_LABEL = 'Harness';
export const HARNESS_NOTE = 'AGENTS.md, the STATUS words and the contract';

// The area of the map the harness lives in. It is the concern of the "Code ownership map" table in
// docs/MAP.md, kept here so the map and the table cannot drift: the harness documents belong to the
// harness even though the "Documentation links" row also claims everything under docs/.
export const HARNESS_AREA = 'The harness';

// The documents of the harness, read from the checkout. A document that is not there is skipped, not an
// error: the harness is whatever the checkout holds. The reader is injected, so a test can read a fixture
// and the server can use the same readFile it uses everywhere else.
export async function harnessDocs(root, readFile) {
  const out = [];
  for (const f of HARNESS_FILES) {
    let text = '';
    try { text = await readFile(`${root}/${f.rel}`); } catch { continue; }   // a missing document is just not listed
    out.push({ name: f.name, rel: f.rel, text: String(text ?? '') });
  }
  return out;
}
