# TASK-294 — Claude project notes view

Status: tracked 2026-12-05.

## Goal

Make Claude-generated project notes readable in the dashboard's text file viewer.

## Done when

1. `~/.claude/projects/<project>/notes-*.md` opens in the file viewer, while other hidden project files and secret-looking names remain blocked.
2. `test/file-view.test.js` passes with a temporary state directory.
3. The change is integrated and the deployed viewer opens a project note in a headless check.
