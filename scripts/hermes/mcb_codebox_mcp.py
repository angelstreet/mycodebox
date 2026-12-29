#!/usr/bin/env python3
"""The codebox tools of a mycodebox Hermes bot (TASK-280 Phase A, step 3). Python standard library only.

One MCP server per bot (--bot ID --target USER@HOST). It decides nothing: each call is one JSON request over ssh with a
key whose forced command on codebox is scripts/bot-gate.js, so the guards, the worktree and the limits are all over there.
The key and the pinned host key live in ~/hermes/shared/keys/ (mcb_gate, known_hosts), outside every folder a bot reads.

Protocol: MCP over stdio, one JSON-RPC message per line.
"""
import argparse
import json
import os
import re
import subprocess
import sys

KEYS = os.path.expanduser('~/hermes/shared/keys')
STR, LIST, INT, OBJ = {'type': 'string'}, {'type': 'array', 'items': {'type': 'string'}}, {'type': 'integer'}, {'type': 'object'}


def tool(name, desc, props, required=()):
    return {'name': name, 'description': desc, 'inputSchema': {'type': 'object', 'properties': props, 'required': list(required)}}


TOOLS = [
    tool('run_command', 'Run a shell command on codebox exactly as a session does: the owner\'s home, GitHub login (gh), ssh hosts and secrets, '
         'starting in your own worktree of your repository (~/<repo>-bot-<your id>). Guarded like every session: lease before a device, '
         'no force-push, code reaches main only through the integration lane. Commit on a bot/<your id>-<topic> branch, then ship_branch.',
         {'command': STR, 'timeout_s': {**INT, 'description': 'default 120, at most 240'}}, ['command']),
    tool('lease', 'The lab lease registry, as yourself. Claim before you drive a device, release as soon as you are done.',
         {'action': {**STR, 'enum': ['claim', 'release', 'list', 'inventory']}, 'env': STR, 'resources': LIST,
          'group': {**STR, 'description': 'any free one of this group (see inventory)'}, 'purpose': STR}, ['action']),
    tool('ship_branch', 'Push your committed bot/<your id>-<topic> branch and file the integration request; the lane reviews, merges and deploys it.',
         {'branch': STR, 'note': {**STR, 'description': 'what changed and how you checked it'}}, ['branch', 'note']),
    tool('start_session', 'Start a visible coding session on codebox for work too big for one chat turn. It shows on the dashboard.',
         {'name': {**STR, 'description': 'short lower-case words with dashes'}, 'brief': STR, 'done_when': STR,
          'model': {**STR, 'enum': ['haiku', 'sonnet'], 'description': 'default sonnet'}}, ['name', 'brief', 'done_when']),
    tool('close_session', 'Close a session you started yourself, once its work is done. Whoever starts a session closes it.', {'name': STR}, ['name']),
    tool('propose', 'Propose a Discovery idea as yourself (Hermes). The six-stage gate decides; a gated-out answer names its code and stage. '
         'Frontend ideas need a standalone HTML mockup at /p/<slug>/; backend ideas need a 5-line Proof Card.',
         {'project': STR, 'kind': {**STR, 'enum': ['frontend', 'backend']}, 'title': STR,
          'summary': {**STR, 'description': 'plain text, at most 600 characters'},
          'goal': {**OBJ, 'description': '{ file, bullet, text }: a goal bullet in the project goal files (e.g. docs/GOALS.md, G1)'},
          'artifact': {**OBJ, 'description': '{type:"mockup", mockup:{page:"/p/<slug>/", standalone:true}} for frontend, or {type:"proof_card", proofCard:{...}} for backend'},
          'estimate': {**OBJ, 'description': '{ poolPct: number 1-100, seat?: string } (subscriptions only)'},
          'idempotency_key': {**STR, 'description': 'replay-safe key for this proposal'}},
         ['project', 'kind', 'title', 'summary', 'goal', 'artifact', 'estimate', 'idempotency_key']),
    tool('propose_status', 'Read the status of your own Discovery proposals (never another bot\'s).',
         {'id': {**STR, 'description': 'one proposal id'}, 'limit': {**INT, 'description': 'default 50, at most 200'}}),
]
OPS = {'run_command': 'run', 'lease': 'lease', 'ship_branch': 'ship', 'start_session': 'session', 'close_session': 'close',
       'propose': 'propose', 'propose_status': 'propose_status'}
