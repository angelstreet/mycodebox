# Insert (or replace) the shared project nav at the top of each harness page.
import re, sys
PAGES = {'harness-poster': ('mycodebox', 'overview'), 'done-rules': ('mycodebox', 'rules'),
         'vpt-harness': ('VirtualPyTest', 'overview'), 'vpt-rules': ('VirtualPyTest', 'rules')}
SLUG = {('mycodebox', 'overview'): 'harness-poster', ('mycodebox', 'rules'): 'done-rules',
        ('VirtualPyTest', 'overview'): 'vpt-harness', ('VirtualPyTest', 'rules'): 'vpt-rules'}
CSS = ('<style id="pnav-css">.pnav{display:flex;gap:14px;align-items:center;flex-wrap:wrap;margin:0 0 14px}'
       '.pnav select{font:inherit;padding:4px 8px;border-radius:8px;border:1px solid var(--line);background:var(--card);color:var(--ink)}'
       '.pnav a{color:inherit;font-weight:600}.pnav a[aria-current=page]{text-decoration:none;border-bottom:3px solid currentColor}</style>')
# mycodebox's rules page is served by the dashboard (public/rules.html, owner 2026-12-06: its checks turn off there); /p/done-rules/ sends there.
URL = lambda p, k: '/rules.html' if (p, k) == ('mycodebox', 'rules') else f'/p/{SLUG[(p, k)]}/'
def nav(slug):
    proj, kind = PAGES[slug]
    opts = ''.join(f'<option value="/p/{SLUG[(p, "overview")]}/"{" selected" if p == proj else ""}>{p}</option>' for p in ('mycodebox', 'VirtualPyTest'))
    links = ''.join(f'<a href="{URL(proj, k)}"{" aria-current=page" if k == kind else ""}>{k.title()}</a>' for k in ('overview', 'rules'))
    return (f'<nav class="pnav" id="pnav"><label>Harness <select id="pnav-sel">{opts}</select></label>{links}</nav>'
            '<script>document.getElementById("pnav-sel").addEventListener("change",e=>{location.href=e.target.value})</script>')
for path in sys.argv[1:]:
    slug = path.rsplit('/', 1)[-1].removesuffix('.html')
    s = open(path).read()
    s = re.sub(r'<style id="pnav-css">.*?</style>', '', s)
    s = re.sub(r'<nav class="pnav" id="pnav">.*?</nav><script>[^<]*</script>', '', s)
    s = re.sub(r'<p class="sub"><a href="/p/(done-rules|harness-poster)/"[^>]*>[^<]*</a></p>\n?', '', s)
    s = s.replace('</head>', CSS + '</head>', 1)
    s = re.sub(r'(<body>\s*(?:<main>)?)', lambda m: m.group(1) + '\n' + nav(slug) + '\n', s, count=1)
    open(path, 'w').write(s)
