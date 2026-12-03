# TASK-74 — Links the owner reads are tailnet links

**Goal:** Every dashboard URL in a text the owner reads (the closing text, the `Verification:` rows, the `evidence:`,
a task document, a push) is the tailnet base URL, never `http://127.0.0.1:7777`.

**Done when:**
1. AGENTS.md carries the owner rule (dated 2026-12-03): a dashboard link the owner reads is the tailnet base URL
   (`PUBLIC_URL` of the service env), never a loopback URL; another local service keeps its address.
2. A dashboard URL written as a loopback URL opens at the origin the reader is on when it is clicked in a card, and
   a markdown link to it is rewritten the same way.
3. The body of a push is rewritten to `PUBLIC_URL` before it leaves, so the link works on the owner's phone.
4. `npm test -- test/dash-links.test.js test/term-links.test.js test/push.test.js` passes, and the docs (REFERENCE,
   INSTALL, MAP, RELEASE-NOTES) name the behaviour.
5. After the deploy, a headless check on the tailnet URL shows the rewrite working (screenshot path and URL in the
   closing text).

**Reported by:** owner, 2026-12-03 ("agent must never use localhost link on the session and use the tailscale base
url"), after a session closed with `evidence: … http://127.0.0.1:7777/?usage-page=1`.
**Branch:** `fix/tailnet-links-20261203`.

## Why

The owner reads a session's card on their phone. On a phone, `http://127.0.0.1:7777/?usage-page=1` is the phone
itself: the link is dead exactly where it is read. A loopback URL works on the box and nowhere else, so every
dashboard URL an agent writes is a link the owner cannot follow.

The tailnet base URL is the `PUBLIC_URL` of the service env (`https://<machine>.<tailnet>.ts.net`; read it with
`tailscale serve status` or `grep PUBLIC_URL .env`). It is deployment data and is never written in this repository.

## What was built

**The rule** (`AGENTS.md`, "Links the owner reads are tailnet links"): an agent writes the tailnet URL in the text
the owner reads. The name itself stays out of the repository.

**The safety net** (`public/dash-links.js`, shared by the browser and the server):

| where | what happens | code |
|---|---|---|
| a URL in a card (the terminal) | the link opens at the origin the reader is on; the tooltip shows it | `public/term-links.js` (`registerUrlLinks`) |
| a markdown link (`[label](url)`) | the `href` is rewritten the same way | `public/md.js` (`renderMd`) |
| the body of a push (the phone) | the text is rewritten to `PUBLIC_URL` before it is sent | `push.js` (`createAlerts`) |

Only the dashboard's own port is rewritten (`DASH_PORT` = the server's `PORT`, 7777 by default): another local
service (Langfuse on 8099, a dev server) keeps its address, and a URL that is already a tailnet URL is left alone.
Without a reader origin (no `PUBLIC_URL`, no browser origin) nothing is rewritten, so nothing breaks on a box
without a tailnet.

**The server** (`server.js`) passes its own `PORT` to `createAlerts`, so a deployment on another port is rewritten
too.

## Tests

`test/dash-links.test.js` (the rule itself: the URL, the text, the other services, the port), `test/term-links.test.js`
(the link the owner clicks), `test/push.test.js` (the body that reaches the phone).
