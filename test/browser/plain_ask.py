"""A stop that is the owner's shows in plain words in the Needs you list and the answer popup; a line meant for the manager says on its
card that it is not for the owner (owner 2026-11-30). Statuses are the /ws/status rows the server sends; all names are fakes.
With no argument it runs on the fixture server; `plain_ask.py <dashboard url> <shot dir>` runs the same rows against the code a running
dashboard serves, through the live_check gate (no write reaches it, no live status or session list gets in, no live card is opened)."""
import re
import sys
from contextlib import contextmanager
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT / 'scripts'), str(Path(__file__).parent)]
from fixture_server import start  # noqa: E402
from live_check import live_check  # noqa: E402

PLAIN = '\n'.join([
    'What happened: The new freeze check passes, but no long freeze has been seen yet.',
    'You decide: Keep the open problem until a long freeze is recorded?',
    'Choice 1: Keep it open - we close it once a long freeze is recorded',
    'Choice 2: Close it now - we stop watching for a long freeze',
    'I recommend: choice 1, because the cause is not proven',
    'If you do nothing: it stays open and nothing else changes'])
TECH = 'the four checks pass; decide whether to keep bug-0000000a open until a long freeze is recorded (recommended)'
def stop(q, status, **kw):
    return {'case': 'owner_decision', 'status': status, 'no_status': False, 'source': 'rule', 'question': q, 'closing': f'STATUS: {status}: {q}', 'at': '2026-11-30T14:47:32.275Z', **kw}
def row(**kw):
    return {'agent': 'claude', 'cmd': 'claude', 'state': 'done', 'priority': 'P2', 'lastActivitySec': 60, **kw}
STATUS = {
    'zz-owner': row(stall=stop(TECH, 'needs-owner'), ownerAsk=PLAIN),
    'zz-mgr': row(managerStarted=True, stall={**stop(TECH, 'needs-manager', managerAsk=TECH), 'case': 'needs_manager'}),
}
SESSIONS = {'sessions': [{'name': n, 'cmd': 'claude'} for n in STATUS], 'status': STATUS}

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
    # status= keeps the dashboard's own /ws/status out: only these rows arrive. Cards mode only with fake sessions: there is no live pane to open.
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
            text = popup.inner_text()
            assert 'What happened: The new freeze check passes' in text and 'If you do nothing:' in text, f'popup: {text[:300]}'
            assert 'bug-0000000a' not in text, 'the popup shows the technical line outside Details'
            buttons = popup.locator('button.ap-b').all_inner_texts()
            assert any('Keep it open' in b for b in buttons) and any('Close it now' in b for b in buttons) and not any('continue' in b for b in buttons), f'buttons: {buttons}'
            cut = popup.locator('.ap-q').evaluate('(e) => e.scrollHeight - e.clientHeight')
            shot(c, f'{label}-popup')
            if label == 'desktop':
                assert cut <= 2, f'the question is cut off by {cut}px'
            if label == 'desktop':
                popup.evaluate('(e) => e.classList.add("hidden")')   # out of the way of the list for the next shot
                c.page.locator('#attention .th').click()
                needs = c.page.locator('#askListPop')
                assert wait_for(c, lambda: needs.count() == 1), 'no Needs you list'
                got = needs.inner_text()
                assert 'You decide: Keep the open problem' in got and 'bug-0000000a' not in got, f'list: {got[:300]}'
                assert 'zz-mgr' not in got, "the manager's line is in the owner's list"
                shot(c, 'desktop-needs-list')
            assert not c.errors, c.errors
            print('pass', label)
        except Exception as e:
            fail(c, label, f'{label}-fail', e)

# a stop shown as written (no plain block yet): each choice shows its number once and is not cut short
ROUTES = 'which route? [1 paid developer account, I install it remotely / 2 simulator only for now]'
RAW = {'zz-raw': row(stall=stop(ROUTES, 'needs-owner'))}
with watched(base, viewport=(390, 844), status=RAW) as c:
    c.fake('/api/sessions', {'sessions': [{'name': 'zz-raw', 'cmd': 'claude'}], 'status': RAW})
    c.fake('/api/owner-asks', {'ok': True, 'asks': []})
    try:
        c.goto()
        popup, pill = c.page.locator('#askPopup'), c.page.locator('#askPopupPill')
        wait_for(c, lambda: popup.is_visible() or pill.is_visible())
        if not popup.is_visible():
            pill.click()
        assert wait_for(c, lambda: popup.is_visible()), 'no answer popup'
        buttons = [re.sub(r'\s+', ' ', b) for b in popup.locator('button.ap-b').all_inner_texts()]
        assert any('paid developer account, I install it remotely' in b for b in buttons) and not any('\u00b7' in b for b in buttons), f'buttons: {buttons}'
        shot(c, 'phone-as-written')
        print('pass as written')
    except Exception as e:
        fail(c, 'as written', 'as-written-fail', e)

