# The map: what we did, up to date

[Documentation index](README.md) · [How the map is built](MAP-VIEW.md) · [Code ownership table](MAP.md)

This page is the worklog of the **Map** view: every step we took, why we took it, what it changed and what
it measures now. It is the answer to "what did we actually do here?", and it is written so that a reader
who was not there can follow the argument without reading the commits.

The map itself is described in [MAP-VIEW.md](MAP-VIEW.md) (what it is for, how it is built, what is left).
[MAP.md](MAP.md) stays the code-ownership table the map reads its areas from. This page is the third
thing: **the history**.

The rule that held for all of it: **every edge is read from a real file, never typed in by hand.** A
systemd `ExecStart` says a timer runs a script, an `import` says a file uses another, a test says which
module it covers, a doc says which file it documents. Nothing about the links is an opinion, so the map
cannot lie about the code.

## The short version

| When | What | Why |
|---|---|---|
| 2026-12-04 | The map view: a matrix of areas × kinds, and a chain around the selected node | the owner asked for a picture of the repository, and a hand-written map drifts |
| 2026-12-04 | The live layer: the sessions running right now, and the script each one runs | a map of the code alone does not say what the box is doing |
| 2026-12-04 | **Rules → Harness**, and the harness becomes a node of the map | the documents that say how an agent works here are part of the repository, so they belong in its picture |
| 2026-12-04 | A **graph mockup** published as a page (`/p/map-as-a-graph/`) | to show the shape of the thing before committing to a layout |
| 2026-12-05 | The **agent skills** join the map | the skills live in the agent home, outside the checkout; the map walked the tree and never saw them |
| 2026-12-05 | The map **keeps its picture** between openings | every click on Map redrew the whole thing; the tree rarely moves |
| 2026-12-05 | **One map per project** (chips + per-project cache + a worker thread) | a workspace is a repo, so a global map mixes repos that have nothing to do with each other |
| 2026-12-05 | The dashboard and the server **name a project the same way** | the alias lived in two places and the map 404'd on the second project |
| 2026-12-05 | The kind chips **hide** the other columns, in the map list and in the graph mockup | a dimmed column is still a column of faint text; "show me only the skills" has to mean only the skills |
| 2026-12-05 | The server **draws the maps in the background when it starts** | a restart emptied the cache, so the first opening of the Map sheet waited for the tree to be read (0.7 s here, 6 s for a big one) and said *drawing the tree…* |
| 2026-12-06 | The **graph joins the Map sheet** (Matrix \| Graph), drawn from the live answer | the graph had been a static page with a baked layout; the owner asked for the visual representation in the product |
| 2026-12-06 | The live layer **names a session's project the way the cache does** | a session of an aliased project never reached that project's map |
| 2026-12-07 | The sheet is **one picture with the words and the areas beside it**; the matrix and the chain are gone | the owner found the map hard to read and hard to use: a kind chip left one wide column of unnamed dots, nothing was selected so the sheet opened on a blank panel, the picture had no names, and the answer to a click sat below the fold |

Every step went through the integration lane (branch → push → `integrate request` → the lane merges),
was deployed, and was verified on the live box. Nothing was merged by hand.

## Step 1 — the map view (2026-12-04)

**Branch** `feature/map-view` · **commits** `a017998f`, `0e3ee342`, `81b774a0` · **merges** `357b0246`
(`int-1a2403672a3784682`), `ebb9f007` (`int-1a24038a8b92c8bb5`)

The starting point was a question, not a specification: *show me this repository as a picture*. The
answer had to work on a phone, in the same browser app, with **no build step and no new dependency** —
the same rules as the rest of the dashboard. So: plain HTML, plain SVG, the one runtime dependency the
repository already had.

What landed:

- `brain.js` — the builder. `buildBrain({root})` walks the checkout and returns `{nodes, links, areas,
  stats}`. It is pure over the tree, so a test asserts on it without a server running.
