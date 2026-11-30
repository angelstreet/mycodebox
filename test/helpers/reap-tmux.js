// Ends a test's private tmux server once the test process is gone, however it ended. A run that is cut off (a time out's SIGKILL, a dashboard
// restart stopping the lane's run) never reaches after(), and a tmux server is its own daemon: it stayed (2026-11-30). So the watcher runs
// outside this process group. No TMPDIR and cwd /: test-run's leftover sweep must not end it before it has acted.
// Call it before the first new-session. tmuxDir: for a test that gives tmux its own TMUX_TMPDIR (socket 'default' there). The watcher ends the
// server by its socket path (-S), never by name: with a removed TMUX_TMPDIR, tmux 3.3a falls back to /tmp, where 'default' is the live server.
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export function reapTmuxWhenGone(socket, tmuxDir) {
  if (socket === 'default' && !tmuxDir?.startsWith(`${tmpdir()}/`)) throw new Error("reapTmuxWhenGone('default') needs the test's own temp TMUX_TMPDIR");
  const path = join(tmuxDir || process.env.TMUX_TMPDIR || '/tmp', `tmux-${process.getuid()}`, socket);
  spawn('sh', ['-c', 'while kill -0 "$1" 2>/dev/null; do sleep 1; done; tmux -S "$2" kill-server 2>/dev/null; rm -f "$2"', 'reap-tmux',
    String(process.pid), path],
  { cwd: '/', env: { PATH: process.env.PATH }, detached: true, stdio: 'ignore' }).unref();
}
