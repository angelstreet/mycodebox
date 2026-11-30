// Ends a test's private tmux server once the test process is gone, however it ended. A run that is cut off (a time out's SIGKILL, a dashboard
// restart stopping the lane's run) never reaches after(), and a tmux server is its own daemon: it stayed (2026-11-30). So the watcher runs
// outside this process group. No TMPDIR and cwd /: test-run's leftover sweep must not end it before it has acted.
// Call it before the first new-session.
import { spawn } from 'node:child_process';
import { join } from 'node:path';

export function reapTmuxWhenGone(socket) {
  const tmuxDir = process.env.TMUX_TMPDIR || '/tmp';
  spawn('sh', ['-c', 'while kill -0 "$1" 2>/dev/null; do sleep 1; done; tmux -L "$2" kill-server 2>/dev/null; rm -f "$3"', 'reap-tmux',
    String(process.pid), socket, join(tmuxDir, `tmux-${process.getuid()}`, socket)],
  { cwd: '/', env: { PATH: process.env.PATH, TMUX_TMPDIR: tmuxDir }, detached: true, stdio: 'ignore' }).unref();
}
