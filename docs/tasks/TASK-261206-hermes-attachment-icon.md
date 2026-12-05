# TASK-261206 — Hermes attachment icon

Status: done 2026-12-06.

## Goal

A Hermes bot reads an attached image out of the box, like a session whose model has vision: the attach icon is enabled for
every bot target and the file is copied to its host (the send path already did that).

## Done when

1. The shared seed and the default bot toolsets include `vision`; a new bot and an empty bot record get it.
2. A bot whose effective toolsets include `vision` shows the attach control enabled (`botBar().attach`).
3. Existing bots keep working: `toolsetsOn` / `toolsetsOff` still decide over the shared list.
4. The touched tests pass with a temp `GHOSTY_STATE_DIR`.
