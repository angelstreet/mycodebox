"""scripts/live_check.py play(): a status change reaches the page as a live one (the 'needs you' toast fires on working -> stopped, never on the
first list), and nothing reaches the fixture server but reads."""
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT / 'scripts'), str(Path(__file__).parent)]
from fixture_server import start  # noqa: E402
from live_check import live_check  # noqa: E402

now = int(time.time() * 1000)
WORK = {'state': 'working', 'agent': 'claude', 'cmd': 'claude', 'priority': 'P2', 'lastActivity': now}
STOP = {'state': 'waiting', 'agent': 'claude', 'cmd': 'claude', 'priority': 'P2', 'lastActivity': now,
        'stall': {'status': 'needs-owner', 'case': 'needs_owner', 'question': 'which of the two layouts should I keep?', 'since': now}}
WATCH = """window.__seen = []; new MutationObserver(() => document.querySelectorAll('.toast,#toast,[class*=toast]').forEach((e) => {
  const t = e.innerText.trim(); if (t && !window.__seen.includes(t)) window.__seen.push(t); })).observe(document.body, { subtree: true, childList: true, characterData: true })"""

server, url = start()
with live_check(url, status={'zz-play': WORK}) as c:
    c.fake('/api/sessions', {'sessions': [{'name': 'zz-play', 'cmd': 'claude'}], 'status': {'zz-play': WORK}})
    c.goto()
    c.wait_status()
    c.page.wait_for_selector('#sessionList li[data-session="zz-play"]', state='attached', timeout=60000)
    c.page.evaluate(WATCH)
    c.play([{'zz-play': WORK}], gap_ms=800)
    assert not any('zz-play' in t for t in c.page.evaluate('window.__seen')), 'no toast while it works'
    c.play([{'zz-play': STOP}], gap_ms=2500)
    seen = c.page.evaluate('window.__seen')
    assert any('zz-play' in t and 'needs you' in t for t in seen), seen
    assert not [s for s in server.seen if not s.startswith('GET ')], server.seen
    assert not c.errors, c.errors
server.shutdown()
try:
    with live_check(url, mute_ws=False) as c:
        c.page.set_content('<p>no dashboard</p>')
        c.wait_status(timeout_ms=300)
    raise AssertionError('wait_status without a socket must fail')
except TimeoutError:
    pass
print('ok')
