// The Brainstorm folder (owner 2026-12-31): every brainstorm session of Companion mode works in this one local git repository, so they
// share the same notes and memory. It stays on this machine: no remote, and a pre-push hook refuses a push.
import { mkdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

export const BRAINSTORM = 'brainstorm';   // the project name and the folder name

const RULES = `# Brainstorm

This folder is where the owner thinks aloud with you, often by voice from a phone. It holds ideas, not code.

- First read \`INDEX.md\` and the notes in \`notes/\` that touch the subject: build on earlier ideas and say when one comes back.
- Talk, do not build: react to the idea, add one idea or one doubt, end with one question. Short plain sentences, as they may be read aloud.
- Change no other project and start no other session unless the owner asks for it.
- Keep one note per subject in \`notes/<subject>.md\` (update it rather than adding a second one): the ideas, the decisions, the open
  questions, with the date. Keep one line per note in \`INDEX.md\`.
- Other brainstorm sessions may work here at the same time: stay on \`main\`, no branch and no worktree, commit only your own files by path.
- **Local only**: commit your notes, never add a remote, never push, no pull request, no integration lane. This replaces any general rule to push or merge.
- While you wait for the owner's answer, end with \`STATUS: needs-owner: <your question>\`. When the owner is finished, end with \`STATUS: done\`.
`;
const SEEDS = { 'AGENTS.md': RULES, 'CLAUDE.md': '@AGENTS.md\n', 'INDEX.md': '# Notes\n' };
const NO_PUSH = '#!/bin/sh\necho "The brainstorm folder is local only: not pushed." >&2\nexit 1\n';

// Creates what is missing and never overwrites a file. git = (args, cwd) => Promise. -> the folder
export async function ensureBrainstormFolder(dir, git) {
  await mkdir(join(dir, 'notes'), { recursive: true });
  const add = (file, text, mode) => writeFile(join(dir, file), text, { flag: 'wx', mode }).then(() => true, (e) => { if (e.code === 'EEXIST') return false; throw e; });
  if (!existsSync(join(dir, '.git'))) await git(['init', '-q', '-b', 'main'], dir);
  await mkdir(join(dir, '.git', 'hooks'), { recursive: true });
  await add(join('.git', 'hooks', 'pre-push'), NO_PUSH, 0o755);
  const fresh = [];
  for (const [file, text] of Object.entries(SEEDS)) if (await add(file, text)) fresh.push(file);
  if (fresh.length) {
    await git(['add', '--', ...fresh], dir);
    await git(['-c', 'user.name=mycodebox', '-c', 'user.email=mycodebox@localhost', 'commit', '-q', '-m', 'Set up the brainstorm folder', '--', ...fresh], dir);
  }
  return dir;
}
