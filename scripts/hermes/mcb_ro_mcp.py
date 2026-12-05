#!/usr/bin/env python3
"""Read-only MCP connectors for the mycodebox Hermes bots (TASK-280 Phase S). Python standard library only.

mycodebox copies this file to ~/hermes/shared/bin/ on the Hermes host and writes one `mcp_servers` entry per connector
into each bot profile. Every tool here only reads: there is no write, no shell, no POST. One mode per process:

  fs   --root NAME=PATH [--root ...] [--git]   read files, list, find and grep under the roots (+ git log/show if --git)
  gh   --repo OWNER/NAME                       issues, pull requests and CI runs through the host's own `gh` login
  http --base URL --allow PATH[*] [...]        GET only, and only the listed paths (a trailing * allows a prefix)
       [--auth-env MCB_RO_X --auth-allow PATH[*] ... [--auth-header H] [--auth-scheme Bearer]]
                                                the --auth-allow paths are read with header H = "<scheme> $MCB_RO_X"; the
                                                value comes only from the env (Hermes fills it from the profile's .env);
                                                unset, those paths answer "needs MCB_RO_X on the VM"; no redirect is followed

Protocol: MCP over stdio, one JSON-RPC message per line.
"""
import fnmatch
import json
import os
import re
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request

MAX_OUT = 60000
SKIP_DIRS = {'.git', 'node_modules', '__pycache__', '.venv', 'venv', 'dist', 'build', '.next'}
REV_RE = re.compile(r'^[A-Za-z0-9][A-Za-z0-9._/~^-]{0,79}$')
REPO_RE = re.compile(r'^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$')


def cut(s, n=MAX_OUT):
    s = s if isinstance(s, str) else s.decode('utf-8', 'replace')
    return s if len(s) <= n else s[:n] + f'\n… [cut at {n} characters]'


def run(argv, cwd=None, timeout=30):
    try:
        p = subprocess.run(argv, cwd=cwd, capture_output=True, timeout=timeout, stdin=subprocess.DEVNULL,
                           env={**os.environ, 'GIT_TERMINAL_PROMPT': '0', 'GH_PROMPT_DISABLED': '1', 'NO_COLOR': '1'})
    except subprocess.TimeoutExpired:
        raise ValueError('timed out')
    out = p.stdout.decode('utf-8', 'replace')
    if p.returncode != 0 and not out.strip():
        raise ValueError(cut(p.stderr.decode('utf-8', 'replace').strip() or f'exit {p.returncode}', 2000))
    return out


def tool(name, desc, props=None, required=()):
    return {'name': name, 'description': desc,
            'inputSchema': {'type': 'object', 'properties': props or {}, 'required': list(required), 'additionalProperties': False}}


S = lambda d: {'type': 'string', 'description': d}
I = lambda d: {'type': 'integer', 'description': d}
B = lambda d: {'type': 'boolean', 'description': d}


