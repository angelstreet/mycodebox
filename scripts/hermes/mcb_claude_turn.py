#!/usr/bin/env python3
"""One bot turn on the host's own Claude Code (`claude -p`), when the bot's usual model is full or failed.

Reads the message on stdin and prints what a Hermes turn prints: reply, `__MCB_RC=<n>`, usage JSON, `__MCB_TOOLS`, one
JSON line per tool call. Claude gets only the bot's own connectors (and web search when the bot has it): no shell, no
file tools, no host settings. It runs on the host's Claude login, so the API key variables are removed from its
environment. Tool calls are also written to the bot's tool log as they finish, which the progress line reads.
Exit codes in __MCB_RC: 98 no activity, 124 over the turn's hard cap (bots-model.js).
"""
import argparse
import json
import os
import selectors
import subprocess
import sys
import tempfile
import time

from ruamel.yaml import YAML

MAX_ARGS = 2000
MAX_ERROR = 400
NOTE = """## This turn

You are standing in for this bot's usual model, which is unavailable. Your tools are the bot's connectors, named
mcp__<connector>__<tool>. You have no shell, file, memory or todo tool: the memory below is read-only. Do not claim
an action you could not take."""


def read(path):
    try:
        with open(path, encoding="utf-8") as f:
            return f.read()
    except OSError:
        return ""


def dotenv(path):
    out = {}
    for line in read(path).splitlines():
        key, sep, value = line.strip().partition("=")
        if sep and not key.startswith("#"):
            out[key.removeprefix("export ").strip()] = value.strip().strip("\"'")
    return out


def system_prompt(profile):
    parts = [read(os.path.join(profile, "SOUL.md")).strip(), NOTE]
    for name, title in (("MEMORY.md", "Your memory"), ("USER.md", "About the owner")):
        text = read(os.path.join(profile, "memories", name)).strip()
        if text:
            parts.append(f"## {title}\n\n{text}")
    return "\n\n".join(p for p in parts if p)


def mcp_servers(profile, wanted):
    cfg = YAML(typ="safe").load(read(os.path.join(profile, "config.yaml"))) or {}
    out = {}
    for name, s in (cfg.get("mcp_servers") or {}).items():
        if name in wanted and s.get("command"):
            out[name] = {"type": "stdio", "command": s["command"], "args": [str(a) for a in s.get("args") or []],
                         **({"env": {k: str(v) for k, v in s["env"].items()}} if s.get("env") else {})}
    return out


def entry(name, args, result, error, ms):
    if name.startswith("mcp__"):
        name = "mcp_" + name[5:].replace("__", "_", 1)  # the name Hermes gives the same tool
    text = json.dumps(args or {}, ensure_ascii=False, default=str)
    if not isinstance(result, str):
        result = json.dumps(result, default=str)
    return {"tool": name[:200], "args": text[:MAX_ARGS], "argsBytes": len(text.encode("utf-8", "replace")),
            "resultBytes": len(result.encode("utf-8", "replace")), "ms": ms, "status": "error" if error else "ok",
            "error": result[:MAX_ERROR] if error else None, "end": int(time.time() * 1000)}


class Turn:
    """Collects the stream-json events of one run."""

    def __init__(self, model, log):
        self.model, self.log = model, log
        self.calls, self.pending, self.result, self.last_text = [], {}, None, ""

    def event(self, line):
        try:
            ev = json.loads(line)
        except ValueError:
            return
        if ev.get("type") == "result":
            self.result = ev
            return
        content = (ev.get("message") or {}).get("content")
        for block in content if isinstance(content, list) else []:
            if block.get("type") == "tool_use":
                self.pending[block.get("id")] = (str(block.get("name") or "?"), block.get("input"), time.time())
            elif block.get("type") == "tool_result" and block.get("tool_use_id") in self.pending:
                name, args, at = self.pending.pop(block["tool_use_id"])
                self.add(entry(name, args, block.get("content"), bool(block.get("is_error")), int((time.time() - at) * 1000)))
            elif block.get("type") == "text" and ev.get("type") == "assistant":
                self.last_text = block.get("text") or self.last_text

    def add(self, call):
        self.calls.append(call)
        if self.log:
            with open(self.log, "a", encoding="utf-8") as f:
                f.write(json.dumps(call, ensure_ascii=False) + "\n")

    def output(self, rc, stderr=""):
        r = self.result or {}
        # a call with no result when the run was cut short may have acted: report it
        for name, args, _ in self.pending.values():
            self.calls.append(entry(name, args, "no result: the turn ended first", True, 0))
        u = r.get("usage") or {}
        cache_read, cache_write = u.get("cache_read_input_tokens") or 0, u.get("cache_creation_input_tokens") or 0
        failed = rc != 0 or bool(r.get("is_error"))
        reply = str(r.get("result") or self.last_text or "").strip()
        if failed and not reply:
            reply = (stderr.strip().splitlines() or [str(r.get("subtype") or "")])[-1][:400]
        usage = {"model": self.model, "provider": "claude-code", "failed": failed,
                 "input_tokens": (u.get("input_tokens") or 0) + cache_read + cache_write,
                 "output_tokens": u.get("output_tokens") or 0, "cache_read_tokens": cache_read,
                 "cache_write_tokens": cache_write, "api_calls": r.get("num_turns") or 0}
        lines = "".join(json.dumps(c, ensure_ascii=False) + "\n" for c in self.calls)
        return f"{reply}\n__MCB_RC={rc}\n{json.dumps(usage)}\n\n__MCB_TOOLS\n{lines}"


