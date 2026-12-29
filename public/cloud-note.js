// Two small cloud-card helpers (owner 2026-12-01). A picture sent to a cloud session is shrunk to about 18 KB (cloud-attach.js
// CLOUD_PICTURE_MAX): say it when the picture is attached, not after the blurry answer. And the card names the Claude login that runs it.
export const CLOUD_PICTURE_NOTE = 'Sent to a cloud session, a picture is shrunk to about 18 KB: a screenshot stays readable, very small print may not.';
export const CLOUD_PDF_NOTE = 'Sent to a cloud session, a PDF goes as its text plus pictures of the pages that fit: a long scan arrives in part.';
const IMAGE = /\.(png|jpe?g|gif|webp|heic|bmp)$/i;
// paths: the @paths just added to the box; -> the note to show, or '' (not a cloud target, or neither a picture nor a PDF)
export function cloudPictureNote(target, paths) {
  if (!String(target || '').startsWith('cloud:')) return '';
  const has = (re) => (paths || []).some((p) => re.test(String(p)));
  return [has(IMAGE) && CLOUD_PICTURE_NOTE, has(/\.pdf$/i) && CLOUD_PDF_NOTE].filter(Boolean).join(' ');
}
// st: the session's status row; -> "login team2" for a cloud card (the Claude login running it), else ''. Shown under the input box.
export const cloudLoginText = (st) => (st?.cloud?.account ? `login ${st.cloud.account}` : '');

// Codebox busy (owner 2026-12-16): over this CPU % a new session starts in the cloud by default, even with the cloud tick never set.
export const CPU_CLOUD_PCT = 70;
export const cpuOverload = (pct) => typeof pct === 'number' && pct > CPU_CLOUD_PCT;
// Where the New session window starts a session. Only Claude and Codex have a cloud; a tap on the tick in this window (touched) wins over the CPU.
export const startsInCloud = ({ agent, cloud, busy, touched }) => (agent === 'claude' || agent === 'codex') && (cloud || (busy && !touched));
export const cpuCloudNote = (pct) => `codebox CPU is at ${Math.round(pct)}%: this session starts in the cloud.`;