# ------------------------------------------------------------------------------------------------------------------
# fs: files under named roots
# ------------------------------------------------------------------------------------------------------------------
class Fs:
    def __init__(self, roots, git):
        self.roots = {}
        for spec in roots:
            name, _, path = spec.partition('=')
            if not re.match(r'^[a-z0-9][a-z0-9_-]{0,39}$', name) or not path:
                raise SystemExit(f'bad --root {spec!r}')
            self.roots[name] = os.path.realpath(os.path.expanduser(path))
        self.git = git

    def tools(self):
        names = ', '.join(self.roots)
        t = [
            tool('list_dir', f'List a folder. Paths start with a root name ({names}); an absolute path inside a root works too. An empty path lists the roots.', {'path': S('root/sub/folder')}),
            tool('read_file', 'Read a text file with line numbers. A path starts with a root name, or is an absolute path inside a root.', {'path': S('root/path/to/file'), 'offset': I('first line, 1-based'), 'limit': I('lines, max 800')}, ['path']),
            tool('find_files', 'Find files whose name matches a glob (e.g. *.md) under a folder.', {'glob': S('file name glob'), 'path': S('folder, default: every root')}, ['glob']),
            tool('search', 'Search file contents with a regular expression (grep -E). Returns path:line:text.', {'pattern': S('regular expression'), 'path': S('folder or file, default: every root'), 'glob': S('only files matching this glob, e.g. *.js')}, ['pattern']),
        ]
        if self.git:
            t += [tool('git_log', 'Recent commits of a root (git log --oneline), optionally of one path.', {'root': S(f'one of: {names}'), 'path': S('file or folder inside the root'), 'n': I('commits, max 100')}, ['root']),
                  tool('git_show', 'One commit: message, stat and patch (cut when long).', {'root': S(f'one of: {names}'), 'rev': S('commit id or ref'), 'path': S('limit to this path')}, ['root', 'rev'])]
        return t

    def resolve(self, p, must_exist=True):
        raw = str(p or '').strip()
        if raw in ('', '/'):
            return None, None
        # An attachment is handed to the bot by its full host path; accept an absolute path when it is inside a root.
        if raw.startswith('/'):
            full = os.path.realpath(raw)
            for root, base in self.roots.items():
                if full == base or full.startswith(base + os.sep):
                    if must_exist and not os.path.exists(full):
                        raise ValueError(f'not found: {raw}')
                    return root, full
            raise ValueError('path is outside the roots')
        p = raw.strip('/')
        root, _, rest = p.partition('/')
        if root not in self.roots:
            if len(self.roots) == 1:
                root, rest = next(iter(self.roots)), p
            else:
                raise ValueError(f'unknown root {root!r}; roots: {", ".join(self.roots)}')
        base = self.roots[root]
        full = os.path.realpath(os.path.join(base, rest))
        if full != base and not full.startswith(base + os.sep):
            raise ValueError('path is outside the root')
        if must_exist and not os.path.exists(full):
            raise ValueError(f'not found: {p}')
        return root, full

    def show(self, full):
        for name, base in self.roots.items():
            if full == base or full.startswith(base + os.sep):
                return (name + full[len(base):]).replace(os.sep, '/')
        return full

    def targets(self, path):
        if not path:
            return list(self.roots.values())
        return [self.resolve(path)[1]]

    def call(self, name, a):
        if name == 'list_dir':
            _, full = self.resolve(a.get('path'))
            if full is None:
                return '\n'.join(f'{n}/' for n in self.roots)
            if not os.path.isdir(full):
                raise ValueError('not a folder')
            items = sorted(os.listdir(full))
            return '\n'.join(f'{x}/' if os.path.isdir(os.path.join(full, x)) else x for x in items if x != '.git')[:MAX_OUT] or '(empty)'
        if name == 'read_file':
            _, full = self.resolve(a.get('path'))
            if not os.path.isfile(full):
                raise ValueError('not a file')
            off = max(1, int(a.get('offset') or 1))
            lim = max(1, min(800, int(a.get('limit') or 400)))
            out = []
            with open(full, 'rb') as f:
                head = f.read(8192)
                if b'\0' in head:
                    raise ValueError('binary file')
                f.seek(0)
                for i, line in enumerate(f, 1):
                    if i < off:
                        continue
                    if i >= off + lim:
                        out.append(f'… more lines: read on with offset={i}')
                        break
                    out.append(f'{i:6}\t{line.decode("utf-8", "replace").rstrip()}')
            return cut('\n'.join(out) or '(empty file)')
        if name == 'find_files':
            g = str(a.get('glob') or '*')
            hits = []
            for top in self.targets(a.get('path')):
                for d, dirs, files in os.walk(top):
                    dirs[:] = [x for x in dirs if x not in SKIP_DIRS]
                    hits += [self.show(os.path.join(d, f)) for f in files if fnmatch.fnmatch(f, g)]
                    if len(hits) > 500:
                        break
            return '\n'.join(sorted(hits)[:500]) or '(no match)'
        if name == 'search':
            pat = str(a.get('pattern') or '')
            if not pat:
                raise ValueError('pattern required')
            argv = ['grep', '-rnIE', '--max-count=20', '-e', pat]
            for d in SKIP_DIRS:
                argv.append(f'--exclude-dir={d}')
            if a.get('glob'):
                argv.append(f'--include={a["glob"]}')
            argv += ['--'] + self.targets(a.get('path'))
            try:
                out = run(argv, timeout=30)
            except ValueError as e:
                if 'exit 1' in str(e):
                    return '(no match)'
                raise
            lines = []
            for l in out.splitlines()[:300]:
                lines.append(self.show(l.split(':', 1)[0]) + ':' + l.split(':', 1)[1][:400] if ':' in l else l)
            return cut('\n'.join(lines)) or '(no match)'
        if name in ('git_log', 'git_show'):
            root = a.get('root')
            if root not in self.roots:
                raise ValueError(f'root: one of {", ".join(self.roots)}')
            base = self.roots[root]
            path = []
            if a.get('path'):
                _, full = self.resolve(f'{root}/{a["path"]}', must_exist=False)
                path = ['--', full]
            if name == 'git_log':
                n = max(1, min(100, int(a.get('n') or 20)))
                return cut(run(['git', '-C', base, '--no-pager', 'log', '--no-color', '--date=short', '--format=%h %ad %s', '-n', str(n)] + path)) or '(no commit)'
            rev = str(a.get('rev') or '')
            if not REV_RE.match(rev):
                raise ValueError('rev: a commit id or ref')
            return cut(run(['git', '-C', base, '--no-pager', 'show', '--no-color', '--no-ext-diff', '--stat', '--patch', rev] + path))
        raise ValueError(f'unknown tool {name}')