# the card of a manager-only line, fake sessions only
with watched(base, status=STATUS, mode='grid') as c:
    c.fake('/api/sessions', SESSIONS)
    c.fake('/api/owner-asks', {'ok': True, 'asks': []})
    try:
        c.goto()
        why = c.page.locator('.mwhy:visible')
        assert wait_for(c, lambda: why.count() == 1), f'{why.count()} manager lines visible'
        assert why.first.inner_text().startswith('Not for you (AI review): the four checks pass'), why.first.inner_text()
        c.page.locator('#askPopup').evaluate('(e) => e.classList.add("hidden")')
        shot(c, 'desktop-manager-card')
        assert not c.errors, c.errors
        print('pass manager card')
    except Exception as e:
        fail(c, 'manager card', 'manager-fail', e)
# suggestions left to the owner: everyday words, and one line saying what each answer and no answer do (suggestion 1, 2026-11-30)
SUGG = {'items': [{'session': 'zz-idea', 'n': 1, 'text': 'cache the `--json` reply in server.js', 'plain': 'Make the page load faster by remembering the last answer.', 'proposed': 'yes', 'why': 'new', 'at': 1},
                  {'session': 'zz-hard', 'n': 3, 'text': 'convert frames on the GPU', 'unsimplified': True, 'proposed': 'no', 'why': 'new', 'at': 1}],
        'undelivered': [{'session': 'mac:zz-video', 'n': 2, 'text': 'convert frames to NV12 in scan.py', 'plain': 'Make the video picture arrive sooner.', 'by': 'manager', 'at': 1},
                        {'session': 'mac:zz-sign', 'n': 3, 'text': 'allow our certs in sign.py', 'plain': 'Let the app be published with our own signature.', 'by': 'opus', 'at': 1}]}
LOST = 'If you do nothing: it stays approved, and it may be passed on and built.'
# each undelivered row on its own: everyday words, its raw words, its no-answer line and its buttons (the server lists no approval of the owner's)
ROWS = (('mac:zz-video', 'video picture arrive sooner', 'NV12', LOST, 2),
        ('mac:zz-sign', 'published with our own signature', 'sign.py', LOST, 2))