- `server.js` — `GET /api/map` (one JSON answer, cached 60 s) and `GET /api/map/file?path=` (one file's
  text, read-only, for the card's **open** button).
- `public/map-view.js` — the picture: a **matrix** (one row per area, one column per kind, up to six
  dots per cell plus a count) and a **chain** (the selected node in the middle, what leads into it, what
  it leads to, every edge labelled) with the same thing again in words under it.
- The **More menu → Map** entry, its icon in `public/icons.js`, and the styles in `public/style.css`.
- `test/brain.test.js` — 17 tests over a fixture, the real repository and the view (15 at this step; the two
  that hold the chips-hide rule came with step 9).

The kind of a file is decided by where it lives: `systemd/*.timer|*.service` → *routine*, a plugin
directory → *skill*, `scripts/**` → *script*, `test/*.test.js` → *test*, `public/**` → *view*,
server-side modules → *core*, `*.md` → *doc*. The root is the repository itself.

The areas are **not invented**: they are the rows of the "Code ownership map" table in
[MAP.md](MAP.md) — first column the concern, second the entry points, third the tests. A directory entry
point claims every file under it. That is the whole rule: one home per fact, the map reads it, nobody
writes it twice.

## Step 2 — the live layer (2026-12-04)

**Commits** `0e3ee342`, `81b774a0`

A map of the code says nothing about the box. `mergeSessions(map, sessions)` added the sessions running
right now on top of the tree.

A session is not a file, so it cannot be read out of the tree. What is linked honestly: the script whose
name the session carries (`mm-manager` → `scripts/mm-manager.sh`) and the checkout it works in. The first
cut linked a session to *any* script that merely shared its name — `81b774a0` fixed that, so a session
points at the script it runs, not at a namesake.

A session that matches no script still shows up. It is a session, and the owner should see it.

## Step 3 — Rules becomes Harness, and the harness joins the map (2026-12-04)

**Branch** `feature/harness-page-and-map` · **commit** `518b08ed` · **merge** `8c848853`
(`int-1a24069ddb50b8257`)

The page used to read **Rules**. It reads **Harness** now, and the same change put the harness *into* the
map, because the harness is made of files in the repository: `AGENTS.md`, `docs/CONTRACT.md`,
`docs/STATUS-TABLE.md`.

- New `harness.js`: `HARNESS_FILES`, `HARNESS_ID`, `HARNESS_LABEL`, `HARNESS_NOTE`, and
  `HARNESS_AREA = 'The harness'`.
- `GET /api/harness` on the server; `/api/rules` kept as an alias so nothing else broke.
- `public/app.js`: `openHarness` wired to `#harnessBtn` (was `#rulesBtn`).
- `brain.js`: a **harness** node, and a new edge kind **governs** — the harness governs those three
  documents and the checkout itself.
- `public/map-view.js`: `KIND_ORDER` starts with `harness`, `KIND_LABEL.harness = 'Harness'`,
  `HOW_LABEL.governs = 'governs'`.
- `test/harness.test.js`: 5 tests.

So the map now answers "what governs this repository?" with a node and four labelled edges, read from
the tree like everything else.

## Step 4 — the graph mockup (2026-12-04)

**Published page**, not a commit: `/p/map-as-a-graph/` (slug `map-as-a-graph`, now version 3)

Before committing the layout to the real map, we drew the shape of it as a standalone page: 6 199 nodes,
one cluster per area, the core nodes in the middle and the tests and docs as a halo around them, with
pan/zoom, a hover tooltip, a click for a node's relations, a click on an area label to fly to it, the
kind and relation chips, and a search.

It is a **static published page** (sandboxed, no fetch, data embedded): a snapshot of the idea, not a
live view. The live Map view stayed a matrix plus a chain, because that is what reads on a phone. The
mockup is where the "one cluster per area" and "core in the middle, tests in the halo" ideas came from —
and it is what a reviewer can look at without a running box.

## Step 5 — the agent skills join the map (2026-12-05)

**Branch** `fix/map-agent-skills` · **commit** `b6b4a125` · **merge** `432125a8`
(`int-1a2458b8f26a11d0a`)

The owner asked where the skills were: *I don't see any skills.* They were missing because the map walks
the checkout, and **a skill is not in the checkout**. A skill is a capability package in the **agent
home** — `~/.claude/skills`, `~/.minimax/skills`, `~/.codex/skills`. The tree walk never sees it.

New `agent-skills.js`:

- `SKILL_ROOTS` — the three roots, `SKILL_AREA = 'Agent skills'`, `SKILL_ID_PREFIX = 'skill/'`.
- `skillDescription(text)` — the description a `SKILL.md` carries.
- `skillUses(text, files, limit = 12)` — the repo files the `SKILL.md` names. Only names that exist in
  the checkout count; that is the whole honesty rule of the edge.
- `readAgentSkills({home, roots, files})` — the reader.

Wired in: `brain.js` gained a `skills` option (the node kind `skill`, `path: null` because the file has
no path inside the repo, and the new relation **uses**); `public/map-view.js` gained `HOW_LABEL.uses`;
`docs/MAP.md`, [MAP-VIEW.md](MAP-VIEW.md) and [REFERENCE.md](REFERENCE.md) were updated in the same change;
`test/agent-skills.test.js` (5 tests) was added.

Live after the merge: **51 skill nodes and 11 `uses` edges** — the 50 packages on the box plus the one
plugin in this checkout (`claude-plugin/ghosty-reporter`), which is a skill too and **ships** the files
it owns.

**One decision worth keeping:** the skills are attached to the server's **own** project only. The same 50
packages must not appear as if they belonged to another repo. That is why `skills` is an option of
`buildBrain` and not a global default.

## Step 6 — the map keeps its picture (2026-12-05)

**Commits** `f0a80800`, `76b34943` · **merges** `a403821f` (`int-1a245aa42e20b8f14`), `a2ccb6a2`
(`int-1a245ad3cb97466bf`)

*Every time I click on Map everything reloads; it should be cached.*

The map is a picture of a tree that rarely moves, so the page keeps it:

- `public/app.js` keeps the payload, the drawn pane and the time it was drawn.
- A reopened sheet shows the picture it already has **at once** — the drawing is not redone — and fetches
  a fresh one in the background once that copy is older than 60 s.
- `mapIsStale(at, now, freshMs)` in `public/map-view.js`, with `MAP_FRESH_MS = 60_000`, is the one rule.
- The **Harness** sheet does the same thing.

Measured on the live box: **first open 1 020 ms, second open 28 ms**, the same 255-cell picture, no
console error. `76b34943` bumps the PWA shell (`ghosty-shell-v273` → `v274`) so an open tab takes the
new code and not the cached old one.

## Step 7 — one map per project (2026-12-05)

**Commits** `cd778926`, `6b8137f6` · **merges** `7bc2b9d2` (`int-1a245d66e81cbc3e4`), `0784535f`
(`int-1a245d877a810aabd`)

*Show the map for each project; a global map makes no sense.*

**A workspace is a repo.** So the map is per repo: the sheet opens on the workspace the dashboard is
filtered to, and a row of chips above the matrix switches to another project's tree. The chips on the
live box list this repository and the other workspaces it knows.

- `project-maps.js` — `createProjectMaps({build, now, ttlMs, retryMs, onError})`, one cache per project,
  `MAP_TTL_MS = 60_000`, a 30 s retry after a failed build.
- `map-worker.js` — the build runs in a **worker thread**. VirtualPyTest's tree is 87 524 files and
  takes ~6.7 s to draw; the event loop must stay free, or the dashboard answers `/api/health` only after
  the map is finished.
- `server.js` — `projectRoots()`, `mainCheckoutOf()`, `checkoutProjectName()`, `projectNameOf()`,
  `brainForProject()`, `OWN_PROJECT = 'mycodebox'`; the routes `GET /api/map?project=<name>` and
  `GET /api/map/projects`; `GET /api/map/file?path=…&project=…` now reads in that project's checkout.
- `public/app.js` — `map-projects` chips, per-project `mapData` / `mapDataAt` / `mapPanes`, `showMap`,
  `loadMapFor` (polls while the answer is `{building: true}`), `openMapFile`.
- `public/project-names.js` — **one** place where a project name is decided, used by the dashboard and
  by the server. The alias `virtualpytest-internal` → `virtualpytest` lives here.
- `test/project-maps.test.js` — 5 tests at this step (8 today: the three warm-up tests came with step 10),
  one of them a real worker build.

Live after the merge: VirtualPyTest's map is **4 933 nodes / 3 028 links**, and the dashboard answered
`/api/health` in **92 ms** while that map was being drawn. That is the whole reason for the worker.

## Step 8 — one name for a project (2026-12-05)

**Commit** `6b8137f6` · **merge** `0784535f` (`int-1a245d877a810aabd`)

The first cut of the per-project work read `latest?.status` directly; the repository rule (every
session-list read goes through `(latest || lastPolled)`) caught it in `test/latest-reads.test.js` and
the code was fixed to `(latest || lastPolled)?.status`. The same change moved the project alias out of
the server and into `public/project-names.js`, shared by both sides — otherwise the chip said
`virtualpytest` while the server answered for `virtualpytest-internal`, and the second project showed
an empty map.

## Step 9 — the kind chips hide instead of dim (2026-12-05)

**Branch** `fix/map-chips-hide` · **commits** `11536be0`, `a6bd9d05` · **merges** `397e9a1c`
(`int-1a246d47c4fdd698d`), `7368b0e1` (`int-1a246d6567b6949a1`)

*It is hard to read on the list — it should be hidden, not dimmed. Same in the graph.*

Two places dimmed what they should have hidden.

**In the map list** (`public/map-view.js`), clicking a kind chip dimmed the other columns to
`opacity: .22` and kept every row. The result was a list of faint columns next to one readable one: the
owner had to read the faint text to work out that it was not the answer. So the chip now **picks a
column**: the other columns are gone from the table, and a row that holds nothing of that kind is gone
too, so the list holds only what was asked for. Clicking the chip again brings every column back. The
CSS rule `.map-cell.dim` is deleted with it.

**In the graph mockup** (`/p/map-as-a-graph/`), the same two things happened. The kind chips were
independent on/off toggles that dimmed their own label (`.chip.off { opacity: .35 }` — an unreadable
label), and the search faded the nodes that did not match to `opacity: .1` instead of removing them.
Now a kind chip **isolates** that kind (with an **All kinds** button to bring them back), the search
**hides** what does not match, an off chip is dashed and hollow rather than dimmed, and selecting a node
shows only its neighbourhood — the unrelated nodes are hidden, not faded out.

Two tests in `test/brain.test.js` hold the rule: one that the other columns are gone (no header, no
cell, no `dim` class) and one that the rows without that kind are gone with them.

## Step 10 — the server draws the maps when it starts (2026-12-05)

**Branch** `feat/map-warm-on-boot` · **commit** `c0fd5bc7` · **merge** `a955e937`
(`int-1a246f8f83c4a6df7`)

*Why don't we prepare server side the map when server restart, instead of having the frontend recompute
it? Can be done in background.*

The server already cached a map per project, and the page already kept the picture between openings. The
gap was the **restart**: the cache lives in memory, so a restart emptied it, and the first opening of the
Map sheet waited for the tree to be read — 0.7 s for this repository, **6.1 s** for the big one — while the
page said *drawing the tree…* and asked again every 1.5 s.

So the server now draws the maps itself, in the background, when it starts (`warmMaps`, `server.js`):

- It runs **after the first poll**, so the session list is known and the projects the owner is working in
  are the ones that get drawn.
- It runs **in the background**: the call is not awaited, and the build itself is in a worker thread, so
  the server is serving the whole time.
- It draws the server's own project and the projects the running sessions work in — **not the whole home
  folder**. There are 30+ checkouts there; drawing them all would be minutes of CPU on every restart, for
  maps nobody opens. A project opened later is drawn then, as before.
- `GHOSTY_MAP_WARM=off` turns it off.

Nothing is written down. The map is still read out of the tree; it is only read earlier. The rule of the
product holds: the dashboard shows, the tree owns the truth.

`project-maps.js` gained `warm(project, root)`: it starts the build if there is no picture and returns
the promise of it, and it does not build a map that is already fresh. Three tests in
`test/project-maps.test.js` hold the rule: the warm-up draws the map before any request, a fresh map is
not drawn twice, and a failed warm-up is told and drawn again once the retry window is over.

## Step 11 — the graph joins the Map sheet, and the live layer names its sessions (2026-12-06)

**Branch** `feat/map-graph-view` · **commits** `fa1adb71`, `56a0cfb1`

*Bring the visual representation into the map.*

The graph had been a **published page** (`/p/map-as-a-graph/`, step 4): a static snapshot whose layout was
baked into its data. The owner asked for it in the product, so the Map sheet now carries a **Matrix | Graph**
switch, and the picture is drawn from the live answer of `GET /api/map`.

- `public/map-graph.js` — `layoutGraph(data)` computes the layout in the browser: one cluster per bucket
  (the row of the matrix), the biggest first, on shelves as wide as the square root of their area, so the
  picture is roughly square and a phone can fill its screen with it. Inside a cluster the nodes sit on a
  sunflower spiral ordered by kind: the code in the middle, the tests and the docs as a halo. The same map
  always draws the same picture.
- `graphVisible(layout, …)` holds the rules of the matrix: a kind chip **isolates** its kind, the search
  hides what does not match, a selected node keeps only its neighbourhood, and an off relation chip hides
  its lines. Nothing is dimmed anywhere.
- The words under the picture are `relationsHtml` of `public/map-view.js`: the same relations list, the
  same **open** button.
- On a phone: one finger pans, two fingers zoom, `fit` brings the whole picture back, a label keeps its
  size on screen and only a cluster big enough to hold one carries it. Picking a node, or a search that
  leaves a handful of hits, brings them close enough to read.
- `test/map-graph.test.js` — 8 tests over the real repository: every node placed once, the same picture
  twice, one cluster per bucket, the halo further out than the code, the hiding rules, the relation chips,
  and the markup (one element per node and per link, no `dim`).
- `public/sw.js` — `/map-graph.js` in the shell, the cache bumped.

Checked in a headless browser at phone width, against a real server: the picture draws, a kind chip
isolates, a search hides the rest and zooms to its hits, and a selected node shows its neighbourhood with
the relations list under it.

**And the live layer was naming its sessions the raw way.** `brainForProject` compared `(st.project ||
st.repo)` with the aliased name the cache is keyed by, so the sessions of an aliased project never reached
that project's map — the very thing step 8 was about, one layer down. `sessionProject(st)` in
`public/project-names.js` is now the one place that answers "which project does this session work in", and
the cache, the warm-up and the live layer all ask it. `test/project-names.test.js` holds the rule.


## Step 12 — one picture, the words and the areas beside it (2026-12-07)

**Branch** `feat/map-layout` · **commits** `40b21cb6`, `e2aa0921`

*The owner found the map hard to read and hard to use. We looked at it before touching it.*

**What the review found** (headless Chrome over the real dashboard, 1280 px and 390 px, six states):

- the answer to a click sat **below the fold** in every view at both widths: you clicked a dot, then had to scroll to find out what it was;
- nothing was **selected** when the sheet opened, so the words panel was an empty prompt above dead space;
- the picture had **no names** at fit zoom: a dot was a dot, and its name lived in a tooltip;
- a **kind chip** left one wide column of unnamed dots;
- a selection **hid everything else**, so clicking a node destroyed the overview;
- two views lived behind a **Matrix | Graph** switch, and on a phone the matrix needed sideways scrolling;
- on a phone about **40 % of the height** was chrome before the picture started.

**What the sheet is now**: one picture, the words of the selected node beside it, and a compact area list. No switch, and something is always selected.

- `public/app.js` — the views row and the two panes are gone; one pane per project.
- `public/map-graph.js` — the whole sheet. `graphVisible` returns what is visible, what is hot and what is near (a selection no longer hides anything); `pickSelection` picks the most linked node of the first area the filter leaves, and replaces a selection the filter hid; `placedLabels` draws the area names on the picture (biggest cluster first, never two touching, none for a cluster under 16 px on screen); a ring marks the selected node; the camera re-applies its last intent on a resize; the relations sit behind one `relations` control.
- `public/map-view.js` — the matrix and the chain are deleted. What stays are the word builders: `areaRows`, `areaListHtml` (one line per area: colour, name, total, the three biggest kinds in words), `nodeMatches`, `mapIsStale`.
- `public/style.css` — the sheet is a grid: the picture `minmax(0, 1.7fr)` beside the words `minmax(260px, 1fr)`. Under 820 px they stack, the picture takes `44dvh`, and the chips scroll on one row.

**Why a selection marks instead of hiding.** Auto-select plus "show only the neighbourhood" would have emptied the picture the moment the sheet opened. So a selection marks the node, its neighbours and its links, and the whole picture stays. Auto-select does not move the camera: only a click, a search or a kind change does.

**Why the kind view keeps the map's positions.** A kind chip shows *where* those things live; re-laying out the isolated kind would answer a different question. The empty space around a small kind is deliberate.

**Checked, and the check found something.** Headless Chrome at 1280 px and 390 px (default, node, area, kind, search): no page errors, the selected ring inside the picture, the fitted picture on screen. But the *default* view hid the third thing the layout is made of: the node the sheet opens on has 94 links, the words took the whole column, and the area list began 393 px below the fold on a desktop and 570 px below on a phone. So the column was cut in two: the words are capped at 55 % and scroll inside their own region, and the areas take what is left. A relation became one line (the name never wraps, the folder is cut with an ellipsis and its title holds the path), the three kinds of an area line became one run of text cut the same way, a phone now reads the name and badges of the node, then the areas, then what it links to, and with a finger every control of the sheet is 44 px tall. Measured again: at 1280 px the areas start at 535 px in a column that ends at 755 px, at 390 px two area lines are on screen under the name, and no control is under 44 px on a touch screen. Tests: `test/map-graph.test.js` 11, `test/brain.test.js` 18, `test/ui-pages-map.test.js` 10.

## What the map measures today

Read from the live box on 2026-12-05, `GET /api/map?project=mycodebox`:

| | |
|---|---|
| Nodes | **1 462** — 705 tests, 315 core modules, 158 scripts, 118 docs, 88 views, 51 skills, 22 routines, 3 sessions, 1 root, 1 harness |
| Links | **6 209** — 2 925 imports, 2 062 test→module, 1 169 doc→file, 30 runs, 11 uses, 5 ships, 4 governs, 3 works-in |
| Areas | **108** from the ownership table of [MAP.md](MAP.md) (including *The harness* and *Agent skills*) |
| Files the signpost does not claim | **610** — they show under their own folder, marked *not in MAP.md* |
| Projects with a map | **33** on the box (`/api/map/projects` lists the projects that *can* be mapped: this server's own, the ones the running sessions work in, and the checkouts of the home folder). The chips of the sheet come from the session list, and the warm-up draws only this server's own project and the ones the sessions work in; VirtualPyTest's alone is 4 933 nodes / 3 028 links |

Read like this: `ghosty-daily-checks.timer` **runs** `ghosty-daily-checks.service`, which **runs**
`scripts/daily-checks.js`; `server.js` is **run by** `ghosty-sessions.service`, **imports** 180 files and
is **documented by** 41 of them; `mm-manager` (the running session) **runs** `scripts/mm-manager.sh`;
the **harness** **governs** `AGENTS.md`, `docs/CONTRACT.md`, `docs/STATUS-TABLE.md` and the checkout
itself; a **skill** **uses** the repo files its `SKILL.md` names.

## How the pieces read today

**The kind chips hide, they do not dim.** Clicking a chip picks it: everything that is not of that kind is
**hidden** (gone, not faint) — in the picture only that kind's nodes and the clusters that hold them are
drawn, in the list only the areas that hold that kind, counted in that kind — so the sheet holds only what was
asked for. Clicking the chip again brings every kind back. This is the answer to "if I click on Skills the
list is the same": the list is no longer the same — it is the skills, and only the skills. An off relation
chip is dashed and hollow rather than dimmed into unreadability (owner 2026-12-05).

**The skills column belongs to the server's own project.** The 51 skill nodes are the packages on the
box; they are attached to `mycodebox` because that is where they are readable from. Another project's
map shows that project's tree.

**The map stores nothing.** It reads the tree and answers. If the map died, nothing would be lost,
because every fact still sits in a file the owner owns. The dashboard rule "show, don't store" holds.

## What is still open

Ranked, from [MAP-VIEW.md](MAP-VIEW.md#what-is-worth-doing-next-ranked):

1. **The nightly map check** — the map already knows every path in the tree, so a check that each path
   claimed by `MAP.md` still exists, and that every changed file still has an area, is nearly free. It
   belongs in `scripts/daily-checks.js`, which already reports findings and wakes the manager.
2. **Claim the 610** — the area list shows them per folder; adding them to `MAP.md` is the next signpost pass.
3. **Bring the live state in** — the leases, the deploy queue, the V2 tasks and the sessions' branch and
   worktree: the status payload already carries them. That turns the map from "what the code is" into
   "what the box is doing".
4. **Let the owner mark the owning doc** — a one-line `owner:` in a file header would turn "documented by
   29 files" into "owned by REFERENCE.md".
5. **Filters worth having** — a "changed in the last week" view.

The honest gaps of the map itself are listed in
[MAP-VIEW.md](MAP-VIEW.md#a-the-maps-own-gaps): 610 files not in the signpost, area names that are
sentences, *Views* being a location rather than a role, a doc edge that is not an ownership edge, a thin
session layer, an invisible V2 task engine, no nightly check yet, and the caps (60 files per document,
`maxDocLinks` in `brain.js`; 200 KB per file read).

## What else changed in the same window

The map work did not stand alone. Two neighbouring efforts ran with it and are also on `main`:

- **Mac test portability** (`fix/mac-test-portability`, merge `4a288f91`, `int-1a241d9850bb63c01`) — the
  entry-guard helper `scripts/is-entry.js` applied to 37 scripts, the `launch-config.js` bypass flags
  exported in one place, `scripts/mcode-token.js` setting an exit code instead of killing the process.
- **Per-test tmux gate** (`fix/tmux-gate-only-what-needs-tmux`, merge `5e61c735`,
  `int-1a24346ecdec2c64e`) — the tmux gate was file-wide; each test is now measured on its own, and the
  skip count fell from 88 to 26.

## Where the code is

```text
brain.js                      the builder: buildBrain (the repo) + mergeSessions (the live layer)
agent-skills.js               the skills reader (the agent home, not the checkout)
project-maps.js               the per-project cache and the worker build
map-worker.js                 the worker thread that draws a project
public/map-view.js            the words: indexMap, areaRows, areaListHtml, relationsHtml, nodeMatches, mapIsStale
public/map-graph.js           the picture and the sheet: layoutGraph, graphVisible, pickSelection, placedLabels, graphSvg, mountMapGraph
public/project-names.js       the name a project is known by (shared with the server), sessionProject
server.js                     GET /api/map, GET /api/map/projects, GET /api/map/file, brainForProject, warmMaps
harness.js                    the harness: its three documents, its label, its area
test/brain.test.js            the builder and the view
test/agent-skills.test.js     the skills reader
test/project-maps.test.js     the per-project cache, a real worker build, the warm-up
test/map-graph.test.js        the layout, the hiding rules, the names, the selection and the markup of the picture
test/harness.test.js          the harness documents and the harness node
test/project-names.test.js    the name of a project, and the project of a session
docs/MAP.md                   the ownership table the areas are read from
docs/MAP-VIEW.md              how the map is built and what is left
docs/MAP-HISTORY.md           this page
```

Rebuild the map alone:
`node -e "import('./brain.js').then(m => console.log(m.buildBrain({root: process.cwd()}).stats))"`.
