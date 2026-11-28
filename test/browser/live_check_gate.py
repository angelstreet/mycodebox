"""scripts/live_check.py against the fixture server: what reaches the server is the proof."""
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT / 'scripts'), str(Path(__file__).parent)]
from fixture_server import start  # noqa: E402
from live_check import live_check  # noqa: E402

server, url = start()
with live_check(url, allow=['POST /api/sessions/zz-mine/resume'], mute_ws=True) as c:
    c.fake('/api/owner-asks', {'ok': True, 'asks': [], 'faked': True})
    c.goto()
    c.page.wait_for_selector('#attention', state='attached', timeout=60000)
    got = c.page.evaluate("""async () => {
      const call = (method, path) => fetch(path, { method, body: method === 'GET' ? undefined : '{}' }).then((r) => r.json());
      const out = {};
      out.post = await call('POST', '/api/send/zz-real');
      out.put = await call('PUT', '/api/layout');
      out.del = await call('DELETE', '/api/sessions/zz-real?confirm=zz-real');
      out.patch = await call('PATCH', '/api/layout');
      out.otherMethod = await call('DELETE', '/api/sessions/zz-mine/resume');
      out.near = await call('POST', '/api/sessions/zz-mine/resume2');
      out.beacon = navigator.sendBeacon('/api/beacon', 'x');
      out.allowed = await call('POST', '/api/sessions/zz-mine/resume');
      out.faked = await call('GET', '/api/owner-asks?x=1');
      await new Promise((r) => setTimeout(r, 500));
      return out;
    }""")
    writes = [s for s in server.seen if not s.startswith('GET ')]
    assert writes == ['POST /api/sessions/zz-mine/resume'], writes
    assert got['faked'].get('faked') is True, got
    assert all(got[k].get('blocked_by_live_check') for k in ('post', 'put', 'del', 'patch', 'otherMethod', 'near')), got
    for w in ('POST /api/send/zz-real', 'PUT /api/layout', 'DELETE /api/sessions/zz-real', 'PATCH /api/layout',
              'DELETE /api/sessions/zz-mine/resume', 'POST /api/sessions/zz-mine/resume2', 'POST /api/beacon'):
        assert w in c.blocked, (w, c.blocked)
server.shutdown()
print('ok')
