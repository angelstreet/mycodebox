"""Red for every stop only the owner can do, on desktop and phone, and an open tab that reloads onto a deploy (owner 2026-11-30: a
manager-started needs-owner stop on a paid choice showed teal in the list and on its card; the tab ran code from before the fix).
Statuses are the /ws/status rows the server sends; all names are fakes."""
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT / 'scripts'), str(Path(__file__).parent)]
from fixture_server import start  # noqa: E402
from live_check import live_check  # noqa: E402

ROUTE = 'which route for our app on a real TV box? [1 paid developer account (99 USD/year), I install it remotely / 2 simulator only for now]'
def stop(q, status='needs-owner'):
    return {'case': 'owner_decision', 'status': status, 'no_status': False, 'source': 'rule', 'question': q, 'at': '2026-11-30T14:47:32.275Z'}
def row(state, **kw):
    return {'agent': 'claude', 'cmd': 'claude', 'state': state, 'priority': 'P2', 'lastActivitySec': 60, **kw}
STATUS = {
    'zz-route': row('done', managerStarted=True, ownerStep='line', stall=stop(ROUTE), reporter={'backgroundWork': 1, 'crons': 0}),   # the reported case
    'zz-owner': row('done', stall=stop('which poster do you want? [A / B]')),                                                    # owner-started
    'zz-tech': row('done', managerStarted=True, stall=stop('which of the two merge orders? [1 / 2]')),                           # technical, manager's
    'zz-run': row('working', managerStarted=True),
}
EXPECT = {'zz-route': 'waiting', 'zz-owner': 'waiting', 'zz-tech': 'manager', 'zz-run': 'working'}
SESSIONS = {'sessions': [{'name': n, 'cmd': 'claude'} for n in STATUS], 'status': STATUS}

server, url = start()
failed = []
for label, size in (('desktop', (1440, 900)), ('phone', (390, 844))):
    with live_check(url, viewport=size, status=STATUS) as c:
        c.fake('/api/sessions', SESSIONS)
        c.fake('/api/owner-asks', {'ok': True, 'asks': []})
        try:
            c.goto()
            dots = lambda: {n: c.page.locator(f'#sessionList li[data-session="{n}"] .dot').first.get_attribute('class') for n in STATUS}
            for _ in range(300):
                if c.page.locator('#sessionList li[data-session]').count() == len(STATUS):
                    break
                c.page.wait_for_timeout(100)
            c.page.wait_for_timeout(800)
            got = {n: (cls or '').replace('dot', '').strip() for n, cls in dots().items()}
            assert got == EXPECT, f'list dots {got}'
            assert not c.errors, c.errors
            print('pass', label, got)
        except Exception as e:
            failed.append(label)
            print('FAIL', label, re.sub(r'\s+', ' ', str(e))[:300])

# a tab that loaded build A reloads once when /ws/status says B
with live_check(url, status={}) as c:
    c.fake('/api/sessions', {'sessions': [], 'status': {}})
    hold = {'build': 'aaaaaaaaaaaa', 'socks': []}
    def socket(ws):
        hold['socks'].append(ws)
        ws.send(json.dumps({'type': 'status', 'status': {}, 'build': hold['build']}))
    c.page.route_web_socket('**/ws/status', socket)
    try:
        c.goto()
        for _ in range(300):
            if hold['socks']:
                break
            c.page.wait_for_timeout(100)
        c.page.wait_for_timeout(1500)
        c.page.evaluate('() => { window.__before = 1; }')
        hold['build'] = 'bbbbbbbbbbbb'
        hold['socks'][-1].send(json.dumps({'type': 'status', 'status': {}, 'build': 'bbbbbbbbbbbb'}))
        for _ in range(100):
            try:
                if c.page.evaluate('() => window.__before') is None:
                    break
            except Exception:
                pass   # mid-navigation
            c.page.wait_for_timeout(100)
        assert c.page.evaluate('() => window.__before') is None, 'the page did not reload on a new build'
        print('pass reload on a new build')
    except Exception as e:
        failed.append('reload')
        print('FAIL reload', re.sub(r'\s+', ' ', str(e))[:300])
server.shutdown()
sys.exit(1 if failed else 0)
