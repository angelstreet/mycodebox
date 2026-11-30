#!/usr/bin/env python3
"""PreToolUse guard: no host-wide kill by pattern on the shared codebox. The BACKUP of scripts/kill-search-guard.js.

2026-10-20: a session ran `pkill -f "node --test"` to stop its own tests and killed the integration lane run
(and every other session's tests). Kill your own pids: `kill <pid>`, `pkill -P <your pid>`, or a pattern that
names your own worktree path (`pkill -f /home/<user>/wt/<mine>/`). Blocked: killall, and pkill without -P or -s
whose pattern has no `/`.

2026-11-30: quoted text and heredoc bodies are data, not commands (it refused a test script being written and a verdict
text). Still read: what a shell runs, i.e. `$(..)`, backticks, `bash -c`, `eval`, `ssh` back to this box, and a heredoc, here-string or echo fed to a
shell. A line this reader cannot follow (open quote, heredoc without an end) is matched the old way, over the whole text.

Standalone on purpose: it must work when the checkout's guard is missing or throws, so it imports nothing from it.
Installed by hand (docs/REFERENCE.md): cp scripts/kill-guard-backup.py ~/.claude/hooks/kill-guard.py
"""
import json, re, shlex, socket, sys

SHELLS = {"bash", "sh", "zsh", "dash", "ksh"}
FEDS = SHELLS | {"ssh", "su", "source", "."}   # what may run the text it gets on stdin
LOCAL = {"codebox", "localhost", "127.0.0.1", "::1", socket.gethostname().lower()}
HEREDOC = re.compile(r"""<<(-)?[ \t]*(['"]?)\\?([A-Za-z_]\w*)\2""")


class Unreadable(Exception):
    pass


def judge(w):
    """words of one simple command -> True when it is refused"""
    while w and ("=" in w[0] or w[0] in ("sudo", "-n", "timeout", "nice", "command", "exec")): w = w[1:]
    if not w: return False
    b = w[0].rsplit("/", 1)[-1]
    if b == "killall": return True
    if b == "pkill":
        opts = w[1:]
        if any(o in ("-P", "-s", "--parent", "--session") or re.match(r"^-[Ps]\d", o) for o in opts): return False
        pats = [o for o in opts if not o.startswith("-") and not o.isdigit()]
        return not pats or not all("/" in p for p in pats)
    return False


def whole_text(cmd):
    """the matching of before 2026-11-30: every line and every `;&|` part is a command"""
    for seg in re.split(r"[;&|\n]+", cmd):
        try: w = shlex.split(seg)
        except ValueError: w = seg.split()
        if judge(w): return seg.strip()
    return None


def closing(s, i):
    """s[i] is just past a `(` -> the index of its `)`; brackets and quotes in a comment or a heredoc body do not count"""
    depth, q, start, waiting = 1, "", i, []
    while i < len(s):
        c = s[i]
        if c == "\\" and q != "'": i += 1
        elif q:
            if c == q: q = ""
        elif c in "'\"": q = c
        elif c == "#" and (i == start or s[i - 1] in " \t\n;&|("):
            while i + 1 < len(s) and s[i + 1] != "\n": i += 1
        elif s.startswith("<<<", i): i += 2
        elif s.startswith("<<", i):
            m = HEREDOC.match(s, i)
            if m: waiting.append((m.group(3), bool(m.group(1)))); i = m.end() - 1
        elif c == "\n" and waiting:
            for delim, tabs in waiting:
                while True:
                    if i >= len(s): raise Unreadable()
                    j = s.find("\n", i + 1)
                    j = len(s) if j < 0 else j
                    line, i = s[i + 1:j], j
                    if (line.lstrip("\t") if tabs else line) == delim: break
            waiting = []
            continue   # i is at the newline after the last end line
        elif c == "(": depth += 1
        elif c == ")":
            depth -= 1
            if not depth: return i
        i += 1
    raise Unreadable()


