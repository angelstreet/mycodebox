// One model, one name (owner 2026-12-16: "use deepseek-v4.1-flash-1214 as the same name in minimax opencode
// and openrouter to be coherent"). DeepSeek V4.1 Flash 1214 runs on all three providers, each under the API id
// its CLI accepts (mcode: minimax/DeepSeek-Flash, OpenCode Go: opencode-go/deepseek-v4.1-flash, OpenRouter:
// deepseek/deepseek-v4.1-flash-1214); the dashboard shows it as deepseek-v4.1-flash-1214 everywhere.
export const DEEPSEEK_1214_NAME = 'deepseek-v4.1-flash-1214';

// The display name of a model id; any other model keeps its id. `agent` tells OpenCode's catalog id
// (deepseek/deepseek-v4.1-flash, which runs 1214 on Go) from OpenRouter's older model of the same id.
export function displayModelName(model, agent = '') {
  const m = String(model ?? '').trim();
  if (!m) return m;
  const a = String(agent || '').trim().toLowerCase();
  if (/^(?:minimax\/)?deepseek-flash(?:-1214)?$/i.test(m)) return DEEPSEEK_1214_NAME;
  if (/^(?:opencode-go\/)?deepseek-v4\.1-flash$/i.test(m) || /^opencode\/deepseek-v4\.1-flash-free$/i.test(m)) return DEEPSEEK_1214_NAME;
  // OpenRouter also serves the older deepseek/deepseek-v4.1-flash: only the -1214 id is the coherent model.
  if (/^openrouter\/deepseek\/deepseek-v4\.1-flash-1214$/i.test(m)) return DEEPSEEK_1214_NAME;
  if (/^deepseek\/deepseek-v4\.1-flash-1214(?::free)?$/i.test(m)) return DEEPSEEK_1214_NAME;
  if (a === 'opencode' && /^deepseek\/deepseek-v4\.1-flash(?::free)?$/i.test(m)) return DEEPSEEK_1214_NAME;
  return m;
}