FIELDS = {'command': 'command', 'timeout_s': 'timeout', 'action': 'action', 'env': 'env', 'resources': 'resources', 'group': 'group',
          'purpose': 'purpose', 'branch': 'branch', 'note': 'note', 'name': 'name', 'brief': 'brief', 'done_when': 'doneWhen', 'model': 'model',
          'project': 'project', 'kind': 'kind', 'title': 'title', 'summary': 'summary', 'goal': 'goal', 'artifact': 'artifact',
          'estimate': 'estimate', 'idempotency_key': 'idempotencyKey', 'idempotencyKey': 'idempotencyKey', 'id': 'id', 'limit': 'limit'}


def request(bot, name, args):
    if name not in OPS:
        raise ValueError(f'no such tool: {name}')
    return {'bot': bot, 'op': OPS[name], **{FIELDS[k]: v for k, v in args.items() if k in FIELDS}}


def ssh_argv(target):
    return ['ssh', '-F', '/dev/null', '-i', f'{KEYS}/mcb_gate', '-o', 'IdentitiesOnly=yes', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes',
            '-o', f'UserKnownHostsFile={KEYS}/known_hosts', '-o', 'ConnectTimeout=10', target]


def render(res):
    parts = [res.get('out') or '']
    if res.get('err'):
        parts.append(f"[stderr] {res['err']}")
    if res.get('refused'):
        parts.insert(0, f"REFUSED ({res['refused']}): nothing was run.")
    elif res.get('rc'):
        parts.append(f"[exit {res['rc']}]")
    return '\n'.join(p.rstrip() for p in parts if p.strip()) or '(no output)'


def call(bot, target, name, args, runner=subprocess.run):
    p = runner(ssh_argv(target), input=json.dumps(request(bot, name, args)).encode(), capture_output=True, timeout=290)
    try:
        res = json.loads(p.stdout.decode('utf-8', 'replace').strip().splitlines()[-1])
    except (ValueError, IndexError):
        raise ValueError(f'codebox did not answer (ssh exit {p.returncode})')
    return render(res), bool(res.get('rc'))


def handle(msg, bot, target):
    mid, method, params = msg.get('id'), msg.get('method'), msg.get('params') or {}
    if method == 'initialize':
        res = {'protocolVersion': params.get('protocolVersion') or '2025-06-18', 'capabilities': {'tools': {'listChanged': False}},
               'serverInfo': {'name': 'mcb-codebox', 'version': '1'}}
    elif method == 'ping':
        res = {}
    elif method == 'tools/list':
        res = {'tools': TOOLS}
    elif method == 'tools/call':
        try:
            text, failed = call(bot, target, params.get('name'), params.get('arguments') or {})
        except (ValueError, KeyError, TypeError, OSError, subprocess.TimeoutExpired) as e:
            text, failed = f'error: {e}', True
        res = {'content': [{'type': 'text', 'text': text}], 'isError': failed}
    else:
        return {'jsonrpc': '2.0', 'id': mid, 'error': {'code': -32601, 'message': f'method not found: {method}'}}
    return {'jsonrpc': '2.0', 'id': mid, 'result': res}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--bot', required=True)
    ap.add_argument('--target', required=True)
    a = ap.parse_args()
    if not re.fullmatch(r'[a-z0-9][a-z0-9-]{0,39}', a.bot) or not re.fullmatch(r'[A-Za-z0-9_][A-Za-z0-9_.-]*@[A-Za-z0-9][A-Za-z0-9.-]*', a.target):
        sys.exit('bad --bot or --target')
    for line in sys.stdin:
        try:
            msg = json.loads(line)
        except ValueError:
            continue
        if msg.get('id') is None:
            continue   # a notification
        sys.stdout.write(json.dumps(handle(msg, a.bot, a.target)) + '\n')
        sys.stdout.flush()


if __name__ == '__main__':
    main()
