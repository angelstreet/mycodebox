// Which agents and models read a picture (owner, 2026-12-03). OpenCode runs models with different abilities, so its
// picture controls depend on the chosen model: its picker offers the vision models of the Go plan (deepseek-v4.1-flash-1214,
// glm-5.3-flash, glm-5.4), while a text-only model (deepseek-v4-pro, glm-5.3, nemotron-3.5-lightning) reads
// no picture. A model id reaches here as the config id (deepseek/deepseek-v4.1-flash-1214:free) or the resolved provider id
// (opencode-go/deepseek-v4.1-flash); both normalize to the bare name.
export const TEXT_ONLY_MODELS = Object.freeze(['glm-5.3', 'nemotron-3.5-lightning', 'deepseek-v4-pro']);

export function modelName(model) {
  return String(model || '').split('/').pop().replace(/:free$/, '').replace(/-free$/, '');
}

export function isTextOnlyModel(agent, model) {
  return String(agent || '') === 'opencode' && TEXT_ONLY_MODELS.includes(modelName(model));
}

// True when there is at least one target and every one reads no picture, so a picture would reach no reader.
// Each target is an [agent, model] pair, or a bare agent when its model is unknown. An empty list (no target yet)
// keeps the controls, like before.
export function allTextOnly(targets) {
  const list = Array.isArray(targets) ? targets : (targets == null ? [] : [targets]);
  return list.length > 0 && list.every((t) => {
    const [agent, model] = Array.isArray(t) ? t : [t, null];
    return isTextOnlyModel(agent, model);
  });
}
