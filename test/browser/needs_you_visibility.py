"""Are the Needs you and Suggestions tiles right? The 2026-11-28 count fix hid the suggestions; a test of the count alone passed. Since the
status tiles (owner 2026-11-29) an empty tile is hidden, a phone never shows the row, the suggestions have their own tile and every tile's
items are in its dropdown."""
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT / 'scripts'), str(Path(__file__).parent)]
from fixture_server import start  # noqa: E402
from live_check import live_check  # noqa: E402

SUGGESTIONS = [{'session': 'zz-fake', 'n': n, 'text': 'Fake test suggestion', 'open': True} for n in (1, 2)]
QUESTION = [{'id': 'Q1', 'session': 'zz-gone', 'question': 'Fake question?', 'options': ['yes', 'no'], 'recommended': 1}]
WAITING = {'zz-wait': {'agent': 'claude', 'cmd': 'claude', 'state': 'waiting', 'priority': 'P1', 'name': 'zz-wait'}}
DESKTOP, PHONE = (1440, 900), (390, 844)
# name, width, suggestions, manager questions, session states, Needs you shown, its count, Suggestions shown
CASES = [
    ('nothing', DESKTOP, [], [], {}, False, '0', False),
    ('only suggestions', DESKTOP, SUGGESTIONS, [], {}, False, '0', True),
    ('only suggestions, phone', PHONE, SUGGESTIONS, [], {}, False, '0', False),   # phones never show the strip (owner 2026-11-20)
    ('a manager question', DESKTOP, [], QUESTION, {}, True, '1', False),
    ('a waiting session and suggestions', DESKTOP, SUGGESTIONS, [], WAITING, True, '1', True),
]

server, url = start()
failed = []
for name, size, suggestions, asks, status, visible, count, sugg_visible in CASES:
    with live_check(url, viewport=size, status=status) as c:
        c.fake('/api/suggestions/owner', {'ok': True, 'items': suggestions})
        c.fake('/api/owner-asks', {'ok': True, 'asks': asks})
        c.fake('/api/sessions', {'sessions': [{'name': n, 'cmd': 'claude'} for n in status], 'status': status})
        c.goto()
        if c.page.locator('.side-back.on').count():   # a phone opens on the card with the Sessions drawer over it (owner 2026-11-30)
            c.page.mouse.click(c.page.viewport_size['width'] - 8, 400)
            c.page.wait_for_timeout(400)
        tile = c.page.locator('#attention')
        sugg = c.page.locator('#suggBar')
        items = bool(asks or status)
        try:
            tile.locator('.th').wait_for(state='attached', timeout=60000)
            for _ in range(300):   # the first loads (suggestions, asks, sessions) redraw the tile
                if (tile.locator('.th:disabled').count() == 0) == items and tile.locator('.tn').text_content() == count and (sugg.locator('.th:disabled').count() == 0) == bool(suggestions):
                    break
                c.page.wait_for_timeout(100)
            c.page.wait_for_timeout(800)
            assert tile.is_visible() is visible, f'Needs you visible should be {visible}'
            assert sugg.is_visible() is sugg_visible, f'Suggestions visible should be {sugg_visible}'
            if sugg_visible:
                assert sugg.locator('.tn').text_content() == str(len(suggestions)), sugg.text_content()
            assert tile.locator('.tn').text_content() == count, f'count should be {count}: {tile.text_content()}'
            assert (tile.locator('.th:disabled').count() == 0) == items, f'idle should be {not items}: {tile.inner_html()}'
            if visible and items:   # the click opens the questions themselves, one header per session (owner 2026-11-29)
                tile.locator('.th').click(timeout=10000)
                pop = c.page.locator('#askListPop.needslist')
                pop.wait_for(timeout=10000)
                rows = lambda: (pop.locator('.nlhead').count(), pop.locator('.qopts button').count(), pop.locator('.nlstop').count())
                expect = ((1 if asks else 0) + len(status), 2 * len(asks), len(status))   # a waiting session with no question shows its stop line
                for _ in range(100):   # a late first load redraws the list
                    if rows() == expect:
                        break
                    c.page.wait_for_timeout(100)
                assert rows() == expect, f'rows {rows()} != {expect}: {pop.inner_html()[:300]}'
                tile.locator('.th').click(timeout=10000)   # a second click closes it
                c.page.wait_for_timeout(300)
                assert c.page.locator('#askListPop').count() == 0, 'second click should close the Needs you list'
            # suggestions open from every button that is on screen: the top bar's at both widths, the Suggestions tile where it shows
            buttons = (['#summary [data-parked-chip]'] + (['#suggBar .th'] if sugg_visible else [])) if suggestions else []
            for button in buttons:
                c.page.locator(button).click(timeout=10000)
                c.page.wait_for_selector('#parkPop .prk', timeout=10000)
                assert c.page.locator('#parkPop .prk').count() == len(suggestions), button
                assert 'Suggestions for you' not in c.page.locator('#parkPop').inner_text(), 'no header text (owner 2026-11-29)'
                if button == '#suggBar .th':   # a second click closes it
                    c.page.locator(button).click(timeout=10000)
                    c.page.wait_for_timeout(300)
                    assert c.page.locator('#parkPop').count() == 0, 'second click should close the list'
                else:
                    c.page.evaluate("() => document.getElementById('parkPop').remove()")
            assert not c.errors, c.errors
            print('pass', name)
        except Exception as e:   # report every case, then fail
            failed.append(name)
            print('FAIL', name, re.sub(r'\s+', ' ', str(e))[:300])
# one chevron at the end of the filter row folds both rows (filter chips and tiles) and the choice survives a reload (owner 2026-11-29)
with live_check(url, viewport=DESKTOP, status=WAITING) as c:
    c.fake('/api/suggestions/owner', {'ok': True, 'items': SUGGESTIONS})
    c.fake('/api/owner-asks', {'ok': True, 'asks': []})
    c.fake('/api/sessions', {'sessions': [{'name': n, 'cmd': 'claude'} for n in WAITING], 'status': WAITING})
    try:
        c.goto()
        c.page.locator('#suggBar .th:not(:disabled)').wait_for(timeout=60000)
        rows = lambda: (c.page.locator('#quickRow').is_visible(), c.page.locator('#alertRow').is_visible())
        assert rows() == (True, True), rows()
        c.page.click('#rowsToggle')
        assert rows() == (False, False), f'folded: {rows()}'
        assert c.page.locator('#rowsToggle').is_visible() and '2' in c.page.locator('#rowsSum').inner_text(), 'folded line keeps the chevron and the counts'
        assert c.page.get_attribute('#rowsToggle', 'aria-expanded') == 'false'
        c.page.reload(); c.page.locator('#rowsToggle').wait_for(timeout=30000); c.page.wait_for_timeout(1000)
        assert rows() == (False, False), f'after reload: {rows()}'
        c.page.click('#rowsToggle')
        c.page.locator('#alertRow').wait_for(state='visible', timeout=10000)
        assert rows() == (True, True), f'unfolded: {rows()}'
        assert not c.errors, c.errors
        print('pass one toggle folds both rows')
    except Exception as e:
        failed.append('fold')
        print('FAIL fold', re.sub(r'\s+', ' ', str(e))[:300])
server.shutdown()
sys.exit(1 if failed else 0)
