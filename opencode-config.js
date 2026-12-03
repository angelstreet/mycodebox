// The free models offered by the dashboard and their provider routing.
// The first is the default model (normal, free): Deepseek V4.1 flash, then glm-5.3-flash and nemotron-3.5 free.
// Run as a script it prints that config (scripts/opencode-agent).
import { fileURLToPath } from 'node:url';

export const OPENCODE_MODELS = [
  'deepseek/deepseek-v4.1-flash:free',
  'z-ai/glm-5.3-flash:free',
  'nvidia/nemotron-3.5-super-vl:free',
  'baidu/ernie-5.5-flash-preview:free',
];

// Keep dashboard IDs compatible with saved selections; resolve each to its actual provider.
export const opencodeModel = (model) => ({
  'deepseek/deepseek-v4.1-flash:free': 'opencode/deepseek-v4.1-flash-free',
}[model] || `openrouter/${model}`);

export const opencodeConfig = (models = OPENCODE_MODELS) => ({
  $schema: 'https://opencode.ai/config.json',
  enabled_providers: ['opencode', 'openrouter'],
  model: opencodeModel(models[0]),
  small_model: opencodeModel(models[0]),
  share: 'disabled',
  autoupdate: false,
  permission: 'allow', // All tools, including external directories and future permission types.
  provider: Object.fromEntries(['opencode', 'openrouter'].map((provider) => [provider, {
    whitelist: models.map(opencodeModel).filter((id) => id.startsWith(`${provider}/`)).map((id) => id.slice(provider.length + 1)),
  }])),
});

if (process.argv[1] === fileURLToPath(import.meta.url)) process.stdout.write(JSON.stringify(opencodeConfig()));
