#!/usr/bin/env python3
"""Write the merged shared + own setup into one Hermes bot profile (TASK-280 Phase S).

Run on the Hermes host with Hermes's own Python (ruamel.yaml), HERMES_HOME set. Reads one JSON object on stdin:
  {"profile": "mcb-<id>", "set": {"<dotted.key>": <value>, ...}, "soul": "<text>" | null, "checkEnv": ["MCB_RO_X", ...],
   "seedEnv": ["OPENCODE_GO_API_KEY", ...]}
Only the keys named in "set" change (a null value removes the key); every other line of config.yaml stays as it is.
Both files are replaced atomically. A name in "seedEnv" that the home .env sets and the profile .env does not is copied into
the profile .env (Hermes reads only that file for a profile; its value never leaves the host and is never printed).
Prints {"ok": true, "changed": [...], "seeded": [...], "env": {"MCB_RO_X": true|false}} or {"ok": false, "error": "..."}.
"env" says only whether each name has a value in the profile's or Hermes's .env, never the value.
"""
import io
import json
import os
import re
import sys

from ruamel.yaml import YAML

MANAGED = {'skills.external_dirs', 'mcp_servers', 'model', 'fallback_providers', 'agent.api_max_retries', 'hooks.post_tool_call',
           'approvals.mcp_reload_confirm',   # mycodebox reloads the gateway's MCP servers itself: no prompt on it
           # what one turn may cost: model calls, the wrap-up notice, the compaction point (bots-shared.js TURN_LIMITS)
           'agent.max_turns', 'agent.budget_warning_ratio', 'compression.threshold_tokens'}


def atomic(path, text):
    tmp = f'{path}.mcb-tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        f.write(text)
    os.replace(tmp, path)


def env_pairs(path):
    try:
        lines = open(path, encoding='utf-8').read().splitlines()
    except OSError:
        return []
    out = []
    for line in lines:
        k, sep, v = line.strip().removeprefix('export ').partition('=')
        if sep and v.strip():
            out.append((k.strip(), v.rstrip()))
    return out


def env_names(path):
    """Every name a .env defines, even with an empty value (the owner set it: never overwrite it)."""
    try:
        lines = open(path, encoding='utf-8').read().splitlines()
    except OSError:
        return set()
    return {line.strip().removeprefix('export ').partition('=')[0].strip()
            for line in lines if '=' in line}


def seed_env(pdir, home, names):
    """Copy a provider key the home .env has and the profile .env lacks. Returns the names copied, never values."""
    wanted = [n for n in names if re.match(r'^[A-Z][A-Z0-9_]{1,60}$', n or '')]
    if not wanted:
        return []
    from_home = dict(env_pairs(os.path.join(home, '.env')))
    path = os.path.join(pdir, '.env')
    have = env_names(path)
    add = [f'{n}={from_home[n]}' for n in wanted if n in from_home and n not in have]
    if not add:
        return []
    try:
        text = open(path, encoding='utf-8').read()
    except OSError:
        text = ''
    if text and not text.endswith('\n'):
        text += '\n'
    mode = (os.stat(path).st_mode & 0o777) if os.path.exists(path) else 0o600
    tmp = f'{path}.mcb-tmp'
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, mode)
    with os.fdopen(fd, 'w', encoding='utf-8') as f:
        f.write(text + '\n'.join(add) + '\n')
    os.chmod(tmp, mode)
    os.replace(tmp, path)
    return [line.split('=', 1)[0] for line in add]


def env_set(names, files):
    found = {n: False for n in names if re.match(r'^MCB_RO_[A-Z0-9_]{1,40}$', n or '')}
    for path in files:
        try:
            lines = open(path, encoding='utf-8').read().splitlines()
        except OSError:
            continue
        for line in lines:
            k, sep, v = line.strip().removeprefix('export ').partition('=')
            if sep and k.strip() in found and v.strip().strip('"\''):
                found[k.strip()] = True
    return found


def main():
    req = json.load(sys.stdin)
    name = req.get('profile') or ''
    if not re.match(r'^(mcb-[a-z0-9][a-z0-9-]{0,39}|mcbtest[a-z0-9-]{0,30})$', name):
        raise ValueError('profile: mcb-<id> (or mcbtest* for tests)')
    home = os.path.expanduser(os.environ.get('HERMES_HOME') or '~/.hermes')
    pdir = os.path.join(home, 'profiles', name)
    if not os.path.isdir(pdir):
        print(json.dumps({'ok': False, 'error': 'no such profile', 'code': 3}))
        sys.exit(3)
    yaml = YAML()
    yaml.preserve_quotes = True
    cfg_path = os.path.join(pdir, 'config.yaml')
    cfg = {}
    if os.path.exists(cfg_path):
        with open(cfg_path, encoding='utf-8') as f:
            cfg = yaml.load(f) or {}
    if req.get('read'):   # read back what the profile holds now (model, personality, file times), write nothing
        sp = os.path.join(pdir, 'SOUL.md')
        model = cfg.get('model') if isinstance(cfg.get('model'), dict) else {}
        print(json.dumps({'ok': True, 'current': {
            'model': model.get('default'), 'provider': model.get('provider'),
            'modelAt': int(os.path.getmtime(cfg_path) * 1000) if os.path.exists(cfg_path) else 0,
            'soul': open(sp, encoding='utf-8').read() if os.path.exists(sp) else None,
            'soulAt': int(os.path.getmtime(sp) * 1000) if os.path.exists(sp) else 0}}))
        return
    changed = []
    for key, value in (req.get('set') or {}).items():
        if key not in MANAGED:
            raise ValueError(f'not a managed key: {key}')
        parts = key.split('.')
        node = cfg
        for p in parts[:-1]:
            if not isinstance(node.get(p), dict):
                node[p] = {}
            node = node[p]
        last = parts[-1]
        if value is None:
            if last in node:
                del node[last]
                changed.append(key)
        elif node.get(last) != value:
            node[last] = value
            changed.append(key)
    if changed:
        buf = io.StringIO()
        yaml.dump(cfg, buf)
        atomic(cfg_path, buf.getvalue())
    soul = req.get('soul')
    if isinstance(soul, str):
        sp = os.path.join(pdir, 'SOUL.md')
        old = open(sp, encoding='utf-8').read() if os.path.exists(sp) else None
        if old != soul:
            atomic(sp, soul)
            changed.append('SOUL.md')
    seeded = seed_env(pdir, home, req.get('seedEnv') or [])
    env = env_set(req.get('checkEnv') or [], [os.path.join(pdir, '.env'), os.path.join(home, '.env')])
    print(json.dumps({'ok': True, 'changed': changed, 'seeded': seeded, 'env': env}))


if __name__ == '__main__':
    try:
        main()
    except (ValueError, OSError, json.JSONDecodeError) as e:
        print(json.dumps({'ok': False, 'error': str(e)}))
        sys.exit(2)
