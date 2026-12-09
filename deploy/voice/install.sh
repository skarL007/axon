#!/usr/bin/env bash
# Instala o netwatch do LiveKit do Axon no host (WSL2).
# Requer root. Idempotente: pode rodar de novo após atualizar o repositório.
set -euo pipefail

SRC=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
BIN=/usr/local/bin/axon-livekit-watchdog
UNIT_DIR=/etc/systemd/system
LK_VERSION=${LK_VERSION:-2.19.4}

if [ "$(id -u)" -ne 0 ]; then
  echo "rode como root (sudo $0)" >&2
  exit 1
fi

install -m 0755 "$SRC/netwatch.sh" "$BIN"
install -m 0644 "$SRC/systemd/axon-livekit-watchdog.service" "$UNIT_DIR/axon-livekit-watchdog.service"
install -m 0644 "$SRC/systemd/axon-livekit-watchdog.timer" "$UNIT_DIR/axon-livekit-watchdog.timer"

systemctl daemon-reload
systemctl enable axon-livekit-watchdog.timer
systemctl restart axon-livekit-watchdog.timer

# O teste de ICE real usa o CLI oficial do LiveKit.
if ! command -v lk >/dev/null 2>&1; then
  case "$(uname -m)" in
    x86_64) arch=amd64 ;;
    aarch64 | arm64) arch=arm64 ;;
    *) echo "arquitetura nao suportada: $(uname -m)" >&2; exit 1 ;;
  esac
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  curl -fsSL "https://github.com/livekit/livekit-cli/releases/download/v${LK_VERSION}/lk_${LK_VERSION}_linux_${arch}.tar.gz" \
    -o "$tmp/lk.tar.gz"
  tar xzf "$tmp/lk.tar.gz" -C "$tmp"
  install -m 0755 "$tmp/lk" /usr/local/bin/lk
fi

systemctl start axon-livekit-watchdog.service
# `systemctl status` sai 3 quando o oneshot já terminou; não é falha do install.
systemctl --no-pager status axon-livekit-watchdog.service | head -n 20 || true
