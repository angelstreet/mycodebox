#!/usr/bin/env bash
# Install TinyASR (speech to text, Apache 2.0) for ghosty-sessions: English and French packs plus the language detector.
#
# NOT auto-run by any deploy. Without it scripts/transcribe.py uses faster-whisper for everything, as before.
# No system-package change: everything lives under ~/.local/share/tinyasr/ (about 100 MB); the build runs in a temp folder.
# Needs git, gcc and cargo (https://rustup.rs). Set TINYASR_COMMIT to move to another version (the C API may change).

set -euo pipefail

DEST="${TINYASR_DIR:-${HOME}/.local/share/tinyasr}"
COMMIT="${TINYASR_COMMIT:-c2e03f26442ab2e4b9e14c3919a85eede2f86d84}"
MODELS=(en-es-it-pt.tzf fr-de.tzf silero_vad.onnx tinylid.bin)

export PATH="${PATH}:${HOME}/.cargo/bin"
for tool in git gcc cargo; do
  command -v "${tool}" >/dev/null || { echo "${tool} is missing" >&2; exit 1; }
done

TMP="$(mktemp -d)"
trap 'rm -rf "${TMP}"' EXIT
cd "${TMP}"
echo ">>> downloading TinyASR ${COMMIT:0:8}"
git init -q .
git remote add origin https://github.com/dkaraush/tinyasr
PATTERNS=(/src /include /Cargo.toml /LICENSE)
for m in "${MODELS[@]}"; do PATTERNS+=("/models/${m}.gz"); done
git sparse-checkout set --no-cone "${PATTERNS[@]}"
GIT_LFS_SKIP_SMUDGE=1 git fetch -q --depth 1 --filter=blob:none origin "${COMMIT}"
git checkout -q FETCH_HEAD

echo ">>> building (a few minutes)"
nice cargo build -q --release -j "${TINYASR_JOBS:-3}" --features c-api
gcc -shared -o libtinyasr.so -Wl,--whole-archive target/release/libtinyasr.a -Wl,--no-whole-archive -lm -lpthread -ldl -lgcc_s

mkdir -p "${DEST}"
for m in "${MODELS[@]}"; do
  gunzip -c "models/${m}.gz" > "${DEST}/${m}.tmp"
  mv "${DEST}/${m}.tmp" "${DEST}/${m}"
done
cp LICENSE "${DEST}/LICENSE"
# last, by rename: the worker takes the library file as "installed"
cp libtinyasr.so "${DEST}/libtinyasr.so.tmp"
mv "${DEST}/libtinyasr.so.tmp" "${DEST}/libtinyasr.so"
echo ">>> done: ${DEST}. Used from the next start of the voice worker (it stops after 10 idle minutes)."