def run(cmd, message, turn, idle, cap, env, cwd):
    """-> (rc, stderr). Any output from Claude restarts the idle clock."""
    with tempfile.TemporaryFile() as err:
        p = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=err, env=env, cwd=cwd)
        p.stdin.write(message.encode("utf-8", "replace"))
        p.stdin.close()
        sel = selectors.DefaultSelector()
        sel.register(p.stdout, selectors.EVENT_READ)
        start = last = time.time()
        buf, rc = b"", None
        while rc is None:
            if sel.select(timeout=1):
                chunk = os.read(p.stdout.fileno(), 65536)
                if not chunk:
                    break
                last = time.time()
                buf += chunk
                *done, buf = buf.split(b"\n")
                for line in done:
                    turn.event(line.decode("utf-8", "replace"))
            if time.time() - start >= cap:
                rc = 124
            elif time.time() - last >= idle:
                rc = 98
        if buf:
            turn.event(buf.decode("utf-8", "replace"))
        if rc is not None:
            p.terminate()
        try:
            p.wait(timeout=30)
        except subprocess.TimeoutExpired:
            p.kill()
            p.wait()
        err.seek(0)
        return (p.returncode if rc is None else rc), err.read().decode("utf-8", "replace")


def main(argv=None):
    a = argparse.ArgumentParser()
    a.add_argument("--profile", required=True)
    a.add_argument("--model", required=True)
    a.add_argument("--claude", default="~/.local/bin/claude")
    a.add_argument("--connectors", default="")
    a.add_argument("--web", action="store_true")
    a.add_argument("--idle", type=int, required=True)
    a.add_argument("--max", type=int, required=True)
    a.add_argument("--log", default="")
    o = a.parse_args(argv)
    message = sys.stdin.read()
    profile = os.path.expanduser(o.profile)
    servers = mcp_servers(profile, [c for c in o.connectors.split(",") if c])
    env = {k: v for k, v in os.environ.items() if not k.startswith(("ANTHROPIC_", "CLAUDE_CODE_", "CLAUDECODE"))}
    # the connectors' ${NAME} placeholders are filled by Claude Code from its environment: no value is written to a file
    wanted = json.dumps(servers)
    env.update({k: v for k, v in dotenv(os.path.join(profile, ".env")).items()
                if f"${{{k}}}" in wanted and not k.startswith("ANTHROPIC_")})
    env.update({"MCP_TIMEOUT": "20000", "MCP_TOOL_TIMEOUT": "300000"})
    web = ["WebSearch", "WebFetch"] if o.web else []
    log = os.path.expanduser(o.log) if o.log else ""
    if log:
        os.makedirs(os.path.dirname(log), mode=0o700, exist_ok=True)
    turn = Turn(o.model, log)
    with tempfile.TemporaryDirectory() as tmp:
        config = os.path.join(tmp, "mcp.json")
        with open(config, "w", encoding="utf-8") as f:
            json.dump({"mcpServers": servers}, f)
        cmd = [os.path.expanduser(o.claude), "-p", "--model", o.model, "--output-format", "stream-json", "--verbose",
               "--setting-sources", "", "--strict-mcp-config", "--mcp-config", config, "--no-session-persistence",
               "--system-prompt", system_prompt(profile), "--tools", ",".join(web)]
        allowed = [f"mcp__{n}" for n in servers] + web
        if allowed:
            cmd += ["--allowedTools", ",".join(allowed)]
        try:
            rc, stderr = run(cmd, message, turn, o.idle, o.max, env, os.getcwd())
        except OSError as e:
            rc, stderr = 127, f"could not start Claude Code: {e}"
    sys.stdout.write(turn.output(rc, stderr))
    if log:
        try:
            os.remove(log)
        except OSError:
            pass


if __name__ == "__main__":
    main()
