#!/usr/bin/env python3
"""Record which docs a command really opens (manager 2026-11-29: a doc reader is a test that opens the file at run time).

usage: doc-reads.py <repo dir> <out.json> -- <command...>

Watches every directory of <repo dir> that holds a doc (.md) with inotify (no root, no strace), runs <command> in <repo dir>,
then writes {"exit": n, "files": [...docs opened], "dirs": [...doc directories opened or listed], "complete": bool} and exits
with the command's code. A directory is listed when a test reads it (readdir, glob, walk): then a doc added to or removed
from it is read too. complete=false (watch limit reached, queue overflow) means unknown: the lane re-tests as usual.
"""
import ctypes, json, os, select, struct, subprocess, sys

IN_OPEN, IN_ISDIR, IN_Q_OVERFLOW = 0x20, 0x40000000, 0x4000
SKIP = {'.git', 'node_modules', '__pycache__', '.venv', 'venv', 'dist', 'build'}


def doc_dirs(root):
    out = []
    for d, subs, files in os.walk(root):
        subs[:] = [s for s in subs if s not in SKIP]
        if any(f.endswith('.md') for f in files):
            out.append(d)
    return out


def main():
    if '--' not in sys.argv or sys.argv.index('--') != 3:
        sys.exit(__doc__)
    root, out_file, cmd = os.path.abspath(sys.argv[1]), sys.argv[2], sys.argv[4:]
    fd, complete, wd_dir = -1, False, {}
    try:   # any failure to watch only makes the answer unknown: the command itself always runs
        libc = ctypes.CDLL('libc.so.6', use_errno=True)
        fd = libc.inotify_init1(os.O_NONBLOCK | os.O_CLOEXEC)
        complete = fd >= 0
        for d in (doc_dirs(root) if complete else []):
            wd = libc.inotify_add_watch(fd, d.encode(), IN_OPEN)
            if wd < 0:
                complete = False   # watch limit: say unknown rather than miss a reader
                break
            wd_dir[wd] = os.path.relpath(d, root)
    except Exception:
        complete = False
    files, dirs = set(), set()

    def drain():
        nonlocal complete
        while True:
            try:
                buf = os.read(fd, 1 << 16)
            except BlockingIOError:
                return
            i = 0
            while i < len(buf):
                wd, mask, _c, n = struct.unpack_from('iIII', buf, i)
                name = buf[i + 16:i + 16 + n].rstrip(b'\0').decode(errors='replace')
                i += 16 + n
                if mask & IN_Q_OVERFLOW:
                    complete = False
                    continue
                d = wd_dir.get(wd)
                if d is None:
                    continue
                if mask & IN_ISDIR and not name:
                    dirs.add(d)   # the directory itself was opened (listed)
                elif name.endswith('.md') and not mask & IN_ISDIR:
                    files.add(os.path.normpath(os.path.join(d, name)))

    proc = subprocess.Popen(cmd, cwd=root)
    while proc.poll() is None:
        if complete:
            r, _, _ = select.select([fd], [], [], 0.5)
            if r:
                drain()
        else:
            proc.wait()
    if complete:
        drain()
    code = proc.returncode if proc.returncode >= 0 else 128 - proc.returncode   # killed by a signal: the shell's code
    try:
        with open(out_file, 'w') as f:
            json.dump({'exit': code, 'files': sorted(files), 'dirs': sorted(dirs), 'complete': complete}, f, indent=1)
    except OSError:
        pass   # no record = unknown for the lane
    sys.exit(code)


if __name__ == '__main__':
    main()
