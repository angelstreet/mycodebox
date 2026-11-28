"""Headless browser checks on a running dashboard that cannot write to it (2026-11-28: every e2e script rewrote this gate, and one
missed write could answer a real question).

    sys.path.insert(0, '<repo>/scripts')
    from live_check import live_check
    with live_check(url, allow=['POST /api/sessions/zz-mine/resume']) as c:
        c.fake('/api/owner-asks', {'ok': True, 'asks': []})     # a GET answered here
        c.goto()
        c.page.screenshot(path='/tmp/x.png')
        print(c.blocked, c.errors)

Every request that is not GET / HEAD / OPTIONS is answered here with {"ok": true} and listed in .blocked; only an exact "METHOD /path"
in `allow` reaches the server. Service workers are blocked (they bypass routing). The dashboard's websockets ignore what a browser sends;
`mute_ws=True` also keeps live status out. Use .fake(), never page.route(): a page route runs before this gate and could let a write through.
`url` defaults to $GHOSTY_URL, else the local dashboard.
"""
import json
import os
from contextlib import contextmanager
from urllib.parse import urlsplit

READS = {'GET', 'HEAD', 'OPTIONS'}


class LiveCheck:
    def __init__(self, base, allow):
        self.base = base.rstrip('/') + '/'
        self.allow = set(allow)
        self.fakes = {}
        self.blocked = []
        self.errors = []
        self.page = None

    def fake(self, path, data):
        """Answer GET <path> (query ignored) with this JSON instead of the server."""
        self.fakes[path] = data

    def goto(self, path=''):
        self.page.goto(self.base + path.lstrip('/'), wait_until='domcontentloaded')

    def gate(self, route):
        req = route.request
        path = urlsplit(req.url).path
        if req.method not in READS:
            if f'{req.method} {path}' in self.allow:
                return route.continue_()
            self.blocked.append(f'{req.method} {path}')
            return route.fulfill(content_type='application/json', body='{"ok":true,"blocked_by_live_check":true}')
        if req.method == 'GET' and path in self.fakes:
            return route.fulfill(content_type='application/json', body=json.dumps(self.fakes[path]))
        return route.continue_()


@contextmanager
def live_check(base=None, allow=(), viewport=(1440, 900), mode='list', mute_ws=False, status=None):
    """mode: the dashboard view to start in ('list' opens no live card). status: with it, /ws/status sends these session states only."""
    from playwright.sync_api import sync_playwright
    check = LiveCheck(base or os.environ.get('GHOSTY_URL') or 'http://127.0.0.1:7777/', allow)
    with sync_playwright() as p:
        browser = p.chromium.launch()
        try:
            ctx = browser.new_context(viewport={'width': viewport[0], 'height': viewport[1]}, service_workers='block', ignore_https_errors=True)
            ctx.route('**/*', check.gate)
            if mute_ws or status is not None:
                def socket(ws):   # never connected to the server
                    if status is not None and urlsplit(ws.url).path == '/ws/status':
                        ws.send(json.dumps({'type': 'status', 'status': status}))
                ctx.route_web_socket('**/ws/**', socket)
            ctx.add_init_script(f"localStorage.setItem('ghosty.mode', {json.dumps(mode)})")
            check.page = ctx.new_page()
            check.page.on('pageerror', lambda e: check.errors.append(str(e)))
            yield check
        finally:
            browser.close()