NOTE = 'If you do nothing: it is not built and nothing waits for you.'
for label, size in (('desktop', (1440, 900)), ('phone', (390, 844))):
    with watched(base, viewport=size, status={}, mode='grid') as c:
        c.fake('/api/sessions', {'sessions': [], 'status': {}})
        c.fake('/api/owner-asks', {'ok': True, 'asks': []})
        c.fake('/api/suggestions/owner', SUGG)
        try:
            c.goto()
            opener = c.page.locator('[data-parked]:visible, [data-parked-chip]:visible')
            assert wait_for(c, lambda: opener.count() > 0), 'no suggestions tile or chip'
            if label == 'phone':   # with no session the phone opens on the session list, which covers the top bar: tap beside it
                c.page.mouse.click(size[0] - 20, size[1] // 2)
                c.page.wait_for_timeout(600)
            opener.first.click()
            pop = c.page.locator('#parkPop')
            assert wait_for(c, lambda: pop.count() == 1), 'no suggestions list'
            got = pop.inner_text()
            assert NOTE in got and 'Make the page load faster' in got and 'server.js' not in got, f'list: {got[:300]}'
            # the "Approved by" tag moved to the row's hover text (2026-12-05, 54a63abe): the visible list does not carry it
            assert 'Approved by' not in got, f'approved-by tag still visible: {got[:300]}'
            for session, plain, raw, silence, buttons in ROWS:
                row = pop.locator(f'.qrow1.und[data-s="{session}"]')
                said = row.inner_text()
                hover = row.get_attribute('title') or ''   # the "not delivered" note is in the hover text since 54a63abe (2026-12-05)
                assert plain in said and raw not in said and silence in hover and row.locator('button').count() == buttons, f'{session}: {said} | {hover[:200]}'
            marked = pop.locator('.prk', has_text='Not simplified').all_inner_texts()
            assert len(marked) == 1 and 'convert frames on the GPU' in marked[0], f'not simplified: {marked}'
            shot(c, f'{label}-suggestions')
            assert not c.errors, c.errors
            print('pass suggestions', label)
        except Exception as e:
            fail(c, f'suggestions {label}', f'suggestions-{label}-fail', e)

# the manager's own question, in the shape the server stores it: "what happens if you do nothing" is on the card and in the Needs you list
ASK = {'id': 'zz-ask', 'state': 'open', 'source': 'manager', 'question': 'Should we pay the open hosting invoice?', 'what': 'The hosting invoice is unpaid.\nIf you do nothing: the site goes offline next week',
       'ifNothing': 'the site goes offline next week', 'why': 'It spends your money', 'options': ['1 pay the invoice now', '2 let the account lapse'], 'recommendation': '1 - it keeps the shop online', 'floor': 'money', 'at': '2026-11-30T14:47:32.275Z'}
for label, size in (('desktop', (1440, 900)), ('phone', (390, 844))):
    with watched(base, viewport=size, status={}) as c:
        c.fake('/api/sessions', {'sessions': [], 'status': {}})
        c.fake('/api/owner-asks', {'ok': True, 'asks': [ASK]})
        try:
            c.goto()
            popup, pill = c.page.locator('#askPopup'), c.page.locator('#askPopupPill')
            wait_for(c, lambda: popup.is_visible() or pill.is_visible())
            if not popup.is_visible():
                pill.click()
            line = 'If you do nothing: the site goes offline next week'
            assert wait_for(c, lambda: popup.is_visible() and line in popup.inner_text()), f'popup: {popup.inner_text()[:300]}'
            assert 'You decide: Should we pay the open hosting invoice?' in popup.inner_text(), popup.inner_text()[:300]
            # the recommended choice is marked, in the stored shape of a real question: a choice number, then the reason (suggestion 2, 2026-11-30)
            marked = popup.locator('button.ap-b.isrec').all_inner_texts()
            assert len(marked) == 1 and 'pay the invoice now' in marked[0] and '\u2605' in marked[0], f'recommended mark: {marked}'
            assert popup.locator('button.ap-b.isrec').get_attribute('title') == 'it keeps the shop online', 'the reason is on the marked button'
            assert 'Recommends:' not in popup.inner_text(), 'a recommendation that points at a choice is not repeated as a note'
            shot(c, f'{label}-manager-question')
            if label == 'desktop':   # the phone has no Needs you tile
                popup.evaluate('(e) => e.classList.add("hidden")')
                c.page.locator('#attention .th').click()
                needs = c.page.locator('#askListPop')
                assert wait_for(c, lambda: needs.count() == 1 and line in needs.inner_text()), 'not in the Needs you list'
                shot(c, 'desktop-manager-question-list')
            assert not c.errors, c.errors
            print('pass manager question', label)
        except Exception as e:
            fail(c, f'manager question {label}', f'manager-question-{label}-fail', e)
# a long manager question (bug-a7ee2cdb): no part sits in a scroll box of its own; on a short screen the popup scrolls to all of it
LONG = {**ASK, 'what': ' '.join(['The hosting invoice for the shop is unpaid and the provider has sent a last reminder about it.'] * 14)}
PARTS = ('You decide:', 'Why you:', 'If you do nothing: the site')
SEEN = '''(el, part) => { const n = [...el.querySelectorAll('.ap-tldr-what')].find((e) => e.textContent.startsWith(part));
  if (!n) return 'missing';
  n.scrollIntoView({ block: 'nearest' });
  const r = n.getBoundingClientRect();
  for (let p = n.parentElement; p && el.contains(p); p = p.parentElement) {
    const b = p.getBoundingClientRect();
    if (getComputedStyle(p).overflowY !== 'visible' && (r.top < b.top - 1 || r.bottom > b.bottom + 1)) return 'clipped by ' + p.className;
  }
  return r.top >= 0 && r.bottom <= innerHeight ? 'ok' : 'off screen'; }'''
for label, size in (('desktop', (1440, 900)), ('phone', (390, 844)), ('short phone', (390, 560))):
    with watched(base, viewport=size, status={}) as c:
        c.fake('/api/sessions', {'sessions': [], 'status': {}})
        c.fake('/api/owner-asks', {'ok': True, 'asks': [LONG]})
        try:
            c.goto()
            popup, pill = c.page.locator('#askPopup'), c.page.locator('#askPopupPill')
            wait_for(c, lambda: popup.is_visible() or pill.is_visible())
            if not popup.is_visible():
                pill.click()
            assert wait_for(c, lambda: popup.is_visible() and PARTS[2] in popup.inner_text()), 'no manager question'
            shot(c, f'{label.replace(" ", "-")}-long-question')
            cut = popup.locator('.ap-q').evaluate('(e) => e.scrollHeight - e.clientHeight')
            assert cut <= 2, f'the question has its own scroll box: {cut}px hidden'
            seen = {part: popup.evaluate(SEEN, part) for part in PARTS}
            assert set(seen.values()) == {'ok'}, seen
            shot(c, f'{label.replace(" ", "-")}-long-question-end')
            assert not c.errors, c.errors
            print('pass long manager question', label)
        except Exception as e:
            fail(c, f'long manager question {label}', f'long-{label}-fail', e)
if server:
    server.shutdown()
sys.exit(1 if failed else 0)
