"""Is the NEEDS YOU strip on screen? The 2026-11-28 count fix hid it with the suggestions chip inside; a test of the count alone passed."""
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
# name, width, suggestions, manager questions, session states, visible, count
CASES = [
    ('nothing', DESKTOP, [], [], {}, False, None),
    ('only suggestions', DESKTOP, SUGGESTIONS, [], {}, True, None),
    ('only suggestions, phone', PHONE, SUGGESTIONS, [], {}, False, None),   # phones never show the strip (owner 2026-11-20)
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
        strip = c.page.locator('#attention')
        want = lambda: ((not suggestions or strip.locator('[data-parked]').count() == 1)
                        and (not asks or strip.locator('[data-mgr]').count() == 1)
                        and (not status or strip.locator('[data-session]').count() == 1)
                        and strip.locator('[data-needs]').count() == 1)
        try:
            strip.locator('[data-needs]').wait_for(state='attached', timeout=60000)
            for _ in range(300):
                if want():
                    break
                c.page.wait_for_timeout(100)
            assert want(), f'chips never drawn: {strip.inner_html()}'
            c.page.wait_for_timeout(800)   # the other first loads redraw the strip
            assert strip.is_visible() is visible, f'visible should be {visible}'
            number = strip.locator('[data-needs] b')
            assert (number.text_content() if number.count() else None) == count, f'count should be {count}: {strip.text_content()}'
            # suggestions open from every button that is on screen: the top bar's at both widths, the strip's where the strip shows
            buttons = (['#summary [data-parked-chip]'] + (['#attention [data-parked]'] if visible else [])) if suggestions else []
            for button in buttons:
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
