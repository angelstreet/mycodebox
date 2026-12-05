// One naming for the usage table and the switch-account list (owner 2026-12-05: the seat list must name an account
// exactly as the usage table does). `account` is the name the usage poll gives the row; `plan` is the product behind
// the subscription, shown next to it. A native Claude seat uses its own account label and email instead (usage does).
export const USAGE_NAMES = {
  claude: { account: 'Claude Max', plan: 'Claude Max' },
  codex: { account: 'Codex', plan: 'ChatGPT Plus' },
  minimax: { account: 'MiniMax', plan: 'Token Plan' },
  opencode: { account: 'OpenCode', plan: 'Go' },
};

// The seat registry names OpenCode's seat provider 'opencode-go'; the usage poll calls that plan 'opencode'.
export const SEAT_USAGE_PLAN = { codex: 'codex', minimax: 'minimax', 'opencode-go': 'opencode' };

// The usage table's second group: a metered account has no plan or mailbox, so its line names the billing instead.
export const PAY_AS_YOU_GO = 'Pay as you go';
