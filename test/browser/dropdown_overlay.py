"""Every list opens as an overlay under its field (owner 2026-12-03): the New session project list no longer pushes the fields down,
and the filters of the usage and history views are the shared dropdown (a button with a panel under it) whose pick fires the page's own
change handler. A real browser, public/ as it is."""
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT / 'scripts'), str(Path(__file__).parent)]
import fixture_server  # noqa: E402
from fixture_server import start  # noqa: E402

fixture_server.API['/api/dirs'] = {'dirs': [
    {'path': '/home/x/alpha', 'name': 'alpha', 'branch': 'main', 'git': True},
    {'path': '/home/x/beta', 'name': 'beta', 'branch': 'main', 'git': True}]}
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
            ctx = browser.new_context(viewport={'width': 390, 'height': 844}, service_workers='block')
            ctx.route_web_socket('**/ws/**', lambda ws: None)
            page = ctx.new_page()
            errors = []
            page.on('pageerror', lambda e: errors.append(str(e)))
            page.goto(url, wait_until='domcontentloaded')
            page.locator('#topNewBtn').wait_for(state='visible', timeout=30000)

            # --- the New session project list: an overlay under the field, not an inline list
            page.evaluate("document.querySelector('#topNewBtn').click()")   # the side panel covers the button at phone width
            page.locator('#nsProj').wait_for(state='visible', timeout=10000)
            before = page.locator('#nsName').bounding_box()['y']
            page.locator('#nsProj').click()
            page.locator('#nsPanel .uci').first.wait_for(state='visible', timeout=10000)
            after = page.locator('#nsName').bounding_box()['y']
            check('the project list does not push the fields down', abs(after - before) < 1, (before, after))
            pb, bb = page.locator('#nsPanel').bounding_box(), page.locator('#nsProj').bounding_box()
            check('the project list opens under the field', pb['y'] >= bb['y'] + bb['height'], (pb, bb))
            top = page.evaluate("() => { const r = document.querySelector('#nsPanel .uci').getBoundingClientRect(); const e = document.elementFromPoint(r.x + 10, r.y + 10); return !!e.closest('#nsPanel'); }")
            check('the project list is on top (not clipped or covered)', top)
            page.screenshot(path='/tmp/ghosty-dropdown-ns.png')
            page.locator('#nsPanel .uci').first.click()
            check('a pick closes the list', page.locator('#nsPanel').is_hidden())

            # --- a filter select is a dropdown that opens downwards and fires the page's own change
            page.evaluate("document.querySelector('#historyBtn').click()")
            page.locator('.hs-filters select[data-hs-f="provider"]').wait_for(state='attached', timeout=10000)
            page.wait_for_timeout(300)
            hidden = page.evaluate("() => { const s = document.querySelector('.hs-filters select[data-hs-f=\"provider\"]'); return getComputedStyle(s).display === 'none'; }")
            check('the native select is hidden', hidden)
            combo = page.locator('.hs-filters .ddcombo').first
            check('the filter has a dropdown button', combo.count() > 0)
            combo.locator('.ddb').click()
            page.locator('.ddpanel .ddrow').first.wait_for(state='visible', timeout=10000)
            cb = combo.locator('.ddb').bounding_box()
            dp = page.locator('.ddpanel').first.bounding_box()
            check('the filter list opens downwards', dp['y'] >= cb['y'] + cb['height'] - 1, (cb, dp))
            page.locator('.ddpanel .ddrow').nth(1).click()
            check('a pick closes the list', page.locator('.ddpanel').first.is_hidden())
            check('the pick reached the select', page.evaluate("() => document.querySelector('.hs-filters select[data-hs-f=\"provider\"]').value !== ''"))
            page.screenshot(path='/tmp/ghosty-dropdown-filter.png')

            # --- the usage sheet: the filters are dropdowns and the session combo beside them still works
            page.goto(url + '?usage=1', wait_until='domcontentloaded')
            page.locator('[data-a="classic"]').wait_for(state='visible', timeout=30000)
            page.locator('[data-a="classic"]').click()
            page.locator('.ufilters .ddcombo').first.wait_for(state='visible', timeout=10000)
            check('the usage filters are dropdowns', page.locator('.ufilters .ddcombo').count() == 2)
            check('the session filter beside them still reads all sessions',
                  page.evaluate("() => document.querySelector('.ufilters .ucl').textContent.trim()") == 'all sessions',
                  page.evaluate("() => document.querySelector('.ufilters .ucl').textContent"))
            page.locator('.ufilters .ddcombo .ddb').first.click()
            page.locator('.ddpanel .ddrow').first.wait_for(state='visible', timeout=10000)
            ub = page.locator('.ufilters .ddcombo .ddb').first.bounding_box()
            up = page.locator('.ddpanel').first.bounding_box()
            check('the usage filter list opens downwards', up['y'] >= ub['y'] + ub['height'] - 1, (ub, up))
            page.screenshot(path='/tmp/ghosty-dropdown-usage.png')
            check('no page error', not errors, errors)
        finally:
            browser.close()
finally:
    server.shutdown()
sys.exit(1 if failed else 0)
