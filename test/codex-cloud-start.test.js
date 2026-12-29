// scripts/codex-cloud-start names the task, finds its id and logs it: git, codex and tmux are stubs, nothing leaves the host.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeTmp } from '../scripts/tmp-mark.js';

const SCRIPT = fileURLToPath(new URL('../scripts/codex-cloud-start', import.meta.url));

function run(t, args, { branch = 'b', tip = 'abc', ancestor = false, quota = false, same = false, removed = false, env = {} } = {}) {
  const dir = makeTmp('codex-cloud-start-');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const stub = (name, body) => writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  stub('git', `case "$1 $2" in "rev-parse --abbrev-ref") echo ${branch} ;; "rev-parse HEAD") echo abc ;; "ls-remote origin") printf "${tip}\\tr\\n" ;; "fetch -q") ;; "merge-base --is-ancestor") exit ${ancestor ? 0 : 1} ;; *) echo https://example.invalid/repo.git ;; esac`);
  if (removed) {   // the installed CLI lost `cloud` (0.175.0+); the npm stub installs the older one
    writeFileSync(join(dir, 'codex-new'), '#!/bin/sh\necho "error: unrecognized subcommand" >&2; exit 2\n', { mode: 0o755 });
    stub('npm', `echo "$@" > "$STUB_DIR/npm-args"; while [ "$1" != --prefix ]; do shift; done; mkdir -p "$2/node_modules/.bin"; cp "$STUB_DIR/codex" "$2/node_modules/.bin/codex"`);
    env = { CODEX_BIN: join(dir, 'codex-new'), XDG_DATA_HOME: join(dir, 'data'), ...env };
  }
  stub('codex', `case "$1 $2" in
    "cloud list") if [ -f "$STUB_DIR/started" ] && [ "${same ? 1 : 0}" = 0 ]; then printf '{"tasks":[{"id":"task-new"},{"id":"task-old"}]}'; else printf '{"tasks":[{"id":"task-old"}]}'; fi ;;
    "cloud exec") if [ "${quota ? 1 : 0}" = 1 ]; then echo 'Error: http error: create_task failed: 429 Too Many Requests; body={"detail":"Usage limit exceeded"}' >&2; exit 1; fi
      touch "$STUB_DIR/started"; cat > "$STUB_DIR/prompt"; printf 'submitted\\n' ;;
  esac`);
  const r = spawnSync('bash', [SCRIPT, '-C', dir, ...args], { encoding: 'utf8', env: { ...process.env, HOME: dir, STUB_DIR: dir, GHOSTY_STATE_DIR: dir, MYCODEBOX_SESSION: 'test', ...env, PATH: `${dir}:${process.env.PATH}` } });
  let prompt = null;
  try { prompt = readFileSync(join(dir, 'prompt'), 'utf8'); } catch { /* refused before a start */ }
  return { ...r, prompt, dir };
}

test('codex-cloud-start starts one task on the default environment and prints JSON', (t) => {
  const r = run(t, ['-t', 'fix the docs']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.prompt, 'fix the docs');
  assert.deepEqual(JSON.parse(r.stdout.trim()), { ok: true, id: 'task-new', env: 'mycodebox', branch: 'b' });
  const line = JSON.parse(readFileSync(join(r.dir, 'cloud-sessions.jsonl'), 'utf8').trim());
  assert.equal(line.kind, 'codex'); assert.equal(line.id, 'task-new'); assert.equal(line.url, null);
  assert.equal(line.task, 'fix the docs'); assert.equal(line.base, 'b'); assert.equal(line.label, 'task-new');
});
test('codex-cloud-start takes -e, then the cloud-env file', (t) => {
  assert.equal(JSON.parse(run(t, ['-e', 'other', '-t', 'x']).stdout.trim()).env, 'other');
  const dir = makeTmp('codex-env-');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, '.codex'), { recursive: true });
  writeFileSync(join(dir, '.codex', 'cloud-env'), 'from-file\n');
  const r = run(t, ['-t', 'x']);
  assert.equal(JSON.parse(r.stdout.trim()).env, 'mycodebox');   // this stub HOME is the run dir, not the env dir
  const r2 = run(t, ['-t', 'x'], { env: { HOME: dir } });
  assert.equal(JSON.parse(r2.stdout.trim()).env, 'from-file');
});
test('codex-cloud-start refuses a bad environment, a task starting with -, and a branch not pushed as is', (t) => {
  for (const [args, opts, code, re] of [
    [['-e', 'a b', '-t', 'x'], {}, 2, /environment/],
    [['-t', '--dangerously-bypass'], {}, 2, /must not start/],
    [['-t', 'x'], { tip: 'other' }, 1, /not pushed as is/],
  ]) {
    const r = run(t, args, opts);
    assert.equal(r.status, code, args.join(' '));
    assert.match(r.stderr, re);
    assert.equal(r.prompt, null);
  }
});
test('codex-cloud-start reports the plan quota refusal and starts nothing', (t) => {
  const r = run(t, ['-t', 'x'], { quota: true });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Usage limit exceeded/);
  assert.equal(r.prompt, null);
});
test('codex-cloud-start refuses to guess when no new task id appears', (t) => {
  const r = run(t, ['-t', 'x'], { same: true });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /no task id was found/);
});
test('codex-cloud-start installs the last CLI with `cloud` when the installed one dropped it', (t) => {
  const r = run(t, ['-t', 'x'], { removed: true });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout.trim()).id, 'task-new');
  assert.match(readFileSync(join(r.dir, 'npm-args'), 'utf8'), /@openai\/codex@0\.174\.0/);
});
