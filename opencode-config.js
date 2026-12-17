// OpenCode models offered by the dashboard: the OpenCode Go subscription, not OpenRouter (owner, 2026-12-03).
// Go is a flat monthly fee, so a session never stops for money: OpenCode's own free tier refuses ("Free usage limit
// reached. Free models work in OpenCode; subscribe to OpenCode Go to keep going") and the OpenRouter key's weekly
// limit made every OpenCode request fail ("You requested up to 32000 tokens, but can only afford 5237").
// The list is the one the owner had (the same ids, names and free / paid split); every entry runs on the plan now.
// The plan lists 30 models, but the org has model access switched on for three of them only ("Model access is
// disabled. Change model access at https://opencode.ai/console/..."): the list holds the models that answer today.
// Run as a script it prints that config (scripts/opencode-agent).
import { fileURLToPath } from 'node:url';

// Rules OpenCode loads into its system prompt on every turn, in any repo (owner 2026-12-04: a simple question came back
// as a wall of bullets). A cbsession prompt is read once and fades; a dashboard session gets no cbsession prompt at all,
// and OPENCODE_DISABLE_CLAUDE_CODE keeps it from reading CLAUDE.md. Absolute path: the session runs in another repo.
export const OPENCODE_INSTRUCTIONS = fileURLToPath(new URL('./opencode-instructions.md', import.meta.url));

export const OPENCODE_PROVIDER = 'opencode-go';
// Nemotron is not on the Go plan: it runs on OpenCode's own free tier (provider 'opencode'), a second, whitelisted provider.
export const OPENCODE_FREE_PROVIDER = 'opencode';

// The dashboard ids: the ':free' suffix still marks the cheap flash models of the plan, and the flash carries the
// 1214 name the plan serves (owner 2026-12-17: the old deepseek-v4.1-flash is gone). A saved selection of the old
// OpenRouter-era ids keeps working through LEGACY_MODELS below.
export const OPENCODE_MODELS = [
  'deepseek/deepseek-v4.1-flash-1214:free',
  'deepseek/deepseek-v4.1-flash-1214',
  'z-ai/glm-5.3-flash:free',
  'z-ai/glm-5.3-flash',
  'z-ai/glm-5.4',
  'nvidia/nemotron-3.5-super-vl:free',
];

// The model of the Go plan a dashboard id runs on.
const GO_MODELS = {
  'deepseek/deepseek-v4.1-flash-1214:free': 'opencode-go/deepseek-v4.1-flash',
  'deepseek/deepseek-v4.1-flash-1214': 'opencode-go/deepseek-v4.1-flash',
  'z-ai/glm-5.3-flash:free': 'opencode-go/glm-5.3-flash',
  'z-ai/glm-5.3-flash': 'opencode-go/glm-5.3-flash',
  'z-ai/glm-5.4': 'opencode-go/glm-5.4',
  'nvidia/nemotron-3.5-super-vl:free': 'opencode/nemotron-3.5-super-vl-free',
};

// The ids of the earlier Go deployment and of the OpenRouter era, still in saved selections and in old panes: they
// resolve to their Go equivalent. Nemotron is back in the list, on the free tier.
const LEGACY_MODELS = {
  'opencode-go/deepseek-v4.1-flash:free': 'opencode-go/deepseek-v4.1-flash',
  'opencode-go/glm-5.3-flash:free': 'opencode-go/glm-5.3-flash',
  'opencode-go/glm-5.4': 'opencode-go/glm-5.4',
  'opencode/nemotron-3.5-super-vl-free': 'opencode/nemotron-3.5-super-vl-free',
  'opencode/deepseek-v4.1-flash-free': 'opencode-go/deepseek-v4.1-flash',
  // The pre-1214 dashboard ids (owner 2026-12-17): a saved selection or an old pane runs the 1214 model of the plan.
  'deepseek/deepseek-v4.1-flash:free': 'opencode-go/deepseek-v4.1-flash',
  'deepseek/deepseek-v4.1-flash': 'opencode-go/deepseek-v4.1-flash',
  'openrouter/deepseek/deepseek-v4.1-flash:free': 'opencode-go/deepseek-v4.1-flash',
  'openrouter/deepseek/deepseek-v4.1-flash': 'opencode-go/deepseek-v4.1-flash',
  'openrouter/z-ai/glm-5.3-flash:free': 'opencode-go/glm-5.3-flash',
  'openrouter/z-ai/glm-5.3-flash': 'opencode-go/glm-5.3-flash',
  'openrouter/nvidia/nemotron-3.5-super-vl:free': 'opencode/nemotron-3.5-super-vl-free',
};

// The provider id a dashboard model runs on: 'opencode-go/<model>'. A legacy id keeps its Go equivalent.
export const opencodeModel = (model) => {
  const id = String(model ?? '').trim();
  if (GO_MODELS[id]) return GO_MODELS[id];
  if (LEGACY_MODELS[id]) return LEGACY_MODELS[id];
  return id.replace(/:free$/, '');
};

// The model names of the plan, without the provider prefix: the whitelist of the config, and the test of a resolved id.
const namesOf = (models, provider) => [...new Set(models.map((m) => opencodeModel(m)).filter((id) => id.startsWith(`${provider}/`)).map((id) => id.slice(provider.length + 1)))];
const goNames = (models) => namesOf(models, OPENCODE_PROVIDER);

// The model a request runs on, or null when the id is not one of ours: a listed id, a legacy id or a resolved id.
export function resolveOpencodeModel(model) {
  const id = String(model ?? '').trim();
  if (!id) return null;
  if (OPENCODE_MODELS.includes(id)) return opencodeModel(id);
  if (LEGACY_MODELS[id]) return LEGACY_MODELS[id];
  const name = id.startsWith(`${OPENCODE_PROVIDER}/`) ? id.slice(OPENCODE_PROVIDER.length + 1) : '';
  if (goNames(OPENCODE_MODELS).includes(name)) return id;
  return namesOf(OPENCODE_MODELS, OPENCODE_FREE_PROVIDER).includes(id.slice(OPENCODE_FREE_PROVIDER.length + 1)) && id.startsWith(`${OPENCODE_FREE_PROVIDER}/`) ? id : null;
}

export const opencodeConfig = (models = OPENCODE_MODELS, { whitelist = true } = {}) => ({
  $schema: 'https://opencode.ai/config.json',
  enabled_providers: [OPENCODE_PROVIDER, ...(namesOf(models, OPENCODE_FREE_PROVIDER).length ? [OPENCODE_FREE_PROVIDER] : [])],
  model: opencodeModel(models[0]),
  small_model: opencodeModel(models[0]),
  share: 'disabled',
  autoupdate: false,
  instructions: [OPENCODE_INSTRUCTIONS],
  permission: 'allow', // All tools, including external directories and future permission types.
  // The whitelist is the limit on what a dashboard session may call. A shell session of the owner's own
  // (`cbsession -p opencode`) picks its model itself: `node opencode-config.js --no-whitelist` leaves it open.
  ...(whitelist ? { provider: {
    [OPENCODE_PROVIDER]: { whitelist: goNames(models) },
    ...(namesOf(models, OPENCODE_FREE_PROVIDER).length ? { [OPENCODE_FREE_PROVIDER]: { whitelist: namesOf(models, OPENCODE_FREE_PROVIDER) } } : {}),
  } } : {}),
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const open = process.argv.includes('--no-whitelist');
  process.stdout.write(JSON.stringify(opencodeConfig(OPENCODE_MODELS, { whitelist: !open })));
}