def substitution(s, i, subs):
    """a `$(..)` or backtick starting at i -> the index after it (its body is added to subs), else None"""
    if s.startswith("$(", i):
        j = closing(s, i + 2)
        if s.startswith("$((", i) and s[j - 1] == ")": inside(s[i + 3:j - 1], subs)   # arithmetic: `<<` is a shift there
        else: subs.append(s[i + 2:j])
        return j + 1
    if s[i] == "`":
        j = i + 1
        while j < len(s) and s[j] != "`": j += 2 if s[j] == "\\" else 1
        if j >= len(s): raise Unreadable()
        subs.append(s[i + 1:j])
        return j + 1
    return None


def inside(text, subs):
    """text the shell expands but does not run itself (arithmetic, an unquoted heredoc body): only its substitutions run"""
    i = 0
    while i < len(text):
        if text[i] == "\\": i += 2; continue
        j = substitution(text, i, subs)
        i = i + 1 if j is None else j


def parse(s):
    """-> (commands, substitutions); a command is {words, op, stdin: [text fed to it]}"""
    cmds, subs, waiting = [], [], []
    words, word, stdin = [], None, []
    target = None   # what the next word is, when it follows a redirect: "file" | "here" | "<<" | "<<-"
    i, n = 0, len(s)
    quoted = False

    def end_word():
        nonlocal word, target, quoted
        if word is None: return
        if target is None: words.append(word)
        elif target == "here": stdin.append(word)
        elif target.startswith("<<"): waiting.append((word, quoted, target == "<<-", stdin))
        word, target, quoted = None, None, False

    def end_command(op):
        nonlocal words, stdin
        end_word()
        if words or stdin or any(h[3] is stdin for h in waiting):
            cmds.append({"words": words, "op": op, "stdin": stdin})
        words, stdin = [], []

    while i < n:
        c = s[i]
        if c == "\\":
            if s[i + 1:i + 2] != "\n": word = (word or "") + s[i + 1:i + 2]; quoted = True
            i += 2
        elif c == "'" or s.startswith("$'", i):
            ansi = c == "$"
            j = i + (2 if ansi else 1)
            start = j
            while j < n and s[j] != "'": j += 2 if ansi and s[j] == "\\" else 1
            if j >= n: raise Unreadable()
            text = s[start:j]
            if ansi: text = text.replace("\\n", "\n").replace("\\t", "\t").replace("\\'", "'")
            word, quoted, i = (word or "") + text, True, j + 1
        elif c == '"':
            j, text = i + 1, ""
            while j < n and s[j] != '"':
                if s[j] == "\\" and s[j + 1:j + 2] in ('"', "\\", "$", "`", "\n"): text += s[j + 1].strip("\n"); j += 2; continue
                k = substitution(s, j, subs)
                if k is None: text += s[j]; j += 1
                else: text += s[j:k]; j = k
            if j >= n: raise Unreadable()
            word, quoted, i = (word or "") + text, True, j + 1
        elif c == "`" or s.startswith("$(", i):
            j = substitution(s, i, subs)
            word, i = (word or "") + s[i:j], j
        elif s.startswith("${", i):
            j = s.find("}", i)
            if j < 0: raise Unreadable()
            inside(s[i + 2:j], subs)
            word, i = (word or "") + s[i:j + 1], j + 1
        elif c == "#" and word is None:
            while i < n and s[i] != "\n": i += 1
        elif c in " \t":
            end_word(); i += 1
        elif c == "\n":
            end_command(";"); i += 1
            for delim, literal, tabs, fed in waiting:
                body = []
                while True:
                    if i >= n: raise Unreadable()
                    j = s.find("\n", i)
                    j = n if j < 0 else j
                    line, i = s[i:j], j + 1
                    if (line.lstrip("\t") if tabs else line) == delim: break
                    body.append(line)
                fed.append("\n".join(body))
                if not literal: inside("\n".join(body), subs)
            waiting.clear()
        elif s.startswith("((", i) and word is None and not words:
            j = closing(s, i + 2)
            if s[j + 1:j + 2] == ")": inside(s[i + 2:j], subs); i = j + 2
            else: end_command("("); i += 1
        elif s.startswith("<(", i) or s.startswith(">(", i):
            j = closing(s, i + 2)
            subs.append(s[i + 2:j]); word, i = (word or "") + s[i:j + 1], j + 1
        elif c in "<>" or s.startswith("&>", i):
            if word is not None and word.isdigit() and not quoted: word = None   # `2>file`
            end_word()
            op = re.compile(r"<<<|<<-|<<|<>|<&|<|&>>|&>|>>|>&|>\||>").match(s, i).group(0)
            target = "here" if op == "<<<" else op if op in ("<<", "<<-") else "file"
            i += len(op)
        elif c in ";&|()":
            op = s[i:i + 2] if s[i:i + 2] in ("&&", "||", ";;", "|&") else c
            end_command("|" if op == "|&" else op); i += len(op)
        else:
            word, i = (word or "") + c, i + 1
    end_command("")
    if waiting: raise Unreadable()
    return cmds, subs


