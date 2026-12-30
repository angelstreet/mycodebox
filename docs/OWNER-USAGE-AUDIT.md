# Owner usage audit: what the owner says and what they are shown

Why: the owner has to watch screens to work on codebox. To design an audio way of working (and a better chat bot) we
first measure what the owner really types and what the agents really put in front of them.

How to redo it (read only, a few seconds):

```bash
scripts/owner-usage-audit.py --days 2 --bots                      # counts only, safe to paste
scripts/owner-usage-audit.py --days 2 --bots --samples /tmp/s.md  # plus real messages per use case: private
```

The samples file holds the owner's own words, project names and customer names. The script refuses a path inside this
repo; never commit it or paste from it into a file here.

## How it counts

- Source: the Claude Code transcripts in `~/.claude/projects/*/*.jsonl`, main thread only. With `--bots`, also the chat
  bot logs in `<state>/bots/*/messages.jsonl` (lines with `from: owner`).
- **Owner message**: a user turn that is not a tool result and does not start like a harness message (`HARNESS` in the
  script: done check, goal check, ship rule, task notifications, compaction summaries...). A new harness check that is
  not in the list is counted as the owner's: add it there. A first prompt written by another agent also counts as the
  owner's, so the numbers are a little high.
- **Closing text**: the last assistant text before the next user turn, which is what the reader shows. It includes turns
  the owner never opened, so "words shown" is an upper bound of what was read.
- **Use case**: first match wins, in the order of `USE_CASES`. The matching is by key words, so read the shares as
  rough sizes, and check a use case against the samples before building on it.

## First results (28 to 30 December 2026, 2.1 days)

What the owner says to coding sessions: 380 messages (181 a day), 10,350 words a day (about 69 minutes of speech),
half of the messages 14 words or fewer, 9 in 10 under 62 words.

| Use case | Share | By ear? |
|---|---|---|
| Short instruction | 27% | Yes: speak it |
| Send a screenshot | 23% | No: needs the screen |
| Long brief (26 words and more) | 15% | Yes, with a read-back before it is sent |
| Comment on how it looks | 13% | No: needs the screen |
| Ask where things stand | 9% | Yes: a spoken answer in one or two sentences |
| Approve or pick an option | 7% | Yes: the only case voice mode handles today |
| Correct the agent | 4% | Yes, when the thing corrected is not visual |
| Ship it | 3% | Yes, with a spoken confirm |

What the owner is shown: 720 closing texts a day, 134,570 words a day (9.8 hours to read, 13.2 hours to hear), half of
them over 171 words. 38% end `done`, 17% `running`, 12% `needs-owner`, 10% `waiting`, 5% `failed`. 11% hold a table,
10% a published page, 3% an image or video. A question waits 5 minutes for its answer at the median, and under 55
minutes 9 times in 10.

What the owner says to the chat bots: 81 messages (39 a day), half of them 19 words or fewer; 48% short
instructions, 27% long briefs, 10% questions about where things stand, no approvals and no screenshots.

## What follows

1. Speaking is cheap: about an hour of speech a day covers everything typed. Listening is the limit: nobody hears 13
   hours a day, so a spoken result is one sentence, with "more" on request.
2. About a third of the work is visual (screenshots, layout comments). It is parked in a "look later" list, not read.
3. Voice mode (`docs/VOICE.md`) covers 7% of what the owner says: it only takes a choice, listens 8 seconds at most and
   needs the screen on. On the audit day the action log held no voice answer and the speech cache one clip in 14 days.
4. The chat bots already get the same kind of message (short instruction, long brief, status question) with no
   screenshot at all: the bot is the closest thing to an audio front end we have, and the same use cases apply to it.

## Use cases for an audio front end or a bot

| # | The owner wants to | Says | Hears back |
|---|---|---|---|
| 1 | Know what needs them | "what needs me" | The open questions, oldest first, one sentence each |
| 2 | Answer a question | "option two", "yes", or a free sentence | "Sent to <session>" |
| 3 | Hear what finished | "what happened" | One sentence per finished session, grouped |
| 4 | Ask where one thing stands | "what is left on <project>" | Two sentences from that session's last closing text |
| 5 | Give a short instruction | "<project>: <instruction>" | "Sent", or a read-back when the target is unclear |
| 6 | Give a long brief | Up to a minute of speech | A one-sentence read-back, then "send or change" |
| 7 | Correct the agent | "no, <what was wrong>" | "Sent" |
| 8 | Ship | "deploy it", "integrate" | "Say confirm" first: deploy, money and delete always confirm |
| 9 | Start new work | "new session on <project>: <brief>" | The session name and "started" |
| 10 | Park visual work | "later" | "Kept for the screen": it joins the look-later list |
| 11 | Hear more | "more", "repeat", "skip" | The full summary, the same item, or the next one |

Not for the ear: judging a mockup or a layout, sending a screenshot, signing in somewhere by hand.
