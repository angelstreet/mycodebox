# The Map view: how it is built, what it shows, what is left

The **Map** entry of the More menu draws a project: the routines that run, the skills the agent owns, the
files, the tests, the docs and the sessions running right now — with the edges between them.

A **workspace is a repo**, so there is one map per project. The sheet starts on the workspace the dashboard
is filtered to, and the chips above the picture switch to another project's tree. A global map of one repo
would say nothing about the repo the owner is actually working in.

This page explains what it is for, how it is put together, what it shows today, what is still missing and
what is worth doing next. The code side of it lives in `brain.js` (the builder), `agent-skills.js`,
`project-maps.js`, `map-worker.js`, `harness.js`, `public/map-view.js`, `public/map-graph.js`,
`public/project-names.js` and three routes in `server.js`; the code map of the repository itself is
[MAP.md](MAP.md), the route reference is
[REFERENCE.md](REFERENCE.md#the-map-files-skills-routines-and-how-they-link), and **the worklog of the
whole map effort — every step we took and why — is [MAP-HISTORY.md](MAP-HISTORY.md)**.

## Why it exists

Two questions, one answer:

1. **The owner asked for a picture.** Not a 3D scene, not an animation: a graphic view of the files, the
   skills and the routines, and of how they link to each other (a skill against the files it owns, a routine
   against the script it runs, a session against the work it does).
2. **A map that cannot go stale.** The signpost of this repository is the "Code ownership map" table of
   [MAP.md](MAP.md), but a table written by hand drifts: files move, are renamed, or are simply never
   claimed. The MAPS guide this idea came from keeps its map honest with a nightly check. Here the map is
   **generated from the tree itself**, so the drift is visible instead of silent.

The rule the whole thing follows: **every edge is read from a real file, never typed in by hand.** A systemd
`ExecStart` says a timer runs a script; an `import` says a file uses another; a test says which module it
covers; a doc says which file it documents. Nothing about the links is an opinion, so the map cannot lie
about the code.

## The repo and the dashboard it draws (the context)

**mycodebox** is a mobile-first control room for AI coding sessions running as tmux panes on one host. Node
20+, ES modules, **one** runtime dependency (`ws`), **no build step**: `server.js` serves `public/` as it is.
Access is Tailscale-only; there is no login, the tailnet is the gate.

The parts a map has to make sense of:

| Part | Where | What it is |
|---|---|---|
| The server | `server.js` (~200 KB), `api-extras.js`, `*-routes.js` | HTTP + WebSocket routes, tmux capture and send, the static file server |
| The AI manager | `manager.js`, `router.js`, `stall.js`, `triage.js`, `jev-breaker.js` | classifies a stopped session, proposes an answer, decides merges and deploys, and writes the decision journal |
| The V2 task engine | `orchestration/` | an opt-in task engine: worktrees, a goal loop, a scheduler, a lease authority, a verifier, a scorecard |
| The dashboard | `public/` | the browser app: the session grid, the reader, the send dock, and one sheet per feature (Leases, Integration, History, Usage, Voice, Harness, Decisions) |
| The routines | `systemd/` | the timers and services that run on the box: the daily checks, the health watchdog, the manager watch and the nightly fresh start, the disk cleanup and sweep, the bug drain, the RTSP nightly run |
| The ops scripts | `scripts/` | what the timers and the owner run by hand: `daily-checks.js`, `manager-fresh.sh`, `health-watch.js`, `cbsession`, `integrate`, `vpt-lease`, the guards |
| The agent skills | `agent-skills.js`, `claude-plugin/ghosty-reporter/` | the skill packages the agents have: the ones in the agent home (`~/.claude/skills`, `~/.minimax/skills`, `~/.codex/skills`) and the reporter plugin in this checkout, whose hooks report a turn to the dashboard |
| The signposts | `docs/` | `README.md` (index), `MAP.md` (code map), `REFERENCE.md` (route and behaviour reference), `CONTRACT.md` (agent contract), `USAGE.md` (the owner guide) |
| The tests | `test/` | one file per concern, and a browser suite under `test/browser/` |

Two facts explain most of the shape of the map: **the dashboard is phone-first** (a grid of session cards,
sheets that open from the More menu), and **the signpost is already in the repository** — the areas of the
map are read from `MAP.md`, not invented.

## How it is built

```text
the checkout on the box
  -> brain.js  buildBrain({root})        the repo map: nodes + links, read out of the tree
                agent-skills.js           the skills of the agent home, which the walk never sees
                mergeSessions(map, ...)   the live layer: the sessions running right now
  -> map-worker.js                        the build runs in a worker thread (a big tree is seconds)
  -> project-maps.js                      one cache per project, 60 s, a warm-up when the server starts
  -> server.js GET /api/map?project=      one JSON answer per project (~120 KB gzipped)
  -> public/map-view.js                   the words: the area list, the relations of the selection, the search
  -> public/map-graph.js                  the picture: the layout, the names, the marking, and the sheet itself
  -> the More menu > Map                  the sheet the owner opens
```

### `brain.js` — the builder

Pure over the checkout, so a test asserts on it without a server running (`buildBrain({root})` returns
`{nodes, links, areas, stats}`).

- **The walk.** Every tracked file, minus the dependency trees, the build output, the private keys
  (`certs/`), the test fixtures and the design images. Pictures and binaries are not in the map.
- **The skills.** The walk never sees them: a skill is a capability package in the **agent home**
  (`~/.claude/skills`, `~/.minimax/skills`, `~/.codex/skills`), not in this checkout. `agent-skills.js`
  reads them from there — the name, the description, and the repo files each `SKILL.md` names, which
  become **uses** edges. One plugin directory in the checkout (`claude-plugin/ghosty-reporter/`) is a
  skill too, and it **ships** the files it owns. A project's own skills are read from its tree as well: every
  `SKILL.md` and every YAML file in a `skills/definitions/` folder, unless git ignores it. They sit in the
  **Project skills** area, with the same **uses** edges.
- **The kind.** Where a file lives decides what it is: `systemd/*.timer|*.service` → *routine*, a plugin
  directory → *skill*, `scripts/**` → *script*, `test/*.test.js` → *test*, `public/**` → *view*, the
  server-side modules → *core*, `*.md` → *doc*. The **root** node is the repository itself, and the
  **harness** is a node of its own: the documents that say how an agent works here (`AGENTS.md`,
  `docs/CONTRACT.md`, `docs/STATUS-TABLE.md`) **govern** those documents and the checkout. That is also what
  the More menu calls them: the page used to read *Rules*, it reads **Harness** now, and the same three
  documents are what the harness node holds.
- **The areas.** The "Code ownership map" table of `MAP.md`, first column = the concern, second = the
  entry points, third = the tests. A directory entry point (`scripts/`) claims every file under it. Only
  that one table is read: `MAP.md` holds other tables whose columns are not areas.
- **The edges.** `runs` (a systemd `ExecStart`, a timer → its service → the script), `ships` (a plugin → its
  files), `imports` (a source file → what it imports), `covers` (a test → the module it imports, or the one
  its name says), `documents` (a doc → the files it names), `works in` (a session → this checkout),
  `governs` (the harness → its three documents and the checkout), `uses` (a skill of the agent home → the
  repo files its `SKILL.md` names).
- **The live layer.** `mergeSessions(map, sessions)` adds the sessions running right now. A session is not a
  file, so it cannot be read out of the tree: what is linked honestly is the script whose name the session
  carries (`mm-manager` → `scripts/mm-manager.sh`) and the checkout it works in. A session that matches no
  script still shows up — it is a session, and the owner should see it.

### The routes

| Route | What it answers |
|---|---|
| `GET /api/map?project=<name>` | the map of that project: `{nodes, links, areas, stats}`, plus `ok`, `project`, `refreshing` and `builtAt`. Cached per project for 60 s. Without the parameter it is this server's own project. While a project is being drawn the answer is `{building: true}` and the page asks again every 1.5 s; while a fresher picture is being drawn the answer carries `refreshing: true` and the page takes it 5 s later |
| `GET /api/map/file?path=<repo-relative>&project=<name>` | one file's text, read in that project's checkout, for the card's **open** button. Read-only: `.env`, `certs/` and any path outside the checkout are refused |
| `GET /api/map/projects` | the projects that can be mapped: this server's own, the ones the running sessions work in, and the checkouts of the home folder. The page does not read it — the project chips come from the session list (`mapProjects()` in `public/app.js`) |

The map **stores nothing**: it reads the tree and answers. The dashboard rule "show, don't store" holds —
if the map died, nothing would be lost, because every fact still sits in a file the owner owns.

**It is kept between openings.** The map is a picture of a tree that rarely moves, so the page keeps it: the
sheet shows the copy it already has at once — the drawn picture is not drawn again — and a fresh one is
fetched in the background once that copy is older than 60 s, the window the server keeps its own copy for.
The Harness sheet does the same.

**It keeps one height.** The sheet carries `map-sheet`: `height:min(86dvh, 860px)` whatever it holds — the
*drawing the tree…* note, the picture, a filtered list. A content-sized sheet opened small and jumped to full
height once the picture arrived; switching project no longer reopens the sheet either, it swaps the picture in
place.

**And it is drawn when the server starts.** A restart empties the server's cache, so without this the first
opening of the Map sheet would wait for the tree to be read (0.7 s for this repository, 6 s for a big one)
and the page would show *drawing the tree…* until the answer was ready. The server now draws the maps in
the background at boot (`warmMaps`, `server.js`): the build runs in a worker thread, the server answers
while it happens, and the first opening finds a picture. The projects it draws are the server's own and
the ones the running sessions work in — the whole home folder is not drawn, because 30+ checkouts would be
minutes of CPU on every restart for maps nobody opens. `GHOSTY_MAP_WARM=off` turns the warm-up off.

Nothing is written down: the map is still read out of the tree. It is only read earlier.

### `public/map-view.js` — the words

What a picture cannot say. Pure builders over the answer of `GET /api/map`, so a test asserts on them without
a browser.

- **The area list** (`areaRows`, `areaListHtml`). One line per area: its colour, its name, how much it holds
  and its three biggest kinds in words. It is the index of the picture (the picture draws the same areas as
  clusters) and the legend of its colours. Search removes the areas that hold no match, and a **kind chip
  leaves only the areas that hold that kind**, counted in that kind. Nothing is dimmed — a dimmed line is
  still a line of faint text, and a phone cannot read it. Click the chip again to bring every kind back.
  The three kinds are one run of text on the right of the line: what does not fit is cut with an ellipsis,
  and the title of the run holds all three.
- **The relations** (`relationsHtml`). The selected node in words: what leads into it, what it leads to,
  capped at 12 per side with the rest counted, and an **open** button that reads the file through the
  read-only route. A relation is one line — the name never wraps, the folder is cut with an ellipsis and its
  title holds the whole path — and the links are a block of their own, so a phone can put the areas between
  the name and them.
- **The search rule** (`nodeMatches`). The name, the path or the id of a node; the picture uses the same
  rule, so the list and the picture always hold the same nodes.

No canvas, no animation, no d3, no new dependency, no build step: the same rules as the rest of the app.
The line under the chips — `N nodes · N links · built <time>` — is `stats` and `generatedAt` of the answer.

### `public/map-graph.js` — the picture, and the sheet

The sheet is **one picture, the words of the selected node and the list of the areas**. There is no second
view to switch to: the shape and the index are on the screen together, and one selection drives both.

- **The layout is computed, never stored.** `layoutGraph(data)` places one cluster per bucket (a line of the
  area list), the biggest first, on shelves as wide as the square root of their area — so the picture is
  roughly square and a phone can fill its screen with it. Inside a cluster the nodes sit on a sunflower
  spiral ordered by kind: the code in the middle, the tests and the docs as a halo around it. The same map
  always draws the same picture.
- **A filter hides, a selection marks.** A kind chip isolates its kind and the search hides what does not
  match, and a cluster that holds nothing of what is shown is not drawn at all. A **selection is not a
  filter**: the whole picture stays, and the selected node carries a ring, its neighbours a lighter one and
  its links a stronger line. The eight relations sit behind one **relations** control; a relation that is off
  is dashed and hollow, not dimmed.
- **Something is always selected** (`pickSelection`). The sheet selects the most linked node of the first
  area the filter leaves, and replaces a selection the filter has hidden, so the words never describe
  something the picture does not show and the sheet never opens on an empty panel.
- **The overview names the areas that matter** (`placedLabels`). Names are laid out in screen space, biggest
  cluster first, and a name is drawn only when it fits inside the picture and touches no name already drawn;
  the area of the selected node is always named. A name keeps its size on screen whatever the zoom.
- **The column beside the picture has two regions.** The words of a node can be long (the default node has 94
  links), so they are capped at 55 % of the column and scroll inside their own region, and the areas take what
  is left: the index is never pushed out of sight by a long list of links. On a phone the page scrolls instead
  of a region inside it, and the order becomes the name and badges of the node, then the areas, then what it
  links to — the picture already shows the links. With a finger, every control of the sheet is 44 px tall.
- **It reads on a phone.** One finger pans, two fingers zoom, the wheel zooms on a desktop, and `fit` brings
  the whole picture back; a kind chip fits what is left of the picture. A search that leaves a handful of
  hits brings them close enough to read, and picking a node frames what it links to. A resize shows again what
  the picture was last asked to show. On a phone the picture sits on top and the words under it; on a wide
  screen they sit side by side.

Plain SVG again: no canvas, no animation, no d3, no new dependency.

## What it shows today

The measurement lives in **one** place, the worklog:
[MAP-HISTORY.md](MAP-HISTORY.md#what-the-map-measures-today) holds the reading of 2026-12-05 — 1 462
nodes, 6 209 links, 108 areas, 610 files the signpost does not claim, 51 skills. This page used to carry a
second table (1 333 / 5 874 / 99 / 573, one skill) taken at `ebb9f007c9af`, before the agent skills and the
per-project work landed; it is removed rather than kept in step, because two tables on two pages drift.

Read it like this: `ghosty-daily-checks.timer` **runs** `ghosty-daily-checks.service`, which **runs**
`scripts/daily-checks.js`; `server.js` is **run by** `ghosty-sessions.service`, **imports** 180 files
(`manager.js`, `stall.js`, `integration-lane.js`, `owner-asks.js` among them) and is **documented by** 41
files; `mm-manager` (the running session) **runs** `scripts/mm-manager.sh`; the **harness** **governs**
`AGENTS.md`, `docs/CONTRACT.md`, `docs/STATUS-TABLE.md` and the checkout itself; a **skill** **uses** the
repo files its `SKILL.md` names.

The agent skills are read from the home folder, so their number is the number of packages the host has
(50 on the box at that reading, plus the plugin in this checkout), not a number this repository decides.

## What is left (the honest list)

### A. The map's own gaps

1. **610 files are not in the signpost** (the reading of 2026-12-05). The ownership table claims the entry
   points of each concern, not every helper. The area list shows which folders they sit in — that is the
   work list for the next `MAP.md` pass.
2. **The area names are sentences.** "Cloud sessions (Claude Code on Anthropic VMs): `scripts/cloud-setup.sh`
   (npm ci, Node 24)" is a useful sentence and a useless row label; the map shows a truncated version.
3. **"Views" is a location, not a role.** Eleven files in `public/` are imported *by the server*
   (`manager.js` imports `public/policy.js`, `public/ask-model.js`, `public/buttons.js`,
   `public/platforms.js`; `handoffs.js` imports `public/platforms.js`; …). They are shared logic, not
   screens, and the column hides that.
4. **A doc edge is not an ownership edge.** "This doc mentions that file" is true; "this doc owns that
   file" is not the same thing, and nothing in the tree says which.
5. **The session layer is thin.** It links a session to the script it runs and to the checkout. It does not
   link a session to its branch, its worktree, its task or its lease — the data exists in the status payload,
   the map does not use it yet.
6. **The V2 task engine is invisible.** `orchestration/` shows up as core modules, but the tasks, their
   events and their leases (the live state of the engine) are not in the map.
7. **No nightly check yet.** The guide's "a small check runs every night" is the missing piece: the map
   knows every path in the tree, so a check that a path in `MAP.md` still exists is nearly free.
8. **Doc edges are capped** at 60 files per document (`maxDocLinks` in `brain.js`, sorted by how often the
   document names the file), and the routes cap the file text at 200 KB.
9. **The picture is drawn in the browser.** The layout is computed on the phone from the JSON answer and
   every node is an SVG element. It has been drawn for this repository (about 1 500 nodes) and for
   VirtualPyTest (4 933); nothing bigger has been tried, and a repo an order of magnitude larger would need
   a cap or a canvas.

### B. What was already red on `main`

The changed-only selection on this machine reported 37 failing tests. All but one were reproduced on a
pristine `origin/main` checkout; the one that was not was mine. They fall into three groups.

**1. Fixed in the same branch (they were real)**

| Failure | What it says | Why it was real |
|---|---|---|
| `test/health-watch.test.js` — "every temp folder of test/ and scripts/ is made with the shared mark" | the new test made its folder with `mkdtempSync` instead of `makeTmp` (`scripts/tmp-mark.js`) | the cleanup would never have removed the folder |
| `test/test-run.test.js` — "select: every browser file of this repo is reached by some test" | `test/browser/dropdown_overlay.py` was named by **no** test, so the changed-only selector could not map a change in it | the browser check of the dropdown rule could never be selected; the node test now names it, as the sibling pairs do |
| `test/idle-waiting-status.test.js` — "server.js promotes a recent idle pane ending on a waiting STATUS to done" | the test grepped `server.js` for a source pattern that the code no longer has | the rule still holds (the code now takes the codex slice into account); only the assertion was brittle |
| `test/opencode.test.js` — "an upload reaches an OpenCode session as a plain path…" | the test grepped `server.js` for `agent === 'opencode' ? mentionAsPath(prompt) : prompt` | the rule still holds (openrouter got it too); only the assertion was brittle |

**2. Fixed since (they were real)**

| Failure | What it tests | Why it was real |
|---|---|---|
| "plugins: a left process that holds the output pipe, or a child deaf to the cut, delays the runner only briefly" | the plugin-test runner cuts a process that ignores the kill signal | the assertion reads `/proc` to find the holder, and the runner reads it too; the test now skips where there is no `/proc`, like its sibling |
| "npm test runs the plugin tests when a plugin file changes, also with no node test picked, and a red one fails the run" | the plugin tests appear in the run summary | `scripts/test-run.js` compared its entry path raw: on macOS `/tmp` is `/private/tmp`, so the guard never matched and the script did nothing, printing no summary at all. It now compares the real path (`scripts/is-entry.js`) |
| "TEST_ALSO: the named test files run besides the changed-only pick, and the run says so when it ends" | the extra files run and the summary says so | the same entry guard: the run printed nothing, so the summary line was never there |
| "F8: no root module or script names a bypass flag (launch-config.js is the one detector)" | the bypass switches are named in one place only | `scripts/resume-lost.mjs` named them itself (it landed that way in the `resume-lost-seats` merge). `launch-config.js` exports them now and the script takes them from there |

**3. Artefacts of running a Linux suite on this Mac — not product bugs**

| Failure | What the error says |
|---|---|
| `test/owner-words-gate.test.js`, `test/v2-server-wiring.test.js`, `test/viewer-snapshot-server.test.js`, `test/unified-routes.test.js`, `test/v2-r3-wire-verify.test.js`, `test/server-reply.test.js`, `test/send-confirm-wire.test.js`, `test/send-journal.test.js`, `test/disk-full-send.test.js`, `test/disk-guard-server.test.js`, `test/alt-scroll-server.test.js`, `test/new-session-seat-server.test.js` | `tmux: not found`. The guard is per test, not per file: the tests that need a tmux session skip where there is none, and the pure tests of the same file still run (a file that needed a tmux session crashed at import, so the whole file was red here) |
| `test/safe-restart.test.js` (12 assertions) | the restart guard reads `/proc/uptime`, which does not exist on macOS |
| `test/transcript-watch.test.js` | real `inotify`: macOS FSEvents arms its watcher a moment later, so the test waits for the watch to be live before the write |
| `test/ask-reply.test.js`, `test/send-journal.test.js` (the event filter) | `awk: unknown option -W` — BSD awk, not GNU awk |
| `test/found-bugs-enforce.test.js` | `${MODEL,,}` is a bash 4 substitution; this Mac has bash 3.2 |
| `test/launch-config.test.js` | `/var` is a symlink to `/private/var`: the test compares a resolved path with the unresolved one |
| `test/file-view.test.js` (2 assertions) | same `/private/var` cause, plus the macOS temp folder is not under `/tmp`: `realpath` moves the path out of `home` and `placeError` refuses it |

So: **every real problem that was found is fixed** (one of them mine, the rest already red on `main`), and
what is left is the suite meeting a Mac. **None of the failures is caused by the Map.**

### C. The rules this feature has to keep

- **No build step, no new dependency.** The map is plain files and plain SVG.
- **Read, never write.** The dashboard shows; the tree owns the truth.
- **One home per fact.** The areas come from `MAP.md`, so no second place claims them.
- **Nothing secret.** `.env` and `certs/` are not in the map and the file route refuses them.
- **The icons live in `public/icons.js`**, the tests live in `test/brain.test.js`, `test/agent-skills.test.js`,
  `test/project-maps.test.js`, `test/map-graph.test.js` and `test/harness.test.js`, and the docs that own the
  behaviour are [REFERENCE.md](REFERENCE.md#the-map-files-skills-routines-and-how-they-link) and
  [USAGE.md](USAGE.md#the-more-menu).
- **Nothing guards these two pages.** No test reads them, so a file list, a test count or a measurement
  written here drifts in silence. Keep the lists short, point at the code for the rest, and leave the
  numbers to the worklog.

## What is worth doing next (ranked)

1. **The nightly map check.** The map already knows every path in the tree; a check that each path claimed by
   `MAP.md` still exists, that every changed file still has an area, and that the ownership table names no
   file that is gone would close the guide's "a generated map, checked every night". It belongs in the
   existing daily-check runner (`scripts/daily-checks.js`), which already reports findings and wakes the
   manager.
2. **Claim the 610.** The area list shows them per folder; adding them to `MAP.md` is the next signpost pass,
   and it is the work that makes the map complete rather than merely informative.
3. **Bring the live state in.** The leases, the deploy queue, the V2 tasks and their events, and the
   sessions' branch and worktree: the status payload already carries them. That turns the map from "what the
   code is" into "what the box is doing".
4. **Let the owner mark the owning doc.** A one-line annotation (`owner: docs/REFERENCE.md` in the file's
   header) would turn "documented by 29 files" into "owned by REFERENCE.md", and would let the map answer
   "where does this belong?" instead of only "who talks about it?".
5. **A "what touches this file?" answer for the agents.** The map is already a JSON graph; a small tool
   (a session asks: which modules, tests, docs and routines touch this file?) would give the agents the
   two-hop answer the guide promises, without them grepping the tree.
6. **Filters worth having.** A "changed in the last week" view — the guide's timeline, in one column.
7. **Split the columns honestly.** Rename *Views* to *public/\** or move the eleven server-imported files
   into *Core*, so the column names say what the files do rather than where they sit.

## How to read the code

```text
brain.js                      the builder: buildBrain (the repo) + mergeSessions (the live layer)
agent-skills.js               the skills reader (the agent home, not the checkout)
harness.js                    the harness: its three documents, its label, its area
project-maps.js               the per-project cache, the worker build, the warm-up
map-worker.js                 the worker thread that draws a project
public/map-view.js            the words: indexMap, areaRows, areaListHtml, relationsHtml, nodeMatches, mapIsStale
public/map-graph.js           the picture and the sheet: layoutGraph, graphVisible, pickSelection, placedLabels, graphSvg, mountMapGraph
public/project-names.js       the name a project is known by (shared with the server)
server.js                     GET /api/map, GET /api/map/projects, GET /api/map/file, brainForProject, warmMaps
public/index.html             the More menu entry (#mapBtn)
public/app.js                 openMap(), loadMapFor(), openMapFile(): the sheet, the project chips, the "open" action
public/icons.js               the "map" glyph
public/style.css              the .map-* styles
test/brain.test.js            18 tests: the fixture, the real repository, the view
test/agent-skills.test.js     the skills reader
test/project-maps.test.js     the per-project cache, a real worker build, the warm-up
test/map-graph.test.js        the layout, the hiding rules, the names, the selection and the markup of the picture
test/harness.test.js          the harness documents and the harness node
docs/MAP.md                   the ownership table the areas are read from
docs/REFERENCE.md             the route and behaviour reference
docs/USAGE.md                 the owner guide (the More menu)
docs/MAP-HISTORY.md           the worklog: every step, and the current measurement
```

Run it: `node server.js` and open the More menu → **Map**. Rebuild the map alone:
`node -e "import('./brain.js').then(m => console.log(m.buildBrain({root: process.cwd()}).stats))"`.
