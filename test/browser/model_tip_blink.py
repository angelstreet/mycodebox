"""The model chip's tooltip must not blink while it is hovered (owner 2026-12-04).

tip.js takes the hovered element's title into `data-tip` to suppress the native bubble. syncSide and syncCell
compared the generated badge markup with the element's innerHTML, which then differed by that attribute alone: every
status tick (one per poll) rewrote the badge, destroyed the node under the pointer and restarted the 450 ms tooltip
timer, so the box hid and reappeared about once a second while the mouse rested on the model.

A real browser on public/app.js, public/style.css and public/index.html, status pushed over /ws/status by live_check.
"""
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT / 'scripts'), str(Path(__file__).parent)]
import fixture_server  # noqa: E402
from fixture_server import start  # noqa: E402
from live_check import live_check  # noqa: E402

NAME = 'zz-model'
STATUS = {NAME: {'agent': 'claude', 'cmd': 'claude', 'state': 'idle', 'name': NAME, 'model': 'MiniMax-M3'}}
CHANGED = {NAME: {**STATUS[NAME], 'model': 'MiniMax-M4'}}
fixture_server.API['/api/sessions'] = {'sessions': [{'name': NAME, 'cmd': 'claude'}], 'status': STATUS}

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
    with live_check(url, viewport=(1440, 900), mode='list', status=STATUS) as c:
        c.fake('/api/sessions', {'sessions': [{'name': NAME, 'cmd': 'claude'}], 'status': STATUS})
        c.goto()
        c.wait_status()
        badge = c.page.locator(f'.session-list li[data-session="{NAME}"] .ag .agent')
        badge.wait_for(state='visible', timeout=30000)
        c.page.wait_for_timeout(800)   # let the first syncs settle
        badge.hover()
        tip = c.page.locator('.tipbox')
        tip.wait_for(state='visible', timeout=5000)
        check('the model tooltip shows on hover', tip.is_visible(), tip.text_content())
        check('the tooltip names the model', tip.text_content().startswith('MiniMax-M3'), tip.text_content())

        # mark the node and push three unchanged ticks (the server sends one every poll); sample the tooltip's
        # display through each push, since a blink is a run of hidden frames between two shown ones
        c.page.evaluate(f"""() => {{ document.querySelector('.session-list li[data-session="{NAME}"] .ag .agent').dataset.mark = 'same'; }}""")
        node = f"""() => {{ const e = document.querySelector('.session-list li[data-session="{NAME}"] .ag .agent'); return e ? e.dataset.mark === 'same' : false; }}"""
        hidden = frames = 0
        for i in range(3):
            c.page.evaluate("""() => {
                window.__tip = { off: 0, n: 0 };
                window.__sampOn = true;
                const tick = () => {
                    const b = document.querySelector('.tipbox');
                    window.__tip.n++; if (!b || b.style.display === 'none') window.__tip.off++;
                    if (window.__sampOn) requestAnimationFrame(tick);
                };
                requestAnimationFrame(tick);
            }""")
            c.play([STATUS], gap_ms=700)
            seen = c.page.evaluate("() => { window.__sampOn = false; return window.__tip; }")
            hidden += seen['off']
            frames += seen['n']
            check(f'an unchanged tick {i + 1} keeps the badge node', c.page.evaluate(node))
        check('the tooltip never hides while the mouse rests on it', hidden == 0, f'{hidden}/{frames} hidden frames')

        # a real model change still shows: the badge text and, after a nudge, the tooltip follow
        c.play([CHANGED], gap_ms=300)
        label = c.page.locator(f'.session-list li[data-session="{NAME}"] .ag .agent').text_content()
        check('a new model still redraws the badge', label.strip() == 'MiniMax-M4', label)
        box = badge.bounding_box()
        c.page.mouse.move(box['x'] + box['width'] / 2 + 1, box['y'] + box['height'] / 2)   # a mouse move fires the new mouseover
        c.page.wait_for_timeout(900)
        check('the tooltip shows the new model', c.page.locator('.tipbox').text_content().startswith('MiniMax-M4'),
              c.page.locator('.tipbox').text_content())
        check('no page errors', not c.errors, c.errors)
finally:
    server.shutdown()

if failed:
    print('FAILED:', ', '.join(failed))
    sys.exit(1)
print('all checks passed')
