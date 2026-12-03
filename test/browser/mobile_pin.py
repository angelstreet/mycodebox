"""The pin action on a phone: the icon must be on the row and the tap must pin the session.

The touch branch of style.css hid the pin on every row that was not pinned yet
(`.session-list li:not(.pinned) .edit.pin{ display:none !important; }`), so a phone user could
unpin a session but never pin one (owner 2026-12-03: the pin icon was missing on the phone).

A real browser, emulating a touch device (has_touch -> `hover: none` and `pointer: coarse`),
with public/app.js, public/style.css and public/index.html as they are.
"""
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT / 'scripts'), str(Path(__file__).parent)]
import fixture_server  # noqa: E402
from fixture_server import start  # noqa: E402

SESSIONS = ['zz-alpha', 'zz-beta']
STATUS = {n: {'agent': 'claude', 'cmd': 'claude', 'state': 'idle', 'name': n} for n in SESSIONS}
fixture_server.API['/api/sessions'] = {'sessions': [{'name': n, 'cmd': 'claude'} for n in SESSIONS], 'status': STATUS}

failed = []


def check(what, cond, detail=''):
    if cond:
        print('pass', what)
    else:
        failed.append(what)
        print('FAIL', what, re.sub(r'\s+', ' ', str(detail))[:400])


from playwright.sync_api import sync_playwright  # noqa: E402

server, url = start()
try:
    with sync_playwright() as p:
        browser = p.chromium.launch()
        try:
            # has_touch makes Chromium answer `hover: none` and `pointer: coarse`: the phone branch
            ctx = browser.new_context(viewport={'width': 390, 'height': 844}, has_touch=True,
                                      is_mobile=True, service_workers='block', ignore_https_errors=True)
            ctx.route_web_socket('**/ws/**', lambda ws: None)   # no live status here
            page = ctx.new_page()
            errors = []
            page.on('pageerror', lambda e: errors.append(str(e)))
            page.goto(url, wait_until='domcontentloaded')

            row = page.locator('.session-list li[data-session="zz-alpha"]')
            row.wait_for(state='visible', timeout=30000)
            page.wait_for_timeout(500)

            # the phone opens on the Sessions drawer: the rows are the home screen
            check('the touch branch is the one in force (hover: none)',
                  page.evaluate("() => matchMedia('(hover: none)').matches"),
                  'the emulation did not reach the touch branch')
            check('the touch branch is the one in force (pointer: coarse)',
                  page.evaluate("() => matchMedia('(pointer: coarse)').matches"))

            pin = row.locator('.edit.pin')
            check('the row carries a pin button', pin.count() == 1, pin.count())
            check('the pin button is visible on the phone', pin.is_visible(), pin.evaluate('(e) => e.outerHTML'))
            style = pin.evaluate("""(e) => {
                const s = getComputedStyle(e);
                const r = e.getBoundingClientRect();
                return {display: s.display, visibility: s.visibility, opacity: s.opacity, w: r.width, h: r.height, svg: !!e.querySelector('svg')};
            }""")
            check('the pin button is drawn (display, visible, opaque, with room, with the icon)',
                  style['display'] != 'none' and style['visibility'] == 'visible'
                  and float(style['opacity']) == 1.0 and style['w'] > 0 and style['h'] > 0 and style['svg'],
                  style)

            # the tap pins the session
            pin.click(timeout=10000)
            page.wait_for_timeout(1200)
            pinned = page.evaluate("() => { const l = JSON.parse(localStorage.getItem('ghosty.layout') || '{}'); return l.pins || []; }")
            check('the tap pins the session', 'zz-alpha' in pinned, pinned)
            cls = page.locator('.session-list li[data-session="zz-alpha"]').get_attribute('class') or ''
            check('the pinned row is marked as pinned', 'pinned' in cls, cls)
            check('the layout was saved to the server',
                  any(s.startswith('PUT /api/layout') for s in server.seen), server.seen[-5:])
            check('no page error', not errors, errors)
            page.screenshot(path='/tmp/ghosty-mobile-pin.png', full_page=False)
            print('screenshot /tmp/ghosty-mobile-pin.png')
        finally:
            browser.close()
finally:
    server.shutdown()

sys.exit(1 if failed else 0)
