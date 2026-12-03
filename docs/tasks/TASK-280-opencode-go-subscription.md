# TASK-280 — The OpenCode agent runs on the OpenCode Go subscription, not on OpenRouter

**Goal:** An OpenCode session started from the dashboard answers on every listed model, and no OpenCode request
ever touches the OpenRouter weekly limit (the router key belongs to the manager's Jev calls).

**Done when:**
1. `opencode-config.js` resolves every dashboard model to `opencode-go/<model>`, the config enables only that
   provider, and `scripts/opencode-agent` never passes the OpenRouter key to the process.
2. A live `scripts/opencode-agent run` answers on the default model and on every other listed model (proof in the
   log below).
3. No `providerID=openrouter` request appears in the OpenCode log after the change.
4. `npm test -- test/opencode.test.js test/agent-media.test.js test/new-session-dialog.test.js` passes.
5. The lane merged it and the deployed dashboard offers the Go models.

**Reported by:** owner, 2026-12-03, with the OpenRouter error of an OpenCode session:
"This request requires more credits, or fewer max_tokens. You requested up to 32000 tokens, but can only afford 5237."

**Branch:** `feat/opencode-go-subscription`.

## Why

Two different failures, one cause: the OpenCode agent was calling providers that have no credit to give.

| what the dashboard offered | what answered | the error |
|---|---|---|
| `opencode/deepseek-v4.1-flash-free` (the preselected model) | OpenCode's own free tier | "Free usage limit reached. Free models work in OpenCode; subscribe to OpenCode Go to keep going" |
| `openrouter/deepseek/deepseek-v4.1-flash` (the paid entry) | the OpenRouter key | "You requested up to 32000 tokens, but can only afford 5237" |

OpenCode asks for 32000 output tokens on every request. The OpenRouter key's weekly limit could only afford 5237
of them, so every request through that key failed; the Zen free tier is exhausted by other use. The owner already
pays the **OpenCode Go** subscription (20 EUR/month, the "OpenCode Go" line of the usage sheet): a flat fee, so a
session never stops for credits. The fix is to point the agent at the plan the owner already has.

The plan lists 30 models, but the org has **model access** switched on for only some of them ("Model access is
disabled. Change model access at https://opencode.ai/console/..."). The dashboard may only offer models that answer
today: the list below was probed model by model with a real request.

## What was built

**`opencode-config.js`** — the dashboard ids are the ones of the OpenRouter era, unchanged (`deepseek/deepseek-v4.1-flash:free`,
`deepseek/deepseek-v4.1-flash`, `z-ai/glm-5.3-flash:free`, `z-ai/glm-5.3-flash`, `z-ai/glm-5.4`): the picker shows the
same names and the same free / paid split as before, and each id resolves to the model of the Go plan behind it.
The config enables that provider alone and whitelists the plan models. The ids of the OpenRouter era and of the
first Go list still resolve (saved selections, panes started before the change): `deepseek/deepseek-v4.1-flash:free`,
`z-ai/glm-5.3-flash`, `nvidia/nemotron-3.5-super-vl:free` and the resolved `openrouter/...` and `opencode-go/...` ids
map to their Go equivalent. Nemotron is not on the plan: since 2026-12-03 it is listed again and runs on OpenCode's free tier (provider `opencode`, whitelisted).

**`scripts/opencode-agent`** — the launcher hands OpenCode the Go key (the environment, else the checkout's env
file, else the Go login of the unified gateway) and **not** the OpenRouter key: an OpenCode session cannot spend
the router's credit even by mistake. OpenCode reads its own login (`auth.json`, provider `opencode-go`) as well, so
the key in the environment is only a fallback for a fresh install.

**`public/app.js`** — the New session dialog offers the same five models, now the Go ones.

**`public/agent-media.js`** — `deepseek-v4-pro` reads no picture (text only in the models.dev catalog), so it joins
the text-only models that hide the attach and voice controls, for the day the owner switches it on.

**Docs** — `docs/REFERENCE.md` (the OpenCode section and the free box), `docs/RELEASE-NOTES.md`.

## The models (probed with a real request on 2026-12-03)

The plan lists 30 models; the org has **model access** switched on for three of them. All 30 were probed with a real
request (`opencode run -m opencode-go/<model>`): 27 answered "Model access is disabled. Change model access at
https://opencode.ai/console/...", three answered.

| dashboard id | model of the plan | access | vision |
|---|---|---|---|
| `deepseek/deepseek-v4.1-flash:free` | deepseek-v4.1-flash | answers | yes (the default) |
| `deepseek/deepseek-v4.1-flash` | deepseek-v4.1-flash | answers | yes |
| `z-ai/glm-5.3-flash:free` | glm-5.3-flash | answers | yes |
| `z-ai/glm-5.3-flash` | glm-5.3-flash | answers | yes |
| `z-ai/glm-5.4` | glm-5.4 | answers | yes |

The picker keeps the list of the OpenRouter era (owner, 2026-12-03: "we should have same as before but running on
opencode"): the same names, the same free / paid split, every entry on the plan. The first Go list offered only three
models under new names, so DeepSeek was gone from the New session dialog (the free box starts unticked and DeepSeek
sat in the free group). Nemotron is not on the plan, so its slot holds `glm-5.4` — enabled and stronger than the
model it replaced. The owner can switch more models on in the Go console; a model that answers may then be added to
`OPENCODE_MODELS`. Until then the list holds only what works, because a blocked model is a session that dies with
"Model access is disabled".

## Proof

- The failing requests of 2026-12-03, from the OpenCode log of the box:
  `providerID=opencode modelID=deepseek-v4.1-flash-free ... "Free usage limit reached"` (15:20, 15:22) and
  `providerID=openrouter modelID=deepseek/deepseek-v4.1-flash ... "can only afford 5237"` (15:55).
- After the change: `scripts/opencode-agent run -m opencode-go/<model> "Reply with exactly: OK"` answers `OK` on
  every listed model.
- The OpenCode log after 16:00 on 2026-12-03: 70 requests on `providerID=opencode-go`, **0** on `providerID=openrouter`.
- `npm test -- test/opencode.test.js test/agent-media.test.js test/new-session-dialog.test.js test/cbsession.test.js`:
  30 tests, 0 failures.

## Not changed

- The OpenRouter allowlist (`openrouter-allowlist.json`) and the router key: the manager's Jev calls still use
  them, and their weekly limit is the owner's own budget.
- The OpenCode Zen provider (`opencode/...`): the agent does not use it any more. The Go plan is the subscription
  the owner pays for.
