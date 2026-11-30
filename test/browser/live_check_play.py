"""scripts/live_check.py play(): a status change reaches the page as a live one (the 'needs you' toast fires on working -> stopped, never on the
first list), and nothing reaches the server but reads. With no argument it runs on the fixture server; `live_check_play.py <dashboard url>
[<shot dir>]` plays the same rows against the code a running dashboard serves, through the live_check gate (no write reaches it, no live status
or session list gets in, no live card is opened; suggestion 6, 2026-11-30)."""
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

url = sys.argv[1] if len(sys.argv) > 1 else None
shots = Path(sys.argv[2]) if len(sys.argv) > 2 else None
server = None
if not url:
    server, url = start()
if shots:
    shots.mkdir(parents=True, exist_ok=True)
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
    if shots:
        c.page.screenshot(path=str(shots / 'play.png'))
    if server:
        assert not [s for s in server.seen if not s.startswith('GET ')], server.seen
    assert not c.blocked, c.blocked   # the page wrote nothing (live_check answered it here)
    assert not c.errors, c.errors
if server:
    server.shutdown()
try:
    with live_check(url, mute_ws=False) as c:
        c.page.set_content('<p>no dashboard</p>')
        c.wait_status(timeout_ms=300)
    raise AssertionError('wait_status without a socket must fail')
except TimeoutError:
    pass
print('ok')
