"""The improvement suggestions a session offers travel with the ask (owner 2026-12-04: "when offering suggestions i should see each of
them at the end, not to scroll and find"). The answer popup shows every numbered suggestion under the ask, and the Needs you list
shows one line per suggestion. The statuses are the /ws/status rows the server sends; all names are fakes.
With no argument it runs on the fixture server; `suggestion_offer.py <dashboard url> <shot dir>` runs the same rows against the code a
running dashboard serves, through the live_check gate (no write reaches it, no live status or session list gets in, no live card)."""
import re
import sys
from contextlib import contextmanager
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT / 'scripts'), str(Path(__file__).parent)]
from fixture_server import start  # noqa: E402
from live_check import live_check  # noqa: E402

QUESTION = 'improvement suggestions above, nothing built — should I do 1, 2, 3?'
CLOSING = '\n'.join([
    'Suggestions:',
    'Worth doing:',
    '1. add a unit test for two catch-ups at once',
    '2. rework the whole lease view as a new product page',
    'Smaller:',
    '3. rename journal rows to shorter words',
    f'STATUS: needs-owner: {QUESTION}'])
ITEMS = [(1, 'add a unit test for two catch-ups at once'),
         (2, 'rework the whole lease view as a new product page'),
         (3, 'rename journal rows to shorter words')]
HEAD = 'Improvement suggestions, nothing built: yes or no for each?'


def row(**kw):
    return {'agent': 'claude', 'cmd': 'claude', 'state': 'done', 'priority': 'P2', 'lastActivitySec': 60, **kw}


# the suggestions the triage parked with the owner: they wait for their yes / no, so they belong to the offer
STATUS = {'zz-offer': row(
    stall={'case': 'owner_decision', 'status': 'needs-owner', 'no_status': False, 'source': 'rule',
           'question': QUESTION, 'closing': CLOSING, 'at': '2026-12-04T09:12:00.000Z'},
    suggestions={'state': 'parked', 'open': 0, 'items': [{'n': n, 'tier': 'worth', 'text': t} for n, t in ITEMS]})}
SESSIONS = {'sessions': [{'name': 'zz-offer', 'cmd': 'claude'}], 'status': STATUS}

base = sys.argv[1] if len(sys.argv) > 1 else None
shots = Path(sys.argv[2]) if len(sys.argv) > 2 else None
server = None
if not base:
    server, base = start()
if shots:
    shots.mkdir(parents=True, exist_ok=True)


def shot(c, name):
    if shots:
        # a popup counts as visible while it still fades in, and the page behind shows through it: wait for every animation that ends
        c.page.evaluate('() => Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().endTime !== Infinity).map((a) => a.finished.catch(() => {})))')
        c.page.screenshot(path=str(shots / f'{name}.png'))


def wait_for(c, check):
    for _ in range(150):
        if check():
            return True
        c.page.wait_for_timeout(100)
    return False


failed = []


@contextmanager
def watched(*args, **kw):
    """live_check that counts the documents the page loads: a check calls goto() once, so a second one is a reload under its feet."""
    with live_check(*args, **kw) as c:
        c.loads = []
        c.page.on('request', lambda r: c.loads.append(r.url) if r.is_navigation_request() and r.frame == c.page.main_frame else None)
        yield c


def fail(c, name, picture, e):
    """Reports first, then tries the screenshot: a page that is reloading refuses it, and that must not hide the error or end the run."""
    said = re.sub(r'\s+', ' ', str(e))[:400]
    if len(c.loads) > 1 or 'because of a navigation' in said:
        said = f'the page reloaded during this check (did the dashboard restart? run it again). First error: {said}'
    failed.append(name)
    print('FAIL', name, said)
    try:
        shot(c, picture)
    except Exception as err:
        print('  no failure screenshot:', re.sub(r'\s+', ' ', str(err))[:200])


for label, size in (('desktop', (1440, 900)), ('phone', (390, 844))):
    with watched(base, viewport=size, status=STATUS, mode='list') as c:
        c.fake('/api/sessions', SESSIONS)
        c.fake('/api/owner-asks', {'ok': True, 'asks': []})
        try:
            c.goto()
            assert wait_for(c, lambda: c.page.locator('#sessionList li[data-session]').count() == len(STATUS)), 'the fake sessions did not show'
            popup = c.page.locator('#askPopup')
            pill = c.page.locator('#askPopupPill')
            if not popup.is_visible() and pill.is_visible():
                pill.click()
            assert wait_for(c, lambda: popup.is_visible()), 'no answer popup'
            # the ask, then every suggestion with its number: nothing to scroll up to find
            asked = popup.locator('.ap-q').inner_text()
            assert HEAD in asked, f'the ask is not in the question area: {asked[:300]}'
            for n, text in ITEMS:
                assert text in asked, f'suggestion {n} is missing: {asked[:300]}'
            numbers = [re.sub(r'\s+', ' ', t) for t in popup.locator('.ap-q .ap-q-row .ap-q-n').all_inner_texts()]
            assert numbers == [f'{n}.' for n, _ in ITEMS], f'the numbers are not shown: {numbers}'
            assert 'should I do 1, 2, 3' not in asked, f'the bare ask is still the question: {asked[:300]}'
            shot(c, f'{label}-offer')
            if label == 'desktop':
                # the Needs you list: one line per suggestion, under the ask
                popup.evaluate('(e) => e.classList.add("hidden")')
                c.page.locator('#attention .th').click()
                needs = c.page.locator('#askListPop')
                assert wait_for(c, lambda: needs.count() == 1), 'no Needs you list'
                got = needs.inner_text()
                for n, text in ITEMS:
                    assert f'Suggestion {n}' in got and text in got, f'suggestion {n} is not in the list: {got[:400]}'
                shot(c, 'desktop-needs-list')
            assert not c.errors, c.errors
            print('pass', label)
        except Exception as e:
            fail(c, label, f'{label}-fail', e)

if server:
    server.shutdown()
sys.exit(1 if failed else 0)
