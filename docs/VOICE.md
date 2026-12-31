# Voice mode: work from the phone, the car or the gym

Goal: hear what needs you, answer by voice, keep the fleet moving without looking at a screen.

## What existed before this round

- Text to speech: the server renders speech with piper (`/api/tts/<hash>`, cached WAV), played by `public/audio-chip.js`. A chip renders only when you tap play (piper starts for that render and exits; nothing stays resident). Chips read
  a question or a reply, not the options.
- Speech to text: whisper on the server (`POST /api/transcribe`), used by the dock mic (tap to start, tap to stop). The transcript was typed
  into the active session; it was never matched to an open question.
- Questions: stops classified by `stall.js` (`stall.options`, `deriveButtons` in `public/buttons.js`) and the manager's ledger of open asks
  (`/api/owner-asks`). Answered by tapping the ask popup.
- Push: Web Push with a polled feed (`public/sw.js`), digest tiers in `push.js`. Notifications had no buttons.
- Not there: no hands-free queue, no spoken options, no spoken answer, no Media Session, no wake lock, no spoken "what happened".

## What this round built

1. **Queue** (`GET /api/voice/queue`): the open needs-you items, P0 first then oldest. A stop is included when it escalated or waits with options
   or an owner decision. Left out: the manager's own sessions, paused sessions, stops with an automatic answer pending, plain finished turns.
   Ledger asks are included. Each item has a spoken `script`, for example: "alpha needs you. Which approach? Option 1: ... Option 2: ...,
   recommended. Say a number, recommended, yes, no, wait, skip, or repeat."
2. **Spoken answers** (`POST /api/voice/answer`): the transcript is matched to an option of the item. It understands numbers and words
   ("two", "option 2", "the second one"), "recommended", yes and no, "wait", "skip", "next", "repeat", "stop", "what happened" and
   "confirm" / "cancel". "One or two" is not understood and nothing is sent. The item is re-read first; if the stop changed or went away the
   answer is refused (409). A session with a draft in its input box is never typed into. From the dashboard (voice view or notification button) the answer is sent as actor `owner-voice` and logged as
   an owner choice, like a popup tap; from any other caller it is `unnamed`, not logged as your choice, and refused (409) while the box holds
   unsent text (REFERENCE "Who a request is from"). A ledger ask is sent to the manager session as `Answer: <Qid> <n>` and confirmed aloud as "Sent option 1 for Q12 to the manager (<session>)"; a ledger question about a sensitive topic needs "confirm" whatever the option says.
3. **Confirm for sensitive topics**: an option that touches deploy, push, delete, credentials, money or customers is not sent until you say
   "confirm". Say "cancel" to drop it. This is the spoken twin of the double tap.
