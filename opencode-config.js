// The four free OpenRouter models OpenCode may use, one per provider (owner 2026-12-01), and the config that holds it to them.
// Each fixed a small bug on codebox before it was listed. Run as a script it prints that config (scripts/opencode-agent).
import { fileURLToPath } from 'node:url';

export const OPENCODE_MODELS = [
  'particle-ai/particle-1:free',
  'nvidia/nemotron-3.5-super-vl:free',
  'baidu/ernie-5.5-flash-preview:free',
  'liquid/lfm-3-1.7b:free',
];

export const opencodeConfig = (models = OPENCODE_MODELS) => ({
  $schema: 'https://opencode.ai/config.json',
  enabled_providers: ['openrouter'],
  model: `openrouter/${models[0]}`,
  small_model: `openrouter/${models[0]}`,
  share: 'disabled',
  autoupdate: false,
  permission: { edit: 'allow', bash: 'allow', webfetch: 'allow', external_directory: 'allow' },   // owner default: no permission prompts
  provider: { openrouter: { whitelist: [...models] } },
});

if (process.argv[1] === fileURLToPath(import.meta.url)) process.stdout.write(JSON.stringify(opencodeConfig()));
