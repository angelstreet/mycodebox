# Owner usage audit: what the owner says and what they are shown

Why: the owner has to watch screens to work on codebox. To design an audio way of working (and a better chat bot) we
first measure what the owner really types and what the agents really put in front of them.

How to redo it (read only, a few seconds):

```bash
scripts/owner-usage-audit.py --days 2 --bots                      # counts only, safe to paste
# add --owner-name <first name> to also leave out bot lines that name the owner
scripts/owner-usage-audit.py --days 2 --bots --samples /tmp/s.md  # plus real messages per use case: private
```

The samples file holds the owner's own words, project names and customer names. The script refuses a path inside this
repo; never commit it or paste from it into a file here.

## How it counts

- Source: the Claude Code transcripts in `~/.claude/projects/*/*.jsonl`, main thread only. With `--bots`, also the chat
  bot logs in `<state>/bots/*/messages.jsonl` (lines with `from: owner`).
- **Owner message**: a user turn that is not a tool result, does not start like a harness message (`HARNESS` in the
  script) and was not written by another agent. "Another agent" is: an `AGENT` opening (a review, a brief, a relayed
  report) or a text the send log (`<state>/stalls.jsonl`) shows was typed by somebody who is not the owner. For bots:
  the same openings, a line naming the owner in the third person (`--owner-name`), or long edited prose. All of this is by pattern: a new
  agent wording is counted as the owner's until it is added.
- **Closing text**: the last assistant text before the next user turn, which is what the reader shows. It includes turns
  the owner never opened, so "words shown" is an upper bound of what was read.
- **Use case**: first match wins, in the order of `USE_CASES`, on the words without the attached picture (a screenshot
  is how a message is shown, not what it is for). A hand check of 40 random messages found about 5 in the wrong use
  case, so read the shares as rough sizes.

## Results (28 to 30 December 2026, 2 days)

| | Coding sessions | Chat bots |
|---|---|---|
| Owner messages a day | 175 | 30 |
| Owner words a day | 4,300 (about 29 min of speech) | 2,100 (about 14 min) |
| Words per message, median / 9 in 10 under | 14 / 50 | 13 / 45 |
| With a screenshot | 25% | 0% |
| Lines from other agents, left out | 14 | 20 |
| Shown to the owner a day | 691 closing texts, 131,000 words (9.5 h to read, 12.9 h to hear) | 167 replies, 15,000 words (about 1.5 h to hear), median 69 words |

Corrections to the first pass: it counted agent-written prompts as the owner's (it said 10,350 words and 69 minutes a
day; the real figure is under half), and it filed every message with a screenshot under "send a screenshot", hiding
that most of them report a problem or ask for a change of looks.

The words shown are an upper bound: the dashboard keeps no record of which closing texts were opened. 253 of the 368
sessions started in the window were started by another session, so much of that text was never addressed to the owner.

## What follows

1. Speaking is cheap (under 45 minutes a day for both). Listening is the limit: a spoken result is one sentence, with
   "more" on request, and only for work the owner asked for, not for sessions agents started.
2. About a quarter of what the owner tells coding sessions needs a picture. It goes to a "look later" list.
3. The bots are the nearest thing to an audio front end: a short first reply in about 7 seconds that restates the ask,
   a push when the answer lands, a play button per reply. What they lack is hands-free use and reliable follow-up.

## Use-case catalogue

Share = share of the owner's messages in coding sessions / to chat bots. "Audio today" = voice mode
(`docs/VOICE.md`), which reads only open questions and knows no bot. "Bot today" is judged from the owner and bot
exchanges of 28 to 30 December (examples reworded).

| # | Use case | Share s / b | By ear? | Audio today | bot today | Evidence |
|---|---|---|---|---|---|---|
| 1 | Approve or pick an option | 8% / 0% | Yes | Works for listed options (yes, a number) | Partly | Bots ask in prose, with no option to tap; the owner answers in free words. |
| 2 | Say a step is done (login, cable, approval) | 1% / 11% | Yes | No | Partly | "Approved" resumes the work; the same approval is asked again daily and the owner complained. |
| 3 | Ask where things stand | 5% / 10% | Yes, in two sentences | Partly: "what happened" digest, not one project | Partly | Answers are good when asked, but the owner had to ask again and again; once a promised next step had not been started overnight. |
| 4 | Ask a question (why, how, can we) | 11% / 10% | Yes | No | Works | Direct yes or no first, then the reason. |
| 5 | Short instruction | 36% / 39% | Yes | No | Works | Restated in one line within seconds ("Got it, I'll ..."), which is the read-back. |
| 6 | Long brief (26+ words) | 12% / 8% | Yes, up to a minute, read back | No (8 s listening) | Works when typed | Same restatement; a pasted audit got a judged answer and a task. |
| 7 | Correct or reject | 5% / 5% | Yes, unless visual | No | Works, after a wasted round | The fix is taken at once; "too complex" came back several times on first drafts of mockups. |
| 8 | Report a problem | 11% / 11% | Partly: half carry a picture | No | Partly | Text reports are investigated; the owner sent the bots no picture at all. |
| 9 | Change how something looks | 10% / 2% | No: park it | No | Partly | Builds a mockup and sends it; judging it still needs the screen. |
| 10 | Start or hand off work | 1% / 2% | Yes | No | Works | "Send a worker to build it" starts a session and reports back. |
| 11 | Ship | 1% / 2% | Yes, confirm first | Partly: confirm on options only | Works | Merges and deploys, then reports; no spoken confirm step. |
| 12 | Check a fact the agent got wrong | inside 4 and 7 | Yes | No | Partly | "Check again", "double-check where I bought it": stale plan or registrar facts. |
| 13 | Know what needs me | not typed | Yes | Works for sessions only | Partly | A bot can push "needs you" items to its panel; voice mode does not read them. |
| 14 | Hear what finished | not typed | Yes, one sentence each | Partly: digest, sessions only | Partly | Push "replied" per reply; replies of 180 words or more are 1 in 10; no digest across bots. |
| 15 | Park visual work for later | not typed | Yes ("later") | No | Not at all | No look-later list exists. |
| 16 | Hear more, repeat, skip | not typed | Yes | Works inside the queue | Not at all | A play button replays one whole reply. |

The ranked list of what to improve first is a published page (`/p/owner-usage-priorities/` on the dashboard); the owner
decides from it what gets built.
