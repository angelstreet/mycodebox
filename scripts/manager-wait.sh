#!/usr/bin/env bash
# Manager agent: block until its event filter emits a line, then keep collecting for a batch window and print the batch, then exit.
# Batch window (owner, 2026-11-02; DeepSeek review P1: 652 wakes on 2026-11-01, one per event, 84 % did nothing): after the first
# delivered event the wait keeps collecting for MANAGER_WAIT_WINDOW seconds (default 60) so one wake carries the whole batch; an
# urgent event (`u: true` from the filter's policy: asks, needs-manager, hold, health, a failed deploy, a blocking bug, priority high)
# closes the window MANAGER_WAIT_GRACE seconds (default 2) after it arrived. A window below the grace is raised to it.
# Deferred lines (`d: true` from the filter: a non-blocking bug filing; owner 2026-11-12, TASK-239 G6) do not open the window: they are printed with
# the next real event, or alone after MANAGER_WAIT_DEFER seconds (default 3600); a held deferred line is also written to `.deferred-held` beside the cursor, so a killed wait does not lose it.
# 40 wakes on 2026-11-11 carried only such a filing; 33 did nothing.
# Minimum spacing (token audit 2026-11-28 point d: manager-wait.sh re-run 20-81 times per session, most wakes tiny): no batch is delivered sooner
# than MANAGER_WAIT_MIN_S seconds (default 300) after the previous delivery (`.last-delivery` beside the cursor), so a trickle of events becomes one
# wake every few minutes instead of one per event. The 48 h audit of 2026-12-03 found the leak the old rule left: an urgent line bypassed the
# spacing, so a burst of asks each woke the manager (84 % of its wakes were its own waiter). An urgent line still closes its own batch after
# MANAGER_WAIT_GRACE (default 2), but it now waits for the spacing floor too, so a burst becomes one wake. MANAGER_WAIT_URGENT_MIN_S overrides the
# floor for a batch that holds an urgent line (0 = an urgent line is never delayed); 0 on MANAGER_WAIT_MIN_S turns the spacing off entirely.
# Run it with Bash run_in_background: it has no 30-min expiry like a Monitor, so the agent wakes ONLY on a real event.
#   scripts/manager-wait.sh [filter-command]
# Default (no argument): reads manager-events.jsonl from a stored byte offset (<state dir>/manager-reports/.cursor), feeds the
# new lines through scripts/manager-event-filter.sh, and writes the offset back once something is delivered. Events that land
# while the manager is busy are therefore delivered by the next call. First run (no cursor) starts at EOF.
# With a custom filter-command: legacy behaviour, the command is run as-is and has to do its own tailing (no cursor).
# Single instance: two waits racing on .cursor crashed one of them on the shared .cursor.tmp, so the lock is taken
# before anything else and held for the whole life of the wait (the fd survives the exec, filters inherit it).
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export MANAGER_WAIT_DEFAULT_FILTER="${MANAGER_WAIT_DEFAULT_FILTER:-$HERE/manager-event-filter.sh}"   # overridable so a test can stand in a dying filter
STATE="${GHOSTY_STATE_DIR:-$HOME/.local/state/ghosty}"
mkdir -p "$STATE"
exec {LOCKFD}>>"$STATE/manager-wait.lock"                     # append, never truncate: a loser must still read the winner's pid
if ! flock -n "$LOCKFD"; then
  printf 'another manager-wait is running (pid %s)\n' "$(tr -dc 0-9 <"$STATE/manager-wait.lock" 2>/dev/null)" >&2
  exit 3