# ------------------------------------------------------------------------------------------------------------------
# gh: read-only GitHub through the host's gh login (fixed argument lists, no write subcommand exists here)
# ------------------------------------------------------------------------------------------------------------------
class Gh:
    def __init__(self, repo):
        if not REPO_RE.match(repo or ''):
            raise SystemExit('bad --repo')
        self.repo = repo

    def tools(self):
        st = {'type': 'string', 'enum': ['open', 'closed', 'all'], 'description': 'state, default open'}
        return [
            tool('list_issues', f'Issues of {self.repo}.', {'state': st, 'limit': I('max 50'), 'search': S('GitHub search words')}),
            tool('view_issue', 'One issue with its comments.', {'number': I('issue number')}, ['number']),
            tool('list_prs', f'Pull requests of {self.repo}.', {'state': {**st, 'enum': ['open', 'closed', 'merged', 'all']}, 'limit': I('max 50')}),
            tool('view_pr', 'One pull request: description, files and checks.', {'number': I('pull request number')}, ['number']),
            tool('ci_runs', 'Recent CI (GitHub Actions) runs.', {'branch': S('branch, default all'), 'limit': I('max 30')}),
            tool('view_run', 'One CI run: jobs and steps; failed_log adds the failed steps log (cut).', {'run_id': I('run id'), 'failed_log': B('include the failed log')}, ['run_id']),
        ]

    def gh(self, *args):
        return cut(run(['gh', *args, '--repo', self.repo], timeout=40))

    def call(self, name, a):
        lim = lambda d, m: str(max(1, min(m, int(a.get('limit') or d))))
        num = lambda k: str(int(a[k]))
        if name == 'list_issues':
            args = ['issue', 'list', '--state', a.get('state') or 'open', '--limit', lim(20, 50)]
            if a.get('search'):
                args += ['--search', str(a['search'])[:200]]
            return self.gh(*args) or '(none)'
        if name == 'view_issue':
            return self.gh('issue', 'view', num('number'), '--comments')
        if name == 'list_prs':
            return self.gh('pr', 'list', '--state', a.get('state') or 'open', '--limit', lim(20, 50)) or '(none)'
        if name == 'view_pr':
            return self.gh('pr', 'view', num('number')) + '\n\nFiles:\n' + self.gh('pr', 'diff', num('number'), '--name-only')
        if name == 'ci_runs':
            args = ['run', 'list', '--limit', lim(10, 30)]
            if a.get('branch'):
                b = str(a['branch'])
                if not REV_RE.match(b):
                    raise ValueError('bad branch')
                args += ['--branch', b]
            return self.gh(*args) or '(none)'
        if name == 'view_run':
            out = self.gh('run', 'view', num('run_id'))
            if a.get('failed_log'):
                out += '\n\nFailed log:\n' + cut(self.gh('run', 'view', num('run_id'), '--log-failed')[-30000:], 30000)
            return out
        raise ValueError(f'unknown tool {name}')


