#!/usr/bin/env python3
"""What the owner says and what the agents show them, from the Claude Code transcripts (read only).

  scripts/owner-usage-audit.py [--days 2] [--bots] [--samples /tmp/owner-samples.md]

Reads ~/.claude/projects/*/*.jsonl (main thread only, no subagents) and, with --bots, the chat-bot logs in
<state>/bots/*/messages.jsonl. Stdout is markdown with counts only: no message text, no session name. --samples
writes real messages per use case to the file you name: it holds private text, so keep it out of this repo
(this repo is public). How to read the numbers: docs/OWNER-USAGE-AUDIT.md.
"""
import argparse, collections, datetime as dt, glob, json, os, random, re, statistics as st, sys

# A "user" turn the harness or Claude Code wrote, not the owner. Extend it when a new check appears.
HARNESS = re.compile(
    r'^(?:<pasted_content[^>]*>\s*)?(?:This session is being contin|<task-notification|Ship rule \(owner|Done check|'
    r'Goal check|Plain-words check|<command-|<local-command|Your improvement sugg|Time box reached|You are picking up|'
    r'Status check|harness:|\[mycodebox:|Merges are not yours|Integration int-|Read /home/\S+/\.local|'
    r'\[Request interrupted|Caveat:|<system-reminder|UI review \(run by|Follow-up review|\[note from )')
APPROVE = re.compile(r'(?:\d|yes|ok(?: go| do it)?|go|resume|continue|yes, continue\.?|no|ok)\W*', re.I)
LOOKS = re.compile(r'spacing|layout|colou?r|bold|icon|button|compact|\bui\b|\bux\b|mockup|looks?\b|design|navbar|'
                   r'pop ?up|screen|\bsee\b|font|align|dark|light mode', re.I)
FRENCH = re.compile(r"\b(?:est|les|des|une|pour|avec|dans|quel(?:le)?|nous|pas|sur|faut)\b", re.I)
# Use cases, first match wins. Each one is a different job for an audio or chat front end.
USE_CASES = [
    ('approve or pick an option', lambda s, w, img: bool(APPROVE.fullmatch(s))),
    ('send a screenshot', lambda s, w, img: img),
    ('give a link to look at', lambda s, w, img: bool(re.fullmatch(r'https?://\S+', s))),
    ('correct the agent', lambda s, w, img: bool(re.match(r'(?:no\b|revert|not\b|i said|still\b|wrong|i (?:dont|don.t) (?:like|see|under))', s, re.I))),
    ('ask where things stand', lambda s, w, img: w <= 25 and bool(s.endswith('?') or re.match(r'(?:did|is|are|what|why|how|where|can|do|does|so)\b', s, re.I))),
    ('comment on how it looks', lambda s, w, img: bool(LOOKS.search(s))),
    ('ship it', lambda s, w, img: w <= 25 and bool(re.search(r'deploy|integrat|merge|publish|release|ship', s, re.I))),
    ('short instruction', lambda s, w, img: w <= 25),
    ('long brief (26+ words)', lambda s, w, img: True),
]


def text_of(content):
    if isinstance(content, str):
        return content
    if not isinstance(content, list) or any(isinstance(b, dict) and b.get('type') == 'tool_result' for b in content):
        return ''
    return '\n'.join(b.get('text', '') for b in content if isinstance(b, dict) and b.get('type') == 'text')


def read_transcripts(cut):
    """-> (owner [(ts, text)], harness count, shown [(ts, text)], delays in seconds from a needs-owner turn to the reply)."""
    owner, shown, delays, harness = [], [], [], 0
    cut_iso = dt.datetime.fromtimestamp(cut, dt.timezone.utc).strftime('%Y-%m-%dT%H:%M:%S')
    for path in glob.glob(os.path.expanduser('~/.claude/projects/*/*.jsonl')):
        if os.path.getmtime(path) < cut:
            continue
        last = None  # the assistant text before the next user turn: what the owner is shown
        with open(path, errors='replace') as fh:
            for line in fh:
                if '"type":"user"' not in line and '"type":"assistant"' not in line:
                    continue
                try:
                    d = json.loads(line)
                except ValueError:
                    continue
                ts = d.get('timestamp', '')
                if ts < cut_iso or d.get('isSidechain') or d.get('isMeta'):
                    continue
                content = (d.get('message') or {}).get('content')
                if d.get('type') == 'assistant':
                    t = '\n'.join(b.get('text', '') for b in content or [] if isinstance(b, dict) and b.get('type') == 'text').strip()
                    if t:
                        last = (ts, t)
                    continue
                s = text_of(content).strip()
                if not s:
                    continue
                if last:
                    shown.append(last)
                if HARNESS.match(s):
                    harness += 1
                else:
                    owner.append((ts, s))
                    if last and re.search(r'STATUS:\W*needs-owner', last[1]):
                        delays.append((stamp(ts) - stamp(last[0])).total_seconds())
                last = None
        if last:
            shown.append(last)
    return owner, harness, shown, delays


def stamp(ts):
    return dt.datetime.fromisoformat(ts.replace('Z', '+00:00'))


