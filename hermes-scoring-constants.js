// Constants of the Hermes bot scoring job (docs/BOT-SCORING-HERMES.md).
export const HERMES_SOURCE = 'hermes';
export const LEGACY_SOURCE = 'boss';   // a stored snapshot without a source was posted by Boss
export const SCORED_BOTS = ['boss', 'mycodebox', 'virtualpytest', 'konto', 'voicebox', 'kozy', 'qualiai', 'losingqueue'];
export const RUN_ZONE = 'Europe/Paris';
export const RUN_HOUR = 19;
export const CATCH_UP_DELAY_MS = 120_000;   // lets the quota poll and the session status load first

export const USAGE = { base: 8, span: 10, max: 25 };          // 8 + 10 * quotaFill/100
export const AUTONOMY = { base: 2, span: 16, unknown: 18 };   // 2 + 16 * archivedPct/100
export const ALIGNMENT = { neutral: 10, max: 20, windowDays: 28 };
export const DELIVERY = { max: 35, penaltyPerUserBug: 1 };
export const PULSE_OK_FROM = 60;
export const PILLARS = ['delivery', 'usage', 'autonomy', 'alignment'];