4. **Spoken digest** (`GET /api/voice/digest?minutes=60`, or say "what happened"): open items, sessions that finished a turn, sessions started
   or ended, "Decided for you" (the manager's `decidedView`, read in-process; if that fails, a count of answers typed for you), deploys finished or
   failed, quota above 80 percent. At most 900 characters, plain sentences.
5. **Voice mode page** (`/?voice=1`; the More menu has no Voice mode entry any more, owner 2026-12-06): big Start/Stop, Next, Repeat, Digest and Answer buttons, a mic level bar,
   speed 1x / 1.25x / 1.5x and an auto-listen switch (both remembered on the phone). The loop reads an item, listens until you stop talking
   (about 1.2 seconds of quiet, 8 seconds at most), sends the answer, says what it did, moves to the next. With nothing open it says "Nothing
   needs you." and checks every 20 seconds, with a chime before a new item. Speech comes from piper, with the browser voice as fallback. The
   option buttons on the page are a touch fallback and use the same checks.
6. **Headset and car buttons** (Media Session): play and pause start and stop the loop, next skips, previous repeats; the title is the session.
   The screen stays on while the loop runs (Screen Wake Lock, taken again when the page comes back to the front).
7. **Notification buttons** (screen off): a needs-you push for a stop with a recommended option that is not sensitive gets "Do recommended"
   and "Wait" (when the stop has a wait answer), plus "Speak it" which opens the voice page. Android shows only two buttons on many devices;
   "Wait" is dropped first. A sensitive option is never answered from a notification: it opens the app. "Needs you" alerts are digest-tier unless they are P0, so the buttons appear only when a digest holds exactly one stop;
   interrupt-tier pushes always have them. An id in a button covers the stop id and a hash of the question and options, so a tap on an
   old notification never answers a newer stop (409 "stop changed").

## Using it

**In the car (Android):** install the PWA (More menu > Install app) over the HTTPS address, open Voice mode (`/?voice=1`) before you drive, tap Start once
(browsers allow audio and the mic only after a tap), mount the phone, leave the screen on, use the headset's play/pause (start/stop), next
(skip) and previous (repeat). Say "what happened" for the digest.

**At a device (round 9):** say "ready for 30 minutes on the pixel" (or just "ready for 30 minutes" for the session being read) while a stop is open. Until the window ends, sessions that ask you to pair, press, plug or power-cycle that device are told to retry it themselves (stop after 2 failures); the third ask comes to you. `POST /api/ready` does the same by tap.

**At the gym:** same, with the phone in your pocket and a headset. If you lock the screen the loop pauses (see limits); the notification buttons
still work: "Do recommended", "Wait", or "Speak it" when you pick the phone up.

## Companion mode (`/?companion=1`, More menu)

The whole fleet on one phone screen: Needs you, Running and Done, one big Speak button and a keyboard.
The top bar starts something new (+ and the lightning) and holds the settings; the bottom bar (Speak, keyboard) talks to the card on screen.

- A question shows its choices as buttons. Speech and typed text are answers too; spoken text is shown with Send and Change first.
- Text never goes into a live menu on the terminal, a session with an unsent draft, or a closed session.
- A Done or Running line opens as a card: Clear (Done), and Ask (the big button) talks to that session. Small icons beside the status or time replay the card's audio, open or close its log, and open the session in the normal dashboard view (questions have these icons too).
- **Always listening** (headphones): no tap needed. An exact choice is sent at once; other words are read back and wait for "yes".
  What you can say (`public/voice-commands.js`; only a whole phrase counts, anything else is words for the card):

  | Say | It does |
  | --- | --- |
  | "read needs you", "read running", "read done" (or the word alone) | opens that list and reads the first 5 with their line |
  | "list needs you", "list running", "list done", "list" | the same, names only (10) |
  | "last done", "read done 2", "second running" | opens and reads that one |
  | "read 1", "select 2", "first item" | that item of the list on screen |
  | "select session deploy", "read deploy" | the session with that name, in any list |
  | "next", "previous" | the card after or before, in the same list |
  | "replay", "reread", "again" | reads it again |
  | "speed up", "speed down", "speed 1.25" | the voice speed (0.5 to 3) |
  | "create new for project X with prompt Y" | shows and reads the task; "send" starts it, "cancel" drops the words so you can say them again, "back" leaves |
  | "new task", "new task for X" | the project picker (say its name), or dictation for X |
  | "option 2", "yes", "no", or the choice's words | answers the question on screen |
  | "later", "clear", "back", "open", "brainstorm", "stop" | as the buttons; "stop" ends listening |

  It does not listen while it reads: tap the big button to cut a reading short.
- **New task** (+): pick a project chip (starred ones first, then the last 5 used, 10 at most; More shows all), then say or type the task.
  Picking a project starts listening at once: Stop, or 20 s of quiet, ends it (3 minutes at most). The server cuts the silence
  before and after the speech and stores it as small Opus (`/api/transcribe?trim=1`), then the text shows with Send or Change.
- **Lightning button**: say a command from the table and it runs after about a second of quiet; from then on it keeps listening, without another
  tap, until "stop" (not remembered for the next visit). Any other words are an idea for a brainstorm.
- **Brainstorm** (lightning button, then an idea): a new task without the project choice. Say the idea, then Send: a normal session starts in
  `~/brainstorm`, one local git folder shared by every brainstorm (notes, rules and memory; `brainstorm-folder.js` creates it at the
  first use). No worktree, no remote, and a hook refuses a push. Its questions and results come back as cards like any session's.
- The voice reads content only: project, question, result. A tapped card does not repeat the project.
- It works with the screen on (the page holds a wake lock). It is not a call: with the phone locked it stops listening.

Server: `companion.js`. Page: `public/companion-view.js`, speech in and out in `public/speech-io.js` (shared with Voice mode).

## Honest limits

- iOS Safari and the iOS PWA cannot record the microphone with the screen locked, and suspend page scripts in the background.
- Android also suspends page scripts when the screen is off unless audio is playing. The loop therefore needs the screen on (wake lock keeps
  it on while the page is visible), or you rely on notifications and their buttons. Between spoken lines no audio plays, so headset buttons may
  go to another app; keep the page in front.
- Speech recognition runs on the server (`/api/transcribe`: TinyASR or whisper, see [Speech models](#speech-models)), not the browser's Web
  Speech API. It needs the optional `faster-whisper` install and a secure context (https) for the microphone. Short answers can be misheard; anything not understood is asked again, never guessed.
- No wake word: the loop listens after each question, not all the time.
- Server renders are niced (10), limited to 2 cores and run one at a time (`tts.js`; `tts-piper-shim.py` sets the onnxruntime thread
  count, `GHOSTY_TTS_THREADS`). 8000 characters, the most one render accepts, take about 1 minute on codebox; later renders wait their turn,
  so voice mode can fall back to the browser voice (15 s) while a long one runs. The read-aloud chip waits up to 10 minutes.
- Piper is English only, one voice. The first rendering of a new sentence takes a moment; the browser voice speaks when piper is missing.
- A notification button needs the service worker to reach the server; if the phone is offline it shows "Not answered".

## Speech models

Tested on codebox on 2026-12-31 (6 cores, no GPU, no AVX2). Both newcomers are better than what we had: TinyASR by measurement, NeuTTS by the
owner's ear. Only TinyASR can run here.

| | Before | Newcomer | Decision |
|---|---|---|---|
| Speech to text | faster-whisper `base` | [TinyASR](https://github.com/dkaraush/tinyasr) (Apache 2.0) | **Switched** for English and French |
| Text to speech | piper, `en_US-amy-low` | [NeuTTS Mini 1](https://huggingface.co/neuphonic/neutts-mini-1) | **Better voice, but piper stays**: NeuTTS needs a processor with AVX2 |

**TinyASR**, 120 clips (60 clips, each quiet and with street noise), 4 threads:

| | whisper `base` | TinyASR |
|---|---|---|
| Words wrong, English, quiet / noisy | 4.3 % / 7.5 % | 3.2 % / 5.5 % (may be chance) |
| Words wrong, French, quiet / noisy | 27.2 % / 39.5 % | 6.4 % / 10.2 % |
| Time per clip of about 5 s | 2.6 to 2.9 s | 1.0 to 1.3 s |
| Peak memory | 362 MB | 211 MB |

How it is used (`scripts/transcribe.py`): a detector picks the language. English and French go to TinyASR. Whisper is loaded only when needed:
for another language, when TinyASR hears no words (it misses some one-word answers such as "yes" or "two"), or when TinyASR is not installed.
Then both models are in memory until the worker stops (10 idle minutes). Install with `scripts/install-tinyasr.sh`; `STT_ENGINE=whisper` in
the service environment switches back.

**NeuTTS Mini 1**: the owner's choice for the voice (2026-12-31), heard on the vendor's demo. Its speed and memory on codebox are not measured:
the engine refuses to start ("this processor has no AVX2"). To switch later: give the virtual machine a processor type with AVX2 (it restarts
the machine), accept the licence on Hugging Face (paid for commercial use from $1M yearly revenue), then measure speed before replacing piper.

## MANUAL checks on the phone

1. Open the PWA at `/?voice=1` (the More menu has no Voice mode entry any more, owner 2026-12-06). The page is full screen with big buttons; Close returns to the dashboard.
2. Tap Start with a stop open. You hear the session, the question and the options. The state line shows Reading, then Listening, with the mic bar moving.
3. Say "option two" (or "recommended"). It sends, says "Sent ... to <session>", and the stop disappears from the dashboard. Say a nonsense word: it asks again.
4. With a stop that touches a sensitive topic: it asks you to say "confirm"; "cancel" drops it.
5. Say "what happened": you hear the digest. Press Digest: same.
6. With nothing open you hear "Nothing needs you." Open a new stop from another session: a chime, then the item.
7. Change speed to 1.5x and turn auto-listen off; reload; the settings are still there. With auto-listen off, tap Answer to speak.
8. Connect a headset or Bluetooth: play/pause toggles the loop, next skips, previous repeats; the lock screen shows the session name.
9. Leave the screen idle for a minute while the loop runs: the screen stays on. Switch to another app and back: it keeps going.
10. Lock the phone with a stop open: the notification shows "Do recommended" (when the stop has a safe recommended option) and "Speak it". Tap
    "Do recommended": a notification says Answered and the session continues. Tap "Speak it": the voice page opens.
11. Type a draft into a session's input box, then answer that stop by voice: it refuses and says there is a draft.
