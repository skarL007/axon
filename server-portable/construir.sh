#!/usr/bin/env bash
# Gera o pacote "Axon Portatil" + artefatos de atualizacao a partir de axon:portatil.
# Roda em qualquer host Linux ou WSL2 com Docker e >= 6 GB livres em AXON_BUILD_TMP.
#
#   AXON_BUILD_TMP=/tmp/axon-build-tmp bash server-portable/construir.sh ./build-portatil
#
# Variaveis opcionais:
#   AXON_BUILD_TMP   pasta temporaria para exportar o rootfs (NUNCA usar /root em C: cheio!)
#   INCLUIR_KOMODO   sim/nao (padrao: nao — economiza ~600 MB no download inicial;
#                    se o dono ativar KOMODO=sim no axon.conf, o Docker baixa sob demanda)
#   AXON_VERSAO      versao x.y.z para nomear os artefatos de atualizacao (padrao: lido do package.json)
#
# Saida:
#   <saida>/imagens/axon-distro.tar.gz   raiz da distro WSL (Ubuntu + Docker + scripts)
#   <saida>/imagens/axon-imagens.tar.gz  imagens Docker (Axon, LiveKit, Caddy, Cloudflared [+ Komodo se pedido])
#   <saida>/atualizacao-feed/axon-server-app-<v>-<commit>.tar.gz     imagem leve do app p/ auto-update
#   <saida>/atualizacao-feed/axon-server-scripts-<v>.tar.gz          scripts/painel atualizados p/ auto-update
#   <saida>/*.cmd, scripts/, axon.conf, LEIA-ME.txt
set -euo pipefail
AQUI="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$AQUI/.." && pwd)"
SAIDA="${1:?informe a pasta de saida}"
INCLUIR_KOMODO="${INCLUIR_KOMODO:-nao}"
BUILD_TMP_BASE="${AXON_BUILD_TMP:-${TMPDIR:-/tmp}}"
mkdir -p "$SAIDA/imagens" "$SAIDA/scripts" "$SAIDA/atualizacao-feed" "$BUILD_TMP_BASE"

# Guarda de espaco livre: exportar rootfs + salvar imagens precisa de >= 6 GB livres no TMP.
livre_gb="$(df -BG --output=avail "$BUILD_TMP_BASE" | tail -1 | tr -dc '0-9')"
if (( ${livre_gb:-0} < 6 )); then
  echo "Espaco insuficiente em AXON_BUILD_TMP ($BUILD_TMP_BASE): apenas ${livre_gb:-0} GB livres (precisa >= 6 GB)." >&2
  exit 1
fi

IMAGENS=(
  axon:portatil
  livekit/livekit-server:v1.13.11
  caddy:2.11-alpine
  cloudflare/cloudflared:latest
)
if [[ "${INCLUIR_KOMODO,,}" =~ ^(sim|s|true|1|yes)$ ]]; then
  IMAGENS+=(
    ghcr.io/moghtech/komodo-core:2
    ghcr.io/moghtech/komodo-periphery:2
    ghcr.io/ferretdb/ferretdb:latest
    ghcr.io/ferretdb/postgres-documentdb:latest
  )
fi
for i in "${IMAGENS[@]}"; do
  docker image inspect "$i" >/dev/null || { echo "falta a imagem $i" >&2; exit 1; }
done

COMMIT="$(docker image inspect axon:portatil --format '{{range .Config.Env}}{{println .}}{{end}}' | sed -n 's/^BACKSPACE_COMMIT=//p' | head -1 || true)"
COMMIT="${COMMIT:-dev}"
VERSAO="${AXON_VERSAO:-}"
if [[ -z "$VERSAO" && -f "$REPO_ROOT/package.json" ]]; then
  VERSAO="$(node -e "console.log(JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')).version)" "$REPO_ROOT/package.json")"
fi
VERSAO="${VERSAO:-1.8.3}"

compress() {
  if command -v pigz >/dev/null 2>&1; then pigz -6; else gzip -6; fi
}

echo "-> distro (tmp em $BUILD_TMP_BASE)"
docker build -q -t axon-portatil-distro -f "$AQUI/distro/Dockerfile.distro" "$AQUI/distro" >/dev/null
TMP="$(mktemp -d "$BUILD_TMP_BASE/axon-rootfs.XXXX")"
SCR_TMP=""
trap 'rm -rf "${TMP:-}" "${SCR_TMP:-}"' EXIT
cid="$(docker create axon-portatil-distro)"
docker export "$cid" | tar -x -C "$TMP" --numeric-owner
docker rm "$cid" >/dev/null
rm -f "$TMP/.dockerenv"
: > "$TMP/etc/resolv.conf"; : > "$TMP/etc/hostname"
tar -C "$TMP" --numeric-owner -cf - . | compress > "$SAIDA/imagens/axon-distro.tar.gz.part"
mv "$SAIDA/imagens/axon-distro.tar.gz.part" "$SAIDA/imagens/axon-distro.tar.gz"
rm -rf "$TMP"

echo "-> imagens docker (komodo=${INCLUIR_KOMODO})"
docker save "${IMAGENS[@]}" | compress > "$SAIDA/imagens/axon-imagens.tar.gz.part"
mv "$SAIDA/imagens/axon-imagens.tar.gz.part" "$SAIDA/imagens/axon-imagens.tar.gz"

echo "-> pacote leve de auto-update (axon:portatil ${VERSAO}-${COMMIT})"
docker save axon:portatil | compress > "$SAIDA/atualizacao-feed/axon-server-app-${VERSAO}-${COMMIT}.tar.gz.part"
mv "$SAIDA/atualizacao-feed/axon-server-app-${VERSAO}-${COMMIT}.tar.gz.part" \
   "$SAIDA/atualizacao-feed/axon-server-app-${VERSAO}-${COMMIT}.tar.gz"

SCR_TMP="$(mktemp -d "$BUILD_TMP_BASE/axon-scripts.XXXX")"
mkdir -p "$SCR_TMP/painel" "$SCR_TMP/windows"
for f in axon-start.sh axon-update.sh compose.yaml Caddyfile komodo-registrar.sh painel/painel.py painel/index.html; do
  tr -d '\r' < "$AQUI/distro/rootfs/opt/axon/$f" > "$SCR_TMP/$f"
done
chmod 755 "$SCR_TMP"/*.sh
tr -d '\r' < "$AQUI/windows/scripts/Axon.ps1" | awk '{printf "%s\r\n", $0}' > "$SCR_TMP/windows/Axon.ps1"
tar -C "$SCR_TMP" --numeric-owner --owner=0 --group=0 -cf - \
  axon-start.sh axon-update.sh compose.yaml Caddyfile komodo-registrar.sh painel/painel.py painel/index.html windows/Axon.ps1 \
  | compress > "$SAIDA/atualizacao-feed/axon-server-scripts-${VERSAO}.tar.gz.part"
rm -rf "$SCR_TMP"; SCR_TMP=""
mv "$SAIDA/atualizacao-feed/axon-server-scripts-${VERSAO}.tar.gz.part" \
   "$SAIDA/atualizacao-feed/axon-server-scripts-${VERSAO}.tar.gz"

[[ -f "$SAIDA/codigo-fonte/axon-portatil-codigo-fonte.tar.gz" ]] \
  || echo "!! falta $SAIDA/codigo-fonte/axon-portatil-codigo-fonte.tar.gz (AGPL-3.0)" >&2

echo "-> arquivos do Windows"
cp -r "$AQUI/windows/." "$SAIDA/"
ls -la "$SAIDA" "$SAIDA/imagens" "$SAIDA/atualizacao-feed"
