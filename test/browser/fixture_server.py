"""A throwaway server for the browser tests: public/ as static files, synthetic /api answers, and a record of every request that
reached it. No dashboard, no state, no tmux."""
import json
import mimetypes
import os
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

PUBLIC = Path(os.environ.get('FIXTURE_PUBLIC') or Path(__file__).resolve().parents[2] / 'public')
API = {
    '/api/layout': {'order': [], 'hidden': [], 'pins': []},
    '/api/sessions': {'sessions': [], 'status': {}},
    '/api/leases': {'leases': [], 'envs': [], 'tickets': []},
    '/api/deploys': {'deploys': [], 'running': {}, 'enabled': False},
    '/api/disk': {'level': 'ok', 'volumes': []},
    '/api/parking': {'parked': [], 'candidates': [], 'cap': 99, 'live': 0, 'over': 0},
}
EMPTY = {'ok': True, 'items': [], 'accounts': [], 'plans': [], 'asks': [], 'events': []}


class Handler(BaseHTTPRequestHandler):
    def answer(self):
        path = urlsplit(self.path).path
        self.server.seen.append(f'{self.command} {path}')
        self.rfile.read(int(self.headers.get('content-length') or 0))
        file = (PUBLIC / (path.lstrip('/') or 'index.html')).resolve()
        if path.startswith('/api/'):
            code, kind, body = 200, 'application/json', json.dumps(API.get(path, EMPTY)).encode()
        elif file.is_relative_to(PUBLIC.resolve()) and file.is_file():
            code, kind, body = 200, mimetypes.guess_type(file.name)[0] or 'application/octet-stream', file.read_bytes()
        else:
            code, kind, body = 404, 'text/plain', b'not found'
        self.send_response(code)
        self.send_header('content-type', kind)
        self.send_header('content-length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    do_GET = do_POST = do_PUT = do_PATCH = do_DELETE = answer

    def log_message(self, *args):
        pass


def start():
    """-> (server, base url). server.seen lists "METHOD /path"."""
    server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
    server.seen = []
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, f'http://127.0.0.1:{server.server_address[1]}/'
