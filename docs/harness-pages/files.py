#!/usr/bin/env python3
"""Put the rule files into a rules page, for its "Read the file" panel (owner 2026-12-06: "on click a right panel that shows the file").
  python3 docs/harness-pages/files.py <page.html> <out.html> [repo]
Every *.js path named in a card's file: field is read from the repo (default: this checkout) and split into its comment runs
(shown as text: they hold the rule and why) and its code runs (folded). The result replaces the `const FILES = {};` line.
Publish <out.html>, not the source: the source page stays small and the code comes fresh from the checkout each time."""
import json, re, sys
from pathlib import Path

src, out = Path(sys.argv[1]), Path(sys.argv[2])
repo = Path(sys.argv[3]) if len(sys.argv) > 3 else Path(__file__).resolve().parents[2]
html = src.read_text()
names = sorted({n for f in re.findall(r"file:'([^']*)'", html) for n in re.findall(r"[\w./-]+\.js", f)})

def runs(text):
    segs, kind, buf, start, in_block = [], None, [], 1, False
    for i, line in enumerate(text.split('\n'), 1):
        s = line.strip()
        is_c = in_block or s.startswith('//') or s.startswith('/*') or s.startswith('*')
        if s.startswith('/*') and '*/' not in s: in_block = True
        elif in_block and '*/' in s: in_block = False
        k = 'c' if is_c else 'x'
        if not s and kind: k = kind           # a blank line stays with the run it is in
        if k != kind:
            if buf: segs.append([kind, start, '\n'.join(buf)])
            kind, buf, start = k, [], i
        buf.append(re.sub(r'^\s*(//+ ?|/\*+ ?|\*/|\* ?)', '', line).rstrip() if k == 'c' else line)
    if buf: segs.append([kind, start, '\n'.join(buf)])
    return segs

files = {}
for n in names:
    p = repo / n
    if p.is_file(): files[n] = runs(p.read_text())
    else: print(f'files.py: {n} not found in {repo}', file=sys.stderr)
data = json.dumps(files, ensure_ascii=False).replace('</', '<\\/')
assert 'const FILES = {};' in html, 'the page has no `const FILES = {};` line'
out.write_text(html.replace('const FILES = {};', f'const FILES = {data};', 1))
print(f'{out}: {len(files)} files, {out.stat().st_size // 1024} KB')
