// Two small cloud-card helpers (owner 2026-12-01). A picture sent to a cloud session is shrunk to about 18 KB (cloud-attach.js
// CLOUD_PICTURE_MAX): say it when the picture is attached, not after the blurry answer. And the card names the Claude login that runs it.
export const CLOUD_PICTURE_NOTE = 'Sent to a cloud session, a picture is shrunk to about 18 KB: a screenshot stays readable, very small print may not.';
const IMAGE = /\.(png|jpe?g|gif|webp|heic|bmp)$/i;
// paths: the @paths just added to the box; -> the note to show, or '' (not a cloud target, or no picture)
export function cloudPictureNote(target, paths) {
  return String(target || '').startsWith('cloud:') && (paths || []).some((p) => IMAGE.test(String(p))) ? CLOUD_PICTURE_NOTE : '';
}
// st: the session's status row; -> "login team2" for a cloud card (the Claude login running it), else ''. Shown under the input box.
export const cloudLoginText = (st) => (st?.cloud?.account ? `login ${st.cloud.account}` : '');

// Codebox busy (owner 2026-12-16): over this CPU % a new session starts in the cloud by default, even with the cloud tick never set.
export const CPU_CLOUD_PCT = 70;
export const cpuOverload = (pct) => typeof pct === 'number' && pct > CPU_CLOUD_PCT;
// Where the New session window starts a session. Only Claude and Codex have a cloud; a tap on the tick in this window (touched) wins over the CPU.
export const startsInCloud = ({ agent, cloud, busy, touched }) => (agent === 'claude' || agent === 'codex') && (cloud || (busy && !touched));
// One short sentence (owner 2026-12-19).
export const cpuCloudNote = (pct) => `Codebox CPU ${Math.round(pct)}%: cloud by default, untick to run here.`;
