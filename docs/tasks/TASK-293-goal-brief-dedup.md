# TASK-293 — Goal brief dedup

Status: implemented 2026-12-05.

## Goal

Generate exactly one canonical `Goal:` line in session prompts, even when the brief already contains one.

## Done when

1. A prompt-file or text brief with a goal produces one `Goal:` line, and an explicit `-g` replaces an existing goal.
2. The focused prompt test passes and the change is submitted through the integration lane.
