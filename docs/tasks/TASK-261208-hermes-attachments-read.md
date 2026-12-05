# TASK-261208 — Hermes attachments read

Status: built 2026-12-06, integration `int-1a248a17b415dfe77`. Follow-up to TASK-261206 (an image an attached file reads through `vision`).

## Goal

Let a read-only bot read an attached text file: the file the one message bar already copies to
`~/hermes/work/<id>/uploads` is a read-only root of the bot's `fs` connector, so `.md`/`.txt` work without the
write-capable `file` toolset.

## Done when

1. The first `fs` connector a bot has on carries `uploads=~/hermes/work/<id>/uploads` in its Hermes `mcp_servers`
   entry, and that `-t` toolset stays unchanged (no new toolset, no `file`).
2. `mcb_ro_mcp.py` reads the absolute path the bot is handed when it is inside a root, and still refuses a path
   outside every root.
3. A server start writes the profile once before the first attached turn (a deploy cannot leave the root missing).
4. The touched tests pass with a temp `GHOSTY_STATE_DIR`.

## Built (2026-12-06)

`bots-shared.js` (`uploadsRootOf`, `connectorView` marks the host row, `mcpEntry` adds the root),
`bots-service.js` (`withUploads` syncs the profile once per process when a turn carries an attachment),
`scripts/hermes/mcb_ro_mcp.py` (absolute path inside a root), `public/bots-view.js` (the connector panel says it
also reads the bot's uploaded files). Tests: `test/bots-shared.test.js`, `test/bots-service.test.js`,
`test/hermes-ro-mcp.test.js`, `test/bots-view.test.js`.
