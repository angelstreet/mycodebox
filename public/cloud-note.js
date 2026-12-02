// Two small cloud-card helpers (owner 2026-12-01). A picture sent to a cloud session is shrunk to about 8 KB (cloud-attach.js
// CLOUD_PICTURE_MAX): say it when the picture is attached, not after the blurry answer. And the card names the Claude login that runs it.
export const CLOUD_PICTURE_NOTE = 'Sent to a cloud session, a picture is shrunk to about 8 KB: fine for a layout, a colour or a big word, not for small print.';
const IMAGE = /\.(png|jpe?g|gif|webp|heic|bmp)$/i;
// paths: the @paths just added to the box; -> the note to show, or '' (not a cloud target, or no picture)
export function cloudPictureNote(target, paths) {
  return String(target || '').startsWith('cloud:') && (paths || []).some((p) => IMAGE.test(String(p))) ? CLOUD_PICTURE_NOTE : '';
}
// st: the session's status row; -> "login team2" for a cloud card (the Claude login running it), else ''. Shown under the input box.
export const cloudLoginText = (st) => (st?.cloud?.account ? `login ${st.cloud.account}` : '');