fi
printf '%s\n' "$$" >"$STATE/manager-wait.lock"
# Owner pause (scripts/manager-pause.sh, bug-b3fc3c48): hold without delivering anything, so a paused manager is not
# woken by its own wait (exiting would wake it, and it would re-arm the wait). The cursor is untouched: events wait.
while jq -e .ownerPaused "$STATE/manager.json" >/dev/null 2>&1; do sleep 30; done              # we hold it: record our pid for the next loser
exec python3 - "$1" <<'PY'
import os, select, signal, subprocess, sys, time
filt = sys.argv[1]
state = os.environ.get('GHOSTY_STATE_DIR') or os.path.expanduser('~/.local/state/ghosty')
events = os.path.join(state, 'manager-events.jsonl')
cursor_file = os.path.join(state, 'manager-reports', '.cursor')
poll = float(os.environ.get('MANAGER_WAIT_POLL', '0.5'))
grace = float(os.environ.get('MANAGER_WAIT_GRACE', '2'))
window = max(grace, float(os.environ.get('MANAGER_WAIT_WINDOW', '60')))
min_s = float(os.environ.get('MANAGER_WAIT_MIN_S', '300'))        # minimum seconds between two deliveries
urgent_min_s = float(os.environ.get('MANAGER_WAIT_URGENT_MIN_S', str(min_s)))   # ... for a batch that holds an urgent line too (0 = an urgent line is never delayed)
defer_max = float(os.environ.get('MANAGER_WAIT_DEFER', '3600'))   # a deferred line (`d: true`) never opens the window: it rides with the next real event, or goes out alone after this long

def urgent(line):
    # the filter marks urgent lines with `"u":true` (scripts/manager-event-filter.sh); an unparsable line counts as urgent (never delay the unknown)
    try:
        import json
        return bool(json.loads(line).get('u'))
    except Exception:
        return True

def deferred(line):
    try:
        import json
        o = json.loads(line)
        return bool(o.get('d')) and not o.get('u')
    except Exception:
        return False

def kill(p):
    try: os.killpg(p.pid, signal.SIGTERM)
    except ProcessLookupError: pass

def legacy():
    p = subprocess.Popen(['bash', '-c', filt], stdout=subprocess.PIPE, text=True, start_new_session=True)
    out = [p.stdout.readline()]
    end = time.time() + grace
    while time.time() < end:
        r, _, _ = select.select([p.stdout], [], [], max(0, end - time.time()))
        if not r: break
        line = p.stdout.readline()
        if not line: break
        out.append(line)
    kill(p)
    sys.stdout.write(''.join(out))

def size(path):
    try: return os.path.getsize(path)
    except OSError: return 0

def read_cursor():
    try:
        with open(cursor_file) as f: return int(f.read().strip())
    except (OSError, ValueError): return None

def write_cursor(n):
    os.makedirs(os.path.dirname(cursor_file), exist_ok=True)
    tmp = cursor_file + '.tmp.' + str(os.getpid())       # per-pid temp: a crash leaves one orphan, never a shared file to trip over
    with open(tmp, 'w') as f: f.write(str(n) + '\n')
    os.replace(tmp, cursor_file)

def read_from(path, off):
    # complete lines after byte `off`; returns (bytes, new offset)
    try:
        with open(path, 'rb') as f:
            f.seek(off); data = f.read()
    except OSError:
        return b'', off
    i = data.rfind(b'\n')
    if i < 0: return b'', off
    return data[:i + 1], off + i + 1