# ------------------------------------------------------------------------------------------------------------------
# http: GET only, allowlisted paths
# ------------------------------------------------------------------------------------------------------------------
PATH_RE = r'^/[A-Za-z0-9._/-]*\*?$'


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a, **k):   # a redirect would carry the header to another URL
        return None


def env_value(name):
    v = os.environ.get(name or '') or ''
    return '' if not v.strip() or v.startswith('${') else v.strip()   # Hermes leaves an unset ${VAR} as the literal


class Http:
    def __init__(self, base, allow, auth_env='', auth_allow=(), auth_header='Authorization', auth_scheme=''):
        if not re.match(r'^https?://[A-Za-z0-9.-]+(:\d+)?(/[A-Za-z0-9._/-]*)?$', base or ''):
            raise SystemExit('bad --base')
        if auth_env and not re.match(r'^MCB_RO_[A-Z0-9_]{1,40}$', auth_env):
            raise SystemExit('bad --auth-env (MCB_RO_*)')
        if not re.match(r'^[A-Za-z][A-Za-z0-9-]{0,40}$', auth_header) or auth_header.lower() in ('host', 'cookie', 'content-length'):
            raise SystemExit('bad --auth-header')
        if auth_scheme and not re.match(r'^[A-Za-z]{1,20}$', auth_scheme):
            raise SystemExit('bad --auth-scheme')
        self.base = base.rstrip('/')
        self.allow = [p for p in allow if re.match(PATH_RE, p)]
        self.auth_env, self.auth_header, self.auth_scheme = auth_env, auth_header, auth_scheme
        self.auth_allow = [p for p in auth_allow if re.match(PATH_RE, p)] if auth_env else []

    @staticmethod
    def match(path, allow):
        if '..' in path or '//' in path:
            return False
        return any(path.startswith(p[:-1]) if p.endswith('*') else path == p for p in allow)

    def ok(self, path):
        return self.match(path, self.allow) or self.match(path, self.auth_allow)

    def tools(self):
        allowed = ', '.join(self.allow + self.auth_allow)
        extra = ''
        if self.auth_allow:
            extra = (' Paths ' + ', '.join(self.auth_allow) + (' are read with the VM token.' if env_value(self.auth_env)
                     else f' need {self.auth_env} on the VM, which is not set: only ' + (', '.join(self.allow) or 'nothing') + ' works now.'))
        first = (self.allow + self.auth_allow + ['/'])[0]
        return [tool('get', 'GET one allowed read-only endpoint and return its body (JSON or text, cut when long). Allowed: ' + allowed + '.' + extra,
                     {'path': S('an allowed path, e.g. ' + first.rstrip('*')), 'query': {'type': 'object', 'description': 'query parameters', 'additionalProperties': {'type': 'string'}}}, ['path'])]

    def call(self, name, a):
        if name != 'get':
            raise ValueError(f'unknown tool {name}')
        path = str(a.get('path') or '')
        if not self.ok(path):
            raise ValueError('path not allowed; allowed: ' + ', '.join(self.allow + self.auth_allow))
        headers = {'accept': 'application/json, text/plain', 'user-agent': 'mcb-bot-readonly'}
        opener = urllib.request.build_opener()
        if not self.match(path, self.allow):   # an auth-only path
            token = env_value(self.auth_env)
            if not token:
                raise ValueError(f'{path} needs {self.auth_env} on the VM (not set); without it only ' + (', '.join(self.allow) or 'nothing') + ' works')
            headers[self.auth_header] = f'{self.auth_scheme} {token}' if self.auth_scheme else token
            opener = urllib.request.build_opener(NoRedirect)
        q = a.get('query') or {}
        url = self.base + urllib.parse.quote(path) + ('?' + urllib.parse.urlencode({str(k): str(v) for k, v in q.items()}) if q else '')
        req = urllib.request.Request(url, method='GET', headers=headers)
        try:
            with opener.open(req, timeout=15) as r:
                body = r.read(400000).decode('utf-8', 'replace')
        except urllib.error.HTTPError as e:
            raise ValueError(f'HTTP {e.code}')
        except urllib.error.URLError as e:
            raise ValueError(f'unreachable: {e.reason}')
        try:
            body = json.dumps(json.loads(body), indent=1)[:MAX_OUT]
        except ValueError:
            pass
        return cut(body)


