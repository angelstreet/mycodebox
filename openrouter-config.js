import { OPENROUTER_MODELS } from './new-session.js';

const models = Object.fromEntries(OPENROUTER_MODELS.map((id) => [id, {}]));
process.stdout.write(JSON.stringify({
  '$schema': 'https://opencode.ai/config.json',
  model: `openrouter/${OPENROUTER_MODELS[0]}`,
  small_model: `openrouter/${OPENROUTER_MODELS[0]}`,
  enabled_providers: ['openrouter'],
  provider: { openrouter: { npm: '@ai-sdk/openai-compatible', options: { baseURL: 'https://openrouter.ai/api/v1' }, models } },
  permission: 'allow', share: 'disabled', autoupdate: false,
}));