def base(w):
    return w.rsplit("/", 1)[-1]


def script_of(words):
    """`bash -c <script>`, `su -c <script>`, `eval <words>` -> the script"""
    for k, w in enumerate(words):
        if base(w) == "eval": return " ".join(words[k + 1:])
        if base(w) in SHELLS | {"su"}:
            for j in range(k + 1, len(words) - 1):
                if re.match(r"^-[a-zA-Z]*c$", words[j]): return words[j + 1]
    return None


def ssh_here(words):
    """`ssh codebox <command>` runs on this box -> the command, else None (another box's processes are not ours)"""
    for k, w in enumerate(words):
        if base(w) != "ssh": continue
        j = k + 1
        while j < len(words) and words[j].startswith("-"):
            j += 2 if re.match(r"^-[bcDEeFIiJLlmOopQRSWw]$", words[j]) else 1
        if j + 1 < len(words) and words[j].split("@")[-1].lower() in LOCAL: return " ".join(words[j + 1:])
    return None


def reads_script(words):
    """does this command run what arrives on its stdin?"""
    return script_of(words) is None and any(base(w) in FEDS for w in words)


def refused(cmd, depth=0):
    """-> the refused command (text) | None"""
    if depth > 5: return whole_text(cmd)
    try: cmds, subs = parse(cmd)
    except Unreadable: return whole_text(cmd)
    for k, c in enumerate(cmds):
        words = c["words"]
        # `then pkill x`, `do killall y`, `{ pkill z`: the shell's own words in front of a command
        while words and words[0] in ("then", "do", "else", "elif", "if", "while", "until", "!", "{"): words = words[1:]
        if judge(words): return " ".join(words)
        runs = []
        script = script_of(words)
        if script is not None: runs.append(script)
        here = ssh_here(words)
        if here is not None: runs.append(here)
        chain = [c]
        j = k
        while cmds[j]["op"] == "|" and j + 1 < len(cmds): j += 1; chain.append(cmds[j])
        if any(reads_script(x["words"]) for x in chain):
            runs += c["stdin"]
            if len(chain) > 1 and words and base(words[0]) in ("echo", "printf"):
                runs.append(" ".join(a for a in words[1:] if not re.match(r"^-[neE]+$", a)).replace("\\n", "\n"))
        for text in runs:
            bad = refused(text, depth + 1)
            if bad: return bad
    for text in subs:
        bad = refused(text, depth + 1)
        if bad: return bad
    return None


def main():
    cmd = ((json.load(sys.stdin).get("tool_input") or {}).get("command") or "")
    try: bad = refused(cmd)
    except Exception: bad = whole_text(cmd)   # a fault in the reader never drops the rule
    if bad:
        print(json.dumps({"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "deny",
          "permissionDecisionReason": f"kill-guard: `{bad[:120]}` would kill other sessions' processes on this shared host "
            "(it killed the integration lane's tests on 2026-10-20). Kill only your own: `kill <pid>`, `pkill -P <your pid>`, "
            "or `pkill -f <your worktree path>/`."}}))


if __name__ == "__main__":
    main()
