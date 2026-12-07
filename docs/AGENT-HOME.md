# Agent home (shared-infra phase 1)

One home for the agents that run on the owner's hosts. This page covers what is built now: the skills links
every agent reads, the openclaw sync host, and the VirtualPyTest MCP token kept outside `~/.claude.json`.
The full plan (vault, memory MCP, rules renderer) stays in the shared-infra session's plan; this is step 1.

## Skills reach every agent

`~/.claude/skills` is the one source (git, synced through the bare hub on codebox). The other agents read the
same folders through symlinks, never copies, so a new or edited skill arrives with the next sync:

| Agent | Folder |
|---|---|
| Claude Code | `~/.claude/skills` (the source) |
| Codex | `~/.codex/skills` |
| MiniMax | `~/.minimax/skills` |
| Hermes bots | `~/hermes/shared/skills` (the `external_dirs` entry of every profile, on the openclaw VM) |

Codex's own `.system` folder and the hidden folders (`.trash`, `synced/`) are never touched.

`scripts/agent-skills-link.js` creates and checks the links. It is idempotent and safe to run every time:

```bash
node scripts/agent-skills-link.js            # what is missing or in the way, change nothing
node scripts/agent-skills-link.js --apply    # create the missing links
node scripts/agent-skills-link.js --apply --replace   # also move a real folder of the same name to *.local-bak-<date>
```

A target whose agent home is absent is skipped (that agent is not on this host), and so is a skill that is itself a
symlink into another repo the host lacks: openclaw has no `~/virtualpytest` checkout, so `vpt-3d`, `vpt-esp-idf`,
`vpt-flappy-web` and `vpt-custom-page` do not reach its agents (49 of the 53 skills do). `skills-sync.sh` calls the
installed copy (`~/.local/bin/agent-skills-link.mjs`) after every sync, so the links stay current by themselves;
on a host without that file the sync script runs the same simple loop itself.

## Shared skills and project skills (2026-12-07)

Claude Code lists every skill of `~/.claude/skills` in each session, inside a budget (about 1% of the context;
`skillListingBudgetFraction: 0.02` in `~/.claude/settings.json` doubles it on the Mac and codebox). Past it, the
descriptions are dropped and those skills never trigger. So the skills repo has two kinds:

| Kind | Where in the skills repo | Listed to Claude |
|---|---|---|
| Shared (harness, infra, deploy, media, UI rules) | top level, `<skill>/SKILL.md` | every session, on every host |
| Project | `.projects/<repo>/<skill>/SKILL.md` | only in a session started in `~/<repo>` or one of its git worktrees |

Today: 20 shared skills; 32 under `.projects/virtualpytest`, one each under `.projects/konto` and `.projects/kozy`.
Each sync links every project skill into `<checkout>/.claude/skills/` of the main checkout and of every worktree
(untracked: the repo's own ignore, else its local `info/exclude`) and drops links that no longer resolve. Codex,
MiniMax and Hermes have no listing budget, so they still get every skill. The full per-skill list is in the skills
repo's `.sync/README.md` (and on the agent-home page).

## Sync hosts

The skills repo syncs every 30 min on the Mac (launchd), codebox (systemd user `skills-sync.timer`, remote =
the local bare hub) and the openclaw VM (systemd user `skills-sync.timer`, remote = `codebox:git/agent-home.git`
over the LAN). The bare hub is `codebox:~/git/agent-home.git`; the old name `claude-skills.git` is kept as a
symlink so a checkout that still names it goes on working.

Each host pulls, merges (never rebases), pushes, and then links the skills into the other agents' folders.
A merge conflict stops every later run until a human resolves it (`.sync/README.md` in the skills repo).

## The VirtualPyTest MCP token

The MCP entry used to hold the bearer token in plain text in `~/.claude.json`. It now holds a reference:

```
Authorization: Bearer ${VPT_MCP_TOKEN:-}
```

and the value lives in `~/.config/agent-home/secrets.env` (mode 0600, never synced, never printed).
`scripts/vpt-mcp-token-env.js` moves the entries (through `claude mcp`, never by hand):

```bash
node scripts/vpt-mcp-token-env.js            # list the entries that still hold the token
node scripts/vpt-mcp-token-env.js --apply    # write the secret file, set the reference
```

When every entry shares the token the file gets `VPT_MCP_TOKEN`; different tokens get one variable per server
(`VPT_MCP_TOKEN_VIRTUALPYTEST_PROD`, ...).

The variable must be in the environment of the `claude` process. `cbsession` sources the same file before it
starts a session, so dashboard sessions resolve the reference. A manual shell needs:

```bash
set -a; . ~/.config/agent-home/secrets.env; set +a
```

The Mac runs the same script: its `~/.config/agent-home/secrets.env` holds the token (0600), its MCP entry holds the
reference, and `~/.zshrc` sources the file for a manual shell. codebox reaches the Mac as
`joachimndoye@macbook-pro-de-joachim` (the codebox key was authorized once by the Mac's own sync run). The same
links are in place there: Codex and MiniMax each read the 54 shared skills, with MiniMax's own skills left as real
folders.

Tests: `test/agent-skills-link.test.js`, `test/vpt-mcp-token-env.test.js`, `test/cbsession.test.js`.