def cursored_once():
    off = read_cursor()
    if off is None:
        off = size(events); write_cursor(off)      # first run: start at EOF, do not flood the manager
    last_written = off                              # so write_cursor only touches disk when the value changes
    p = subprocess.Popen(['bash', '-c', os.environ['MANAGER_WAIT_DEFAULT_FILTER']], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                         start_new_session=True)
    out = []
    fd = p.stdout.fileno()
    buf = b''
    def pump(timeout):
        nonlocal buf
        r, _, _ = select.select([fd], [], [], timeout)
        if r:
            chunk = os.read(fd, 65536)
            if not chunk: return False
            buf += chunk
        return True
    def feed(data):
        try: p.stdin.write(data); p.stdin.flush()
        except (BrokenPipeError, OSError): pass
    def advance(n):
        nonlocal last_written
        if n != last_written: write_cursor(n); last_written = n
    first_at = None
    defer_at = None                                  # the first deferred line held
    # Held deferred lines are written to a file as they arrive (bug-04d3f3c9): a waiter killed while holding one used to lose it when a quiet tick had
    # already moved the cursor past its event. The next waiter starts with the file's lines as already held; the file goes when they are printed.
    held_file = os.path.join(os.path.dirname(cursor_file), '.deferred-held')
    try:
        with open(held_file) as f: prior = [l for l in f.read().split('\n') if l.strip()]
        if prior: out.extend(l + '\n' for l in prior); defer_at = os.path.getmtime(held_file)
    except OSError: prior = []
    seen_held = set(prior)
    urgent_at = None                                 # the latest urgent line: the batch closes `grace` after it, but never before the spacing floor
    last_file = os.path.join(os.path.dirname(cursor_file), '.last-delivery')
    try:
        with open(last_file) as f: last_at = float(f.read().strip())
    except (OSError, ValueError): last_at = 0.0
    not_before = min(last_at + min_s, time.time() + min_s) if min_s > 0 else 0   # a clock jump never holds a batch longer than min_s
    urgent_not_before = min(last_at + urgent_min_s, time.time() + urgent_min_s) if urgent_min_s > 0 else 0   # the floor for a batch that holds an urgent line
    alive = True
    prev_off = off                                   # what `off` was at the last pump; if a tick fed nothing, the filter has had a full poll to react
    while alive:
        if size(events) < off:                        # rotated: finish the old file (.1), then start the new one
            data, noff = read_from(events + '.1', off)
            if data: feed(data)
            off = 0
        data, noff = read_from(events, off)
        if data: feed(data); off = noff
        alive = pump(poll)
        while b'\n' in buf:
            line, _, buf = buf.partition(b'\n')
            text = line.decode()
            if deferred(text):
                if text in seen_held: continue            # re-read after a restart: already held
                seen_held.add(text); out.append(text + '\n')
                try:
                    with open(held_file, 'a') as f: f.write(text + '\n')
                except OSError: pass
                if defer_at is None: defer_at = time.time()
                continue
            out.append(text + '\n')
            if first_at is None: first_at = time.time()
            if urgent(text): urgent_at = time.time()   # the latest urgent line wins: a burst extends the grace up to the window
        floor = urgent_not_before if urgent_at is not None else not_before   # a batch that holds an urgent line uses the urgent floor
        if first_at is not None and time.time() - first_at >= window and time.time() >= floor: break
        if urgent_at is not None and time.time() - urgent_at >= grace and time.time() >= floor: break
        if first_at is None and defer_at is not None and time.time() - defer_at >= defer_max: break
        if p.poll() is not None and not alive: break
        if first_at is None and defer_at is None and off == prev_off:      # quiet tick, nothing new fed: every fed line has been dropped by the filter, move on
            advance(off)
        prev_off = off
    # flush: stop feeding, let the filter drain what it already has
    try: p.stdin.close()
    except OSError: pass
    t0 = time.time()
    while time.time() - t0 < 3 and pump(0.2): pass
    while b'\n' in buf:
        line, _, buf = buf.partition(b'\n'); out.append(line.decode() + '\n')
    kill(p)
    if out: advance(off)                             # delivered: cursor moves; quiet ticks may already have
    sys.stdout.write(''.join(out))
    sys.stdout.flush()
    if not out: return False
    if out:
        try: os.remove(held_file)
        except OSError: pass
        try:
            tmp = last_file + '.tmp.' + str(os.getpid())
            with open(tmp, 'w') as f: f.write('%.3f\n' % time.time())
            os.replace(tmp, last_file)
        except OSError: pass
    return True

def cursored():
    # An empty batch is never delivered (owner 2026-12-03: 5 of 62 manager wakes were its own waiter returning nothing): when the filter ended
    # or the loop broke with no line, wait again after a short pause instead of exiting.
    while not cursored_once(): time.sleep(1)

if filt and os.path.realpath(filt) != os.path.realpath(os.environ['MANAGER_WAIT_DEFAULT_FILTER']): legacy()
else: cursored()
PY
