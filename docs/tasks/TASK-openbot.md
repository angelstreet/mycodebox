# TASK-openbot — OpenBot bots next to the Hermes bots

Status: parked (owner 2026-12-07: "for later"). Plan only; no code or VM change made yet.

Owner ask: install CopilotKit OpenBot (github.com/CopilotKit/OpenBot, MIT, v1.2.12 on 2026-12-06) on the Hermes VM
(ssh alias `openclaw`) and run it in parallel with Hermes until the owner picks one. Same setup for both: one bot per
project, a `Hermes` / `OpenBot` badge to tell them apart, the same thread mechanism, model fallback, settings, goals.

## Goal

Each project has a Hermes bot and an OpenBot bot in the Bots tab, driven by one shared setup, so the owner can compare
them side by side.

## Done when

1. OpenBot runs on the Hermes VM, loopback only, reachable on the tailnet, without touching Hermes or OpenClaw.
2. A bot record has `engine: "hermes" | "openbot"`; an OpenBot bot sends turns, keeps threads apart, shows usage.
3. One shared setup (soul, goals, skills, read-only, connectors, model chain) is written to both engines.
4. The bot row, card and thread header show the engine badge.
5. Touched tests pass; `docs/REFERENCE.md` describes the OpenBot backend.

## Owner decisions needed before step 1

- **Threads stored at CopilotKit.** OpenBot needs CopilotKit Intelligence for threads and memory. Self-hosting it is a
  macOS preview or Kubernetes only, so on the Linux VM the realistic choice is the managed service (free plan): the
  conversations leave our VM.
- **CopilotKit account.** The owner signs in once (`npx copilotkit@latest login --device` from the VM, device code in
  any browser); only the owner holds that credential.

## What was found (2026-12-07)

- VM: 3.7 GB RAM free, 17 GB disk free (83 % used), Docker 20.10 (old, no Compose v2), no Bun. OpenClaw's personal
  gateway and Hermes already run there.
- OpenBot sizing: 2 GB minimum, 4 GB recommended, about 1 GB more per browser in use; image about 1.4 GB.
- Single-image deploy: `docker run -p 127.0.0.1:3001:3001 --env-file .env -e EMBEDDED_POSTGRES=on
  -v openbot-data:/var/lib/postgresql ghcr.io/copilotkit/openbot:<tag>` (app + API on 3001).
- Required env: `DATABASE_URL` (or embedded), `KEY_ENCRYPTION_KEY`, `INTELLIGENCE_API_URL`,
  `INTELLIGENCE_GATEWAY_WS_URL`, `CPK_INTELLIGENCE_API_KEY`; `OPENBOT_SINGLE_USER=true` (no sign-in; tailnet is the gate).
- Models: `OPENAI_BASE_URL` + `BOT_MODEL` take any OpenAI-compatible endpoint (MiniMax works). No per-bot fallback
  chain: one model for the install, a person may switch in the composer.
- Threads: OpenBot conversations map 1:1 to our threads (REST `/api/v2/organizations/default/conversations`,
  `.../conversations/{id}/messages`, Bearer API key; live runs over WebSocket, spec in `api/asyncapi.yaml`).
- Connectors: custom MCP servers by URL only (no stdio); private addresses must be listed in
  `AGENT_ENDPOINT_ALLOWED_HOSTS`. Policies are Cedar rules (fail closed).

## Plan

1. **VM install (no code).** Free RAM or add RAM to the VM (check whether the voice server still needs to run);
   update Docker with Compose v2; run the image on loopback with embedded PostgreSQL as a user service; ssh tunnel on
   codebox + tailnet-only `tailscale serve` on a new port (same chain as the Hermes Webapp); connect managed
   Intelligence; a LiteLLM proxy on loopback gives MiniMax M3 -> M3.1 Flash fallback, reusing the VM's MiniMax key.
   Prove by hand: create a bot, two threads stay apart, usage in the reply, forced main failure answers from Flash.
2. **Settings parity** (one OpenBot bot per project):

   | Setting | Hermes | OpenBot |
   |---|---|---|
   | Personality + goals | `SOUL.md` | the bot's instructions, same merge (`bots-shared.js`) |
   | Repo rules | turn runs in the repo clone | read-only clone in the bot workspace if possible, else `AGENTS.md` in the instructions |
   | Models | main + fallbacks | via LiteLLM |
   | Skills | `~/hermes/shared/skills` | pushed through the skills API |
   | Read-only | toolsets off | Cedar forbid rules (shell, file write, form submit) |
   | Connectors | `mcb_ro_mcp.py` stdio | same script behind a small loopback HTTP MCP wrapper |

3. **Code (this repo).** `engine` field in `bots.json` (default `hermes`; replaces the unused `remote-cli` type);
   an OpenBot client in `bots-service.js` (REST turn, thread = conversation, usage chip, Langfuse tag
   `agent:openbot`); shared apply writes both engines; engine badge in `public/bots-view.js` and the side list; New
   bot dialog engine choice; health button + More menu link; tests with a fake API (`test/bots-*.test.js`).
4. **Compare.** Create `codebox-ob` and `vpt-ob` next to `codebox` and `vpt`; same questions, compare speed, tokens
   and answers. Dropping the losing engine is a config change plus deleting its bots.

## Risks

- RAM on the VM (OpenClaw + Hermes + OpenBot + browsers) can hit the OOM killer: size before installing.
- Managed Intelligence = conversation data at CopilotKit; repo content a bot reads goes there too.
- OpenBot releases daily and its API is young: pin an image tag, upgrade on purpose.
