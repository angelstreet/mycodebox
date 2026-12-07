#!/usr/bin/env python3
"""Hermes post_tool_call hook: one JSON line per tool call into the bot's log (TASK-280 Phase A step 2).

The log is <shared>/toollog/<profile>/<session_id>.jsonl, next to this script's bin/. A turn runs inside Hermes's
long-lived gateway, so nothing from the turn command's environment reaches this hook; the payload's profile and session id
tell parallel turns apart. The turn command runs the turn and appends the file to the turn's output, which mycodebox reads back, redacts and sends one
span per call to Langfuse. So no Langfuse key lives on this host. Prints nothing and never fails the tool call.
"""
import json
import os
import re
import sys
import time

MAX_ARGS = 2000
MAX_ERROR = 400


def record(payload):
    extra = payload.get("extra") or {}
    result = extra.get("result")
    if result is not None and not isinstance(result, str):
        result = json.dumps(result, default=str)
    args = json.dumps(payload.get("tool_input") or {}, ensure_ascii=False, default=str)
    status = str(extra.get("status") or "")
    error = extra.get("error_message") or extra.get("error_type")
    return {
        "tool": str(payload.get("tool_name") or "?")[:200],
        "args": args[:MAX_ARGS],
        "argsBytes": len(args.encode("utf-8", "replace")),
        "resultBytes": len((result or "").encode("utf-8", "replace")),
        "ms": int(extra.get("duration_ms") or 0),
        "status": status[:40],
        "error": str(error)[:MAX_ERROR] if error else None,
        "end": int(time.time() * 1000),
    }


def log_path(profile, session, root=None):
    if not re.fullmatch(r"(mcb-|mcbtest)[a-z0-9-]{0,40}", profile or ""):
        return None
    root = root or os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    # one file per session: parallel turns of one bot keep their own calls
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,127}", session or ""):
        session = "unknown"
    return os.path.join(root, "toollog", profile, f"{session}.jsonl")


def main():
    payload = json.load(sys.stdin)
    path = log_path(payload.get("profile"), str(payload.get("session_id") or ""))
    if not path:
        return
    line = json.dumps(record(payload), ensure_ascii=False) + "\n"
    os.makedirs(os.path.dirname(path), mode=0o700, exist_ok=True)
    # one write on an append handle: parallel tool calls do not interleave
    fd = os.open(path, os.O_WRONLY | os.O_APPEND | os.O_CREAT, 0o600)
    try:
        os.write(fd, line.encode("utf-8", "replace"))
    finally:
        os.close(fd)


if __name__ == "__main__":
    try:
        main()
    except Exception as e:  # a broken log must never break the bot's tool call
        print(f"mcb_tool_log: {e}", file=sys.stderr)