def read_bots(cut, state):
    out = []
    cut_iso = dt.datetime.fromtimestamp(cut, dt.timezone.utc).strftime('%Y-%m-%dT%H:%M:%S')
    for path in glob.glob(os.path.join(state, 'bots', '*', 'messages.jsonl')):
        with open(path, errors='replace') as fh:
            for line in fh:
                try:
                    d = json.loads(line)
                except ValueError:
                    continue
                if str(d.get('at', '')) >= cut_iso and d.get('from') in ('owner', 'user') and d.get('text'):
                    out.append((d['at'], str(d['text']).strip()))
    return out


def words(s):
    return len(re.sub(r'@?/home/\S+|<pasted_content[^>]*>', '', s).split())


def classify(s):
    img = '/upload' in s or '[image' in s.lower()
    w = words(s)
    return next(name for name, test in USE_CASES if test(s, w, img))


def pct(n, total):
    return f'{round(100 * n / total)}%' if total else '0%'


def said_table(msgs, days, title):
    n = len(msgs)
    if not n:
        return [f'## {title}', '', 'No message in the window.', '']
    lens = [words(s) for _, s in msgs]
    cases = collections.Counter(classify(s) for _, s in msgs)
    hours = len({ts[:13] for ts, _ in msgs})
    out = [f'## {title}', '', '| | |', '|---|---|',
           f'| Messages | {n} ({round(n / days)} a day) |',
           f'| Words | {sum(lens)} ({round(sum(lens) / days)} a day, about {round(sum(lens) / days / 150)} min of speech) |',
           f'| Words per message | median {round(st.median(lens))}, 9 in 10 under {sorted(lens)[int(n * .9)]} |',
           f'| Hours with at least one message | {hours} |',
           f'| With a screenshot | {pct(sum("/upload" in s for _, s in msgs), n)} |',
           f'| About how something looks | {pct(sum(bool(LOOKS.search(s)) for _, s in msgs), n)} |',
           f'| Probably French | {pct(sum(len(FRENCH.findall(s)) >= 3 for _, s in msgs), n)} |', '',
           '| Use case | Messages | Share |', '|---|---|---|']
    out += [f'| {name} | {cases[name]} | {pct(cases[name], n)} |' for name, _ in USE_CASES]
    return out + ['']


def main():
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('--days', type=float, default=2)
    ap.add_argument('--bots', action='store_true', help='also the chat-bot logs in the state dir')
    ap.add_argument('--samples', help='write real messages per use case to this file (private, outside the repo)')
    ap.add_argument('--state', default=os.environ.get('GHOSTY_STATE_DIR') or os.path.expanduser('~/.local/state/ghosty'))
    a = ap.parse_args()
    if a.samples and os.path.realpath(a.samples).startswith(os.path.realpath(os.path.join(os.path.dirname(__file__), '..')) + os.sep):
        sys.exit('--samples must be outside this repo: it holds private text')
    cut = dt.datetime.now().timestamp() - a.days * 86400
    owner, harness, shown, delays = read_transcripts(cut)
    out = [f'# Owner usage audit, last {a.days:g} days', '',
           f'{len(owner)} owner messages, {harness} harness messages left out, {len(shown)} closing texts shown.', '']
    out += said_table(owner, a.days, 'What the owner says to coding sessions')
    if shown:
        lens = [len(t.split()) for _, t in shown]
        status = collections.Counter((re.findall(r'STATUS:\W*([a-z-]+)', t) or ['none'])[-1] for _, t in shown)
        n = len(shown)
        feats = [('a table', lambda t: '|--' in t), ('a link', lambda t: 'http' in t), ('a published page', lambda t: bool(re.search(r'/p/[\w-]+/', t))),
                 ('an image or video', lambda t: bool(re.search(r'\.(?:png|jpe?g|mp4|webm)\b', t))), ('a code block', lambda t: '```' in t)]
        out += ['## What the owner is shown', '', '| | |', '|---|---|',
                f'| Closing texts | {n} ({round(n / a.days)} a day) |',
                f'| Words | {round(sum(lens) / a.days)} a day: {round(sum(lens) / a.days / 230 / 60, 1)} h to read, {round(sum(lens) / a.days / 170 / 60, 1)} h to hear |',
                f'| Words per closing text | median {round(st.median(lens))}, 9 in 10 under {sorted(lens)[int(n * .9)]} |']
        out += [f'| Ends `{k}` | {v} ({pct(v, n)}) |' for k, v in status.most_common(7)]
        out += [f'| Holds {name} | {pct(sum(f(t) for _, t in shown), n)} |' for name, f in feats]
        if delays:
            d = sorted(delays)
            out += [f'| Time from a question to the answer | median {round(st.median(d) / 60)} min, 9 in 10 under {round(d[int(len(d) * .9)] / 60)} min ({len(d)} answered) |']
        out += ['']
    bots = read_bots(cut, a.state) if a.bots else []
    if a.bots:
        out += said_table(bots, a.days, 'What the owner says to the chat bots')
    print('\n'.join(out))
    if a.samples:
        random.seed(1)
        by = collections.defaultdict(list)
        for src, msgs in (('session', owner), ('bot', bots)):
            for _, s in msgs:
                by[classify(s)].append(f'- ({src}) {re.sub(chr(92) + "s+", " ", s)[:300]}')
        with open(a.samples, 'w') as fh:
            for name, _ in USE_CASES:
                fh.write(f'## {name} ({len(by[name])})\n\n' + '\n'.join(random.sample(by[name], min(25, len(by[name])))) + '\n\n')
        print(f'samples: {a.samples}', file=sys.stderr)


if __name__ == '__main__':
    main()