def build(argv):
    if not argv:
        raise SystemExit(__doc__)
    mode, rest = argv[0], argv[1:]
    opts = {}
    i = 0
    while i < len(rest):
        k = rest[i]
        if k == '--git':
            opts['git'] = True
            i += 1
            continue
        if i + 1 >= len(rest):
            raise SystemExit(f'{k} needs a value')
        opts.setdefault(k, []).append(rest[i + 1])
        i += 2
    if mode == 'fs':
        return Fs(opts.get('--root', []), opts.get('git', False))
    if mode == 'gh':
        return Gh((opts.get('--repo') or [''])[0])
    if mode == 'http':
        one = lambda k, d='': (opts.get(k) or [d])[0]
        return Http(one('--base'), opts.get('--allow', []), one('--auth-env'), opts.get('--auth-allow', []), one('--auth-header', 'Authorization'), one('--auth-scheme'))
    raise SystemExit(f'unknown mode {mode}')


def main():
    srv = build(sys.argv[1:])
    out = sys.stdout

    def send(msg):
        out.write(json.dumps(msg) + '\n')
        out.flush()

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except ValueError:
            send({'jsonrpc': '2.0', 'id': None, 'error': {'code': -32700, 'message': 'parse error'}})
            continue
        mid, method, params = msg.get('id'), msg.get('method'), msg.get('params') or {}
        if mid is None:
            continue   # a notification (initialized, cancelled): nothing to answer
        if method == 'initialize':
            res = {'protocolVersion': params.get('protocolVersion') or '2025-06-18', 'capabilities': {'tools': {'listChanged': False}},
                   'serverInfo': {'name': f'mcb-readonly-{sys.argv[1]}', 'version': '1'}}
        elif method == 'ping':
            res = {}
        elif method == 'tools/list':
            res = {'tools': srv.tools()}
        elif method == 'tools/call':
            try:
                text = srv.call(params.get('name'), params.get('arguments') or {})
                res = {'content': [{'type': 'text', 'text': text}], 'isError': False}
            except (ValueError, KeyError, TypeError, OSError) as e:
                res = {'content': [{'type': 'text', 'text': f'error: {e}'}], 'isError': True}
        else:
            send({'jsonrpc': '2.0', 'id': mid, 'error': {'code': -32601, 'message': f'method not found: {method}'}})
            continue
        send({'jsonrpc': '2.0', 'id': mid, 'result': res})


if __name__ == '__main__':
    main()
