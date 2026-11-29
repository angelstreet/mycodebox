"""Is the Needs you tile right? The 2026-11-28 count fix hid the suggestions; a test of the count alone passed. Since the four status tiles
(owner 2026-11-29) the tile is always on a desktop (greyed when idle), never on a phone, and its items are in its dropdown."""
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
# name, width, suggestions, manager questions, session states, visible, count (the tile number)
CASES = [
    ('nothing', DESKTOP, [], [], {}, True, '0'),
    ('only suggestions', DESKTOP, SUGGESTIONS, [], {}, True, '0'),
    ('only suggestions, phone', PHONE, SUGGESTIONS, [], {}, False, '0'),   # phones never show the strip (owner 2026-11-20)
    ('a manager question', DESKTOP, [], QUESTION, {}, True, '1'),
    ('a waiting session and suggestions', DESKTOP, SUGGESTIONS, [], WAITING, True, '1'),
]

server, url = start()
failed = []
for name, size, suggestions, asks, status, visible, count in CASES:
    with live_check(url, viewport=size, status=status) as c:
        c.fake('/api/suggestions/owner', {'ok': True, 'items': suggestions})
        c.fake('/api/owner-asks', {'ok': True, 'asks': asks})
        c.fake('/api/sessions', {'sessions': [{'name': n, 'cmd': 'claude'} for n in status], 'status': status})
        c.goto()
        tile = c.page.locator('#attention')
        pop = c.page.locator('#tilePop')
        items = bool(suggestions or asks or status)
        try:
            tile.locator('.th').wait_for(state='attached', timeout=60000)
            for _ in range(300):   # the first loads (suggestions, asks, sessions) redraw the tile
                if (tile.locator('.th:disabled').count() == 0) == items and tile.locator('.tn').text_content() == count:
                    break
                c.page.wait_for_timeout(100)
            c.page.wait_for_timeout(800)
            assert tile.is_visible() is visible, f'visible should be {visible}'
            assert tile.locator('.tn').text_content() == count, f'count should be {count}: {tile.text_content()}'
            assert (tile.locator('.th:disabled').count() == 0) == items, f'idle should be {not items}: {tile.inner_html()}'
            if visible and items:   # the dropdown lists every item
                tile.locator('.th').click(timeout=10000)
                pop.wait_for(timeout=10000)
                rows = lambda: (pop.locator('[data-parked]').count(), pop.locator('[data-mgr]').count(), pop.locator('[data-session]').count())
                expect = (1 if suggestions else 0, 1 if asks else 0, len(status))
                for _ in range(100):   # a late first load redraws the open dropdown
                    if rows() == expect:
                        break
                    c.page.wait_for_timeout(100)
                assert rows() == expect, f'rows {rows()} != {expect}: {pop.inner_html()[:200]}'
            # suggestions open from every button that is on screen: the top bar's at both widths, the tile's row where the row shows
            buttons = (['#summary [data-parked-chip]'] + (['#tilePop [data-parked]'] if visible else [])) if suggestions else []
            for button in buttons:
                if button.startswith('#tilePop') and not pop.count():
                    tile.locator('.th').click(timeout=10000)
                c.page.locator(button).click(timeout=10000)
                c.page.wait_for_selector('#parkPop .prk', timeout=10000)
                assert c.page.locator('#parkPop .prk').count() == len(suggestions), button
                c.page.evaluate("() => document.getElementById('parkPop').remove()")
            assert not c.errors, c.errors
            print('pass', name)
        except Exception as e:   # report every case, then fail
            failed.append(name)
            print('FAIL', name, re.sub(r'\s+', ' ', str(e))[:300])
server.shutdown()
sys.exit(1 if failed else 0)
