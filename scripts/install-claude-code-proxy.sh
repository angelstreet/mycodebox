#!/usr/bin/env bash
# Install claude-code-proxy (the Anthropic-compatible bridge for the unified Claude Code seats, phase 3).
#
# Why a source build: the published linux-amd64 release is compiled for a CPU with AVX2; codebox is a QEMU VM whose
# CPU has no AVX at all, so the release binary dies with SIGILL on the first request. Building from source with the
# baseline x86-64 target produces a binary that runs here. See docs/UNIFIED-GATEWAY.md.
#
#   scripts/install-claude-code-proxy.sh            build + install + write the unit (does not start it)
#   scripts/install-claude-code-proxy.sh --start    also enable and start the user service
#
# Reversible: remove ~/.local/bin/claude-code-proxy, ~/.config/claude-code-proxy and
# ~/.config/systemd/user/claude-code-proxy.service, then `systemctl --user daemon-reload`.
set -euo pipefail

VERSION="${CLAUDE_CODE_PROXY_VERSION:-v0.1.50}"
CARGO="${CARGO:-$HOME/.cargo/bin/cargo}"
BIN_DIR="${BIN_DIR:-$HOME/.local/bin}"
CONF_DIR="$HOME/.config/claude-code-proxy"
UNIT_DIR="$HOME/.config/systemd/user"
PORT="${PORT:-18765}"
SRC="${SRC:-/tmp/claude-code-proxy-src}"

[ -x "$CARGO" ] || { echo "cargo not found at $CARGO (set CARGO=)" >&2; exit 2; }

echo "==> fetching $VERSION"
rm -rf "$SRC"
git clone --depth 1 --branch "$VERSION" https://github.com/raine/claude-code-proxy.git "$SRC" >/dev/null 2>&1

echo "==> building (baseline x86-64; takes several minutes)"
( cd "$SRC" && RUSTFLAGS="-C target-cpu=x86-64" "$CARGO" build --release --locked )

echo "==> installing binary"
mkdir -p "$BIN_DIR"
install -m 0755 "$SRC/target/release/claude-code-proxy" "$BIN_DIR/claude-code-proxy"

echo "==> OpenCode Go key"
mkdir -p "$CONF_DIR"
AUTH="$HOME/.local/share/opencode/auth.json"
if [ ! -s "$CONF_DIR/env" ]; then
  if [ -s "$AUTH" ]; then
    KEY=$(node -e "process.stdout.write(JSON.parse(require('fs').readFileSync('$AUTH','utf8'))['opencode-go']?.key||'')")
    if [ -n "$KEY" ]; then ( umask 077; printf 'OPENCODE_API_KEY=%s\n' "$KEY" > "$CONF_DIR/env" ); fi
  fi
fi
[ -s "$CONF_DIR/env" ] && chmod 600 "$CONF_DIR/env" || echo "   no OpenCode Go key written; set OPENCODE_API_KEY in $CONF_DIR/env"

echo "==> systemd user unit"
mkdir -p "$UNIT_DIR"
sed -e "s#/home/jndoye#$HOME#g" -e "s#--port 18765#--port $PORT#" \
  "$(dirname "$0")/../systemd/claude-code-proxy.service" > "$UNIT_DIR/claude-code-proxy.service"

echo "==> done. Start it:  XDG_RUNTIME_DIR=/run/user/$(id -u) systemctl --user enable --now claude-code-proxy"
if [ "${1:-}" = "--start" ]; then
  export XDG_RUNTIME_DIR="/run/user/$(id -u)"
  systemctl --user daemon-reload
  systemctl --user enable --now claude-code-proxy
  systemctl --user is-active claude-code-proxy
fi
