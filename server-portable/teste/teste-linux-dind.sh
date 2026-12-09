#!/usr/bin/env bash
# Teste ponta a ponta do pacote no "Linux" sem tocar no servidor de producao:
# um Docker isolado (docker:dind, rede propria) com disco de teste temporario.
# Uso (como root em host Linux ou WSL2):
#   bash server-portable/teste/teste-linux-dind.sh [limpar]
set -euo pipefail
AQUI="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$AQUI/../.." && pwd)"
PKG_HOST="${PKG_HOST:-$REPO_ROOT/build-portatil/saida}"
IMG="${AXON_TESTE_IMG:-/tmp/axon-teste-dind/dind-10g.img}"
MNT="${AXON_TESTE_MNT:-/tmp/axon-teste-dind/mnt}"
NOME=axon-teste-dind

if [[ "${1:-}" == limpar ]]; then
  docker rm -f "$NOME" >/dev/null 2>&1 || true
  umount "$MNT" 2>/dev/null || true
  rm -f "$IMG"; rmdir "$MNT" 2>/dev/null || true
  echo limpo; exit 0
fi

mkdir -p "$MNT"
# AXON_TESTE_RAM=8g: disco de teste em RAM (tmpfs). Muito mais rapido que a
# imagem em /mnt/e, que passa pelo 9p do WSL; some ao desmontar.
if [[ -n "${AXON_TESTE_RAM:-}" ]]; then
  mountpoint -q "$MNT" || mount -t tmpfs -o "size=$AXON_TESTE_RAM" tmpfs "$MNT"
else
  mkdir -p "$(dirname "$IMG")"
  if [[ ! -f "$IMG" ]]; then truncate -s 10G "$IMG"; mkfs.ext4 -q -F -E lazy_itable_init=1,lazy_journal_init=1,nodiscard "$IMG"; fi
  mountpoint -q "$MNT" || mount -o loop "$IMG" "$MNT"
fi
docker image inspect docker:dind >/dev/null 2>&1 || docker pull -q docker:dind
if ! docker inspect "$NOME" >/dev/null 2>&1; then
  docker run -d --privileged --name "$NOME" -e DOCKER_TLS_CERTDIR= \
    -v "$MNT/docker:/var/lib/docker" -v "$MNT/home:/root" -v "$PKG_HOST:/pkg:ro" docker:dind >/dev/null
fi
for _ in $(seq 1 60); do docker exec "$NOME" docker info >/dev/null 2>&1 && break; sleep 1; done
docker exec "$NOME" sh -c 'command -v bash >/dev/null && command -v curl >/dev/null || apk add -q bash curl coreutils gzip'
# O pacote precisa estar num caminho gravavel (ACESSOS.txt, axon.conf).
docker exec "$NOME" sh -c 'mkdir -p /root/pkg && cp -a /pkg/Axon-Servidor/. /root/pkg/Axon-Servidor/ 2>/dev/null; ls -la /root/pkg/Axon-Servidor'
docker exec -e AXON_SEM_PAUSA=1 "$NOME" bash /root/pkg/Axon-Servidor/axon.sh
