# TASK-277 — A file an agent created is clickable in the terminal

**Goal:** The blue file name an agent prints when it creates a picture ("Created  panel-questions-after.png ↗") is a link
in the terminal card, and clicking it opens the picture.

**Done when:**
1. A media file name with no folder ("shot.png") is a link in a terminal row where the agent names a file it just made
   (the "↗" marker after the name, or a line that says it created a file). In prose it stays plain text.
2. `/files-in/<session>/<name>` finds the file when it is not under the session's folder (an agent writes its proof
   pictures in a folder beside the repo): a bounded search under the home folder, newest match first, never through a
   dot folder, and the answer is a 302 to `/files/<absolute path>` whose own checks apply.
3. `npm test -- test/reader-media.test.js test/term-links.test.js` passes.
4. After the deploy, a headless check on the tailnet URL shows the created picture opening (screenshot path and URL in
   the closing text).
5. The docs (REFERENCE, MAP, RELEASE-NOTES) name the behaviour.

**Reported by:** owner, 2026-12-03 ("i cannot click on the blue .png"), on a session card that ends with the list of
the files it created.
**Branch:** `fix/clickable-created-png-20261203`.

## Why

The agent lists the files it made at the end of its reply, with the name in blue and an arrow after it:

```
Created  panel-questions-after.png ↗  ·  Live dashboard, grok-bot selected: the right panel shows QUESTIONS 7
```

The dashboard turned a path with a folder into a link (`out/ep01.mp4`, `/home/u/a.png`), but a name with no folder was
left as plain text: a name with no folder names no one file, so the rule was "no link". The owner's picture was exactly
such a name — the file sat in a proof folder beside the repo, and the only link the card had was the absolute path
printed a few lines above.

## What was built

**The name becomes a link** (`public/media-links.js`): a media file name with no folder is a link where the agent names
a file it just made — the "↗" marker right after the name, or a line that says it created a file. In prose ("the site
logo.png") it stays plain text. The link points at `/files-in/<session>/<name>`, the same route a path with a folder
uses.

**The server finds the file** (`files-route.js`, `server.js`): `/files-in/<session>/<path>` looks in the session's folder
first (`findInFolder`, unchanged), then, when the file is not there, under the home folder (`findNewestInTree`): bounded
(depth 3, 30 000 entries), dot folders and `node_modules` skipped, the newest match wins, media and pages only. A match
less than an hour old is the file the agent just made, so the walk stops there (16 ms instead of the ~170 ms of the whole
home tree, which the server would otherwise block on). The answer is a 302 to `/files/<absolute path>`, whose own checks
apply (home folder or the scratchpads, never a dot folder). A name that is nowhere gives a 404.

The search is a fallback, not a shortcut: a file under the session's folder is still found there first.

## Tests

`test/reader-media.test.js` (the link on a created-file line, the prose case, the search: newest match, dot folders,
non-media types), `test/term-links.test.js` (the link providers).
