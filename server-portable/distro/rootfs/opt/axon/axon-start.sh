#!/usr/bin/env bash
# Liga o Axon portatil. Seguro de rodar quantas vezes quiser: so cria o que
# falta e so recria container cuja configuracao mudou.
#
#   axon-start.sh <pasta-do-pacote>
#
# A pasta do pacote (caminho Windows ou Linux) tem axon.conf e imagens/.
#
# Roda em dois lugares:
#   - Windows: dentro da distro WSL "axon-portatil" (raiz /opt/axon, systemd).
#   - Linux/Mac: dentro do container "axon-controle", que fala com o Docker do
#     proprio PC pelo socket. Ai a raiz e uma pasta do usuario montada no mesmo
#     caminho dentro e fora do container (AXON_RAIZ), para os caminhos do
#     compose valerem para o Docker de fora.
# Variaveis opcionais (o axon.sh preenche no Linux/Mac):
#   AXON_RAIZ          pasta de trabalho (padrao /opt/axon)
#   AXON_HOST_LOCAL    onde as portas do Axon respondem (padrao 127.0.0.1)
#   AXON_KOMODO        sim/nao: sobe o Komodo (vence o KOMODO do axon.conf;
#                      padrao nao: o Komodo gasta uns 700 MB de RAM parado)
#   AXON_VOZ_REDE      host/ponte: rede do LiveKit (padrao host)
#   AXON_DADOS         pasta ou volume dos dados do app (padrao ./data)
#   AXON_PROXIES       proxies confiaveis do Caddy (padrao 10.232.0.0/16)
#   AXON_UID/AXON_GID  dono dos arquivos escritos na pasta do pacote
set -euo pipefail
RAIZ="${AXON_RAIZ:-/opt/axon}"
mkdir -p "$RAIZ"

PKG_ARG="${1:-}"
if [[ -z "$PKG_ARG" ]]; then echo "uso: axon-start.sh <pasta-do-pacote>" >&2; exit 2; fi
if [[ "$PKG_ARG" =~ ^[A-Za-z]: ]]; then PKG="$(wslpath -u "$PKG_ARG")"; else PKG="$PKG_ARG"; fi
[[ -d "$PKG" ]] || { echo "pasta do pacote nao encontrada: $PKG" >&2; exit 2; }

say() { printf '   %s\n' "$*"; }
etapa() { printf 'ETAPA=%s/%s:%s\n' "$1" "$2" "$3"; }

# ---- scripts novos do pacote -------------------------------------------------
# A distro/imagem e importada uma vez so; os scripts de servidor vem no pacote
# (scripts/servidor) e sao copiados para a raiz a cada start. Assim uma versao
# nova do pacote atualiza instalacoes antigas. Depois de copiar, roda a copia.
AQUI="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [[ "$AQUI" != "$RAIZ" && -f "$AQUI/compose.yaml" ]]; then
  painel_antes="$(cat "$RAIZ/painel/painel.py" "$RAIZ/painel/index.html" 2>/dev/null | md5sum || true)"
  mkdir -p "$RAIZ/painel"
  for f in axon-start.sh axon-update.sh compose.yaml Caddyfile komodo-registrar.sh painel/painel.py painel/index.html; do
    [[ -f "$AQUI/$f" ]] || continue
    tr -d '\r' < "$AQUI/$f" > "$RAIZ/$f.novo" && mv "$RAIZ/$f.novo" "$RAIZ/$f"
  done
  chmod 755 "$RAIZ"/*.sh
  painel_depois="$(cat "$RAIZ/painel/painel.py" "$RAIZ/painel/index.html" 2>/dev/null | md5sum || true)"
  if [[ "$painel_antes" != "$painel_depois" ]]; then
    export AXON_PAINEL_MUDOU=1
  fi
  exec bash "$RAIZ/axon-start.sh" "$@"
fi
cd "$RAIZ"
# Uma execucao por vez (o launcher e o painel podem chamar ao mesmo tempo).
exec 9>"$RAIZ/.axon-start.lock"
flock -w 900 9 || { echo "outra inicializacao do Axon nao terminou" >&2; exit 1; }

HOST_LOCAL="${AXON_HOST_LOCAL:-127.0.0.1}"
[[ "${AXON_VOZ_REDE:-host}" == ponte ]] && VOZ_REDE=ponte || VOZ_REDE=host

# Arquivo escrito na pasta do pacote: no Linux o container roda como root, e o
# dono tem de continuar podendo abrir/apagar o arquivo.
do_dono() { [[ -n "${AXON_UID:-}" ]] && chown "$AXON_UID:${AXON_GID:-$AXON_UID}" "$@" 2>/dev/null || true; }

# ---- configuracao do usuario (axon.conf, formato CHAVE=valor) -------------
AXON_PORTA=8090; KOMODO_PORTA=9121; DOMINIO=""; CADASTRO_ABERTO=nao
MAX_UPLOAD_MB=90
CLOUDFLARE_TUNNEL_TOKEN=""; LIVEKIT_CLOUD_URL=""; LIVEKIT_CLOUD_KEY=""; LIVEKIT_CLOUD_SECRET=""
# Vazio = o proprio servidor oferece o codigo-fonte que veio no pacote
# (AGPL-3.0), em /codigo-fonte/ no mesmo endereco do app.
CODIGO_FONTE_URL=""
LINK_PUBLICO=sim; ADMIN_USUARIO=admin; NOME_SERVIDOR=Axon
# Komodo (painel dos containers): desligado por padrao para poupar RAM.
KOMODO_CONF=nao
# Atualizacao automatica (verificacao no painel do dono; opt-out com AUTO_UPDATE_CHECK=nao).
AUTO_UPDATE_CHECK=sim
UPDATE_FEED_URL=""
# Teto da transmissao de tela: bitrate (kbps) e maior resolucao (540/720/1080/
# 1440/2160). Aplicado quando muda no axon.conf (o admin tambem muda no app ou
# no painel). O app vem com 20000: cada tela a 20 Mbit/s multiplicada pelos
# amigos assistindo esgota o upload de casa e infla os buffers da voz.
# 1080p a 8 Mbit/s e o que o app mesmo recomenda para 1080p60.
STREAM_MAX_KBPS=8000
STREAM_MAX_RES=1080
if [[ -f "$PKG/axon.conf" ]]; then
  while IFS='=' read -r k v; do
    k="${k//[$'\r\t ']/}"; v="${v%$'\r'}"; v="${v#"${v%%[![:space:]]*}"}"; v="${v%"${v##*[![:space:]]}"}"
    v="${v%\"}"; v="${v#\"}"
    case "$k" in
      AXON_PORTA|KOMODO_PORTA|MAX_UPLOAD_MB|DOMINIO|CADASTRO_ABERTO|CLOUDFLARE_TUNNEL_TOKEN|LIVEKIT_CLOUD_URL|LIVEKIT_CLOUD_KEY|LIVEKIT_CLOUD_SECRET|CODIGO_FONTE_URL|LINK_PUBLICO|ADMIN_USUARIO|NOME_SERVIDOR|AUTO_UPDATE_CHECK|UPDATE_FEED_URL)
        printf -v "$k" '%s' "$v" ;;
      KOMODO) KOMODO_CONF="$v" ;;
      STREAM_MAX_KBPS) STREAM_MAX_KBPS="$v" ;;
      STREAM_MAX_RES) STREAM_MAX_RES="${v%p}" ;;
    esac
  done < <(grep -E '^[[:space:]]*[A-Z_]+[[:space:]]*=' "$PKG/axon.conf" || true)
fi
[[ "$AXON_PORTA" =~ ^[0-9]+$ ]] || { echo "AXON_PORTA invalida: $AXON_PORTA" >&2; exit 2; }
[[ "$KOMODO_PORTA" =~ ^[0-9]+$ ]] || { echo "KOMODO_PORTA invalida: $KOMODO_PORTA" >&2; exit 2; }
[[ "$MAX_UPLOAD_MB" =~ ^[0-9]+$ ]] && (( MAX_UPLOAD_MB >= 1 && MAX_UPLOAD_MB <= 1000 )) || MAX_UPLOAD_MB=90
MAX_UPLOAD_BYTES=$(( MAX_UPLOAD_MB * 1048576 ))
DOMINIO="${DOMINIO#https://}"; DOMINIO="${DOMINIO#http://}"; DOMINIO="${DOMINIO%%/*}"
case "${AXON_KOMODO:-$KOMODO_CONF}" in sim|s|true|1|yes) KOMODO=sim ;; *) KOMODO=nao ;; esac
[[ "$STREAM_MAX_KBPS" =~ ^[0-9]+$ ]] && (( STREAM_MAX_KBPS >= 1000 && STREAM_MAX_KBPS <= 1000000 )) || STREAM_MAX_KBPS=8000
case "${STREAM_MAX_RES,,}" in
  540) STREAM_MAX_RES=540; RESOLUCOES='[540]' ;;
  720) STREAM_MAX_RES=720; RESOLUCOES='[540,720]' ;;
  1440|2k) STREAM_MAX_RES=1440; RESOLUCOES='[540,720,1080,1440]' ;;
  2160|4k) STREAM_MAX_RES=2160; RESOLUCOES='[540,720,1080,1440,2160]' ;;
  *) STREAM_MAX_RES=1080; RESOLUCOES='[540,720,1080]' ;;
esac
STREAM_ALVO="$STREAM_MAX_KBPS:$STREAM_MAX_RES"

# ---- Docker -----------------------------------------------------------------
etapa 1 5 "Verificando Docker e sistema"
# Logo depois de ligar a distro o systemd ainda pode estar subindo; espera ele
# antes de pedir o Docker. WSL antigo (o que vem no Windows 10, fora da Store)
# ignora systemd=true: ai o Docker sobe na mao.
liga_docker() { # "reinicia" para derrubar e subir de novo
  if [[ -d /run/systemd/system ]]; then
    timeout 120 systemctl is-system-running --wait >/dev/null 2>&1 || true
    for _ in 1 2 3; do systemctl "${1:-start}" docker >/dev/null 2>&1 && break; sleep 5; done
  else
    # Sem systemd o dockerd sobe sozinho e cuida do proprio containerd.
    if [[ "${1:-}" == restart ]]; then
      pkill -x dockerd 2>/dev/null || true
      for _ in $(seq 1 30); do pgrep -x dockerd >/dev/null || break; sleep 1; done
    fi
    # Fecha FD 9 (lock do axon-start.sh) ao iniciar dockerd sem systemd para
    # evitar deadlock permanente de .axon-start.lock.
    pgrep -x dockerd >/dev/null || { nohup dockerd >>/var/log/dockerd.log 2>&1 9>&- </dev/null & }
  fi
  for _ in $(seq 1 180); do docker info >/dev/null 2>&1 && break; sleep 1; done
}
docker info >/dev/null 2>&1 || liga_docker
docker info >/dev/null 2>&1 || {
  echo "o Docker nao subiu (veja: journalctl -u docker ou /var/log/dockerd.log)" >&2
  echo "se o WSL for antigo, rode no PowerShell: wsl --update" >&2
  exit 1
}
say "Docker ok"

# ---- ajustes do sistema (so na distro WSL do Windows) ---------------------
# No Linux/Mac o script roda num container e nao mexe no sistema de quem usa.
NA_DISTRO=0
if [[ "$RAIZ" == /opt/axon && ! -f /.dockerenv ]] && grep -qi microsoft /proc/sys/kernel/osrelease 2>/dev/null; then
  NA_DISTRO=1
fi
# Buffers de UDP maiores: o pico de um quadro-chave de tela (varios pacotes de
# uma vez) cabe no buffer em vez de ser descartado. Menos perda e menos pedido
# de reenvio, sem somar atraso (o buffer so enche nos picos). So aumenta.
sobe_sysctl() { local atual; atual="$(sysctl -n "$1" 2>/dev/null || echo 0)"; (( atual >= $2 )) || sysctl -qw "$1=$2" 2>/dev/null || true; }
if (( NA_DISTRO )); then
  sobe_sysctl net.core.rmem_max 8388608
  sobe_sysctl net.core.wmem_max 8388608
  sobe_sysctl net.core.netdev_max_backlog 5000
fi
# Devolve ao Windows o cache de disco (a VM do WSL nao devolve sozinha o que o
# Linux guardou de cache). Os dados ja estao gravados; so libera RAM.
devolve_cache() { (( NA_DISTRO )) || return 0; sync; echo 1 > /proc/sys/vm/drop_caches 2>/dev/null || true; }

# ---- imagens (carrega do pacote na primeira vez e quando o pacote muda) ----
etapa 2 5 "Carregando imagens e verificando portas"
TAR="$PKG/imagens/axon-imagens.tar.gz"
if [[ -f "$TAR" ]]; then
  stamp="$(stat -c '%s-%Y' "$TAR")"
  if [[ "$(cat .imagens-carregadas 2>/dev/null || true)" != "$stamp" ]]; then
    say "Carregando imagens do pacote (so na primeira vez, leva alguns minutos)..."
    if command -v pigz >/dev/null; then pigz -dc "$TAR" | docker load >/dev/null; else gzip -dc "$TAR" | docker load >/dev/null; fi
    echo "$stamp" > .imagens-carregadas
    # Ler e gravar ~4 GB de imagens deixa a VM com GBs de cache que nao voltam.
    devolve_cache
  fi
fi
docker image inspect axon:portatil >/dev/null 2>&1 || { echo "imagem axon:portatil ausente (falta $TAR?)" >&2; exit 1; }
say "Imagens ok"

# ---- atualizacao do app pela correcao (sem baixar o pacote inteiro) -----------
# A correcao traz em atualizacao/ o front-end novo (axon-web.tar.gz), a versao
# que ele vira (versao) e as versoes do servidor sobre as quais ele vale (base:
# uma ou mais, separadas por espaco, virgula ou linha). Antes de trocar, guarda
# backup verificado do banco em backups/ (suportando bind-mount e volume Docker
# nomeado no macOS); se o app novo nao responder, volta imagem E banco SQLite.
#
# estado: aplicada | atualizada | ja-atualizada | versao-nao-suportada |
#         versao-desconhecida | recusada-antes | voltou-atras | falhou
# >>> atualizacao-do-app (o teste/teste-atualizacao.sh carrega este trecho)
commit_da_imagem() { docker image inspect "$1" --format '{{range .Config.Env}}{{println .}}{{end}}' 2>/dev/null | sed -n 's/^BACKSPACE_COMMIT=//p'; }
ATU="$PKG/atualizacao"
AXON_ATUALIZADO=""
AXON_VERSAO_ANTERIOR=""
AXON_BACKUP_DIR=""

eh_caminho_dir_dados() { [[ "$1" == /* || "$1" == ./* || "$1" == ../* || -d "$1" ]]; }

backup_sqlite_portatil() { # destino_dir
  local bk="$1" dados="${AXON_DADOS:-./data}"
  mkdir -p "$bk"
  docker stop axon >/dev/null 2>&1 || true
  if eh_caminho_dir_dados "$dados"; then
    local src="$dados"
    [[ "$src" == /* ]] || src="$RAIZ/${src#./}"
    if [[ ! -f "$src/backspace.db" ]]; then
      echo "vazio" > "$bk/.tipo"
      return 0
    fi
    python3 - "$src/backspace.db" "$bk/backspace.db" <<'PY' || return 1
import sqlite3, sys
s = sqlite3.connect(sys.argv[1])
d = sqlite3.connect(sys.argv[2])
try:
    s.backup(d)
    ok = d.execute('PRAGMA integrity_check;').fetchone()
    if not ok or str(ok[0]).lower() != 'ok':
        sys.exit(1)
finally:
    d.close(); s.close()
PY
    echo "dir:$src" > "$bk/.tipo"
  else
    docker run --rm -v "${dados}:/src:ro" -v "${bk}:/dst" --entrypoint sh axon:portatil -c '
      set -e
      if [ ! -f /src/backspace.db ]; then echo vazio > /dst/.tipo; exit 0; fi
      cp -a /src/backspace.db* /dst/
    ' || return 1
    if [[ "$(cat "$bk/.tipo" 2>/dev/null || true)" != "vazio" ]]; then
      python3 - "$bk/backspace.db" "$bk/backspace.clean.db" <<'PY' || return 1
import sqlite3, sys
s = sqlite3.connect(sys.argv[1])
d = sqlite3.connect(sys.argv[2])
try:
    s.backup(d)
    ok = d.execute('PRAGMA integrity_check;').fetchone()
    if not ok or str(ok[0]).lower() != 'ok':
        sys.exit(1)
finally:
    d.close(); s.close()
PY
      mv -f "$bk/backspace.clean.db" "$bk/backspace.db"
      rm -f "$bk/backspace.db-wal" "$bk/backspace.db-shm"
      echo "vol:$dados" > "$bk/.tipo"
    fi
  fi
  ls -1d "$RAIZ"/backups/antes-de-* 2>/dev/null | sort | head -n -5 | xargs -r rm -rf || true
  return 0
}

restaura_sqlite_portatil() { # origem_dir
  local bk="$1" tipo alvo
  [[ -n "$bk" && -f "$bk/.tipo" ]] || return 0
  tipo="$(cat "$bk/.tipo")"
  [[ "$tipo" == "vazio" ]] && return 0
  [[ -s "$bk/backspace.db" ]] || return 1
  docker stop axon >/dev/null 2>&1 || true
  if [[ "$tipo" == dir:* ]]; then
    alvo="${tipo#dir:}"
    rm -f "$alvo/backspace.db-wal" "$alvo/backspace.db-shm"
    cp -a "$bk/backspace.db" "$alvo/backspace.db.restaurando"
    mv -f "$alvo/backspace.db.restaurando" "$alvo/backspace.db"
    chown 1000:1000 "$alvo/backspace.db" 2>/dev/null || true
  elif [[ "$tipo" == vol:* ]]; then
    alvo="${tipo#vol:}"
    docker run --rm -u 0:0 -v "${alvo}:/dst" -v "${bk}:/src:ro" --entrypoint sh axon:portatil -c '
      set -e
      rm -f /dst/backspace.db-wal /dst/backspace.db-shm
      cp -a /src/backspace.db /dst/backspace.db.restaurando
      mv -f /dst/backspace.db.restaurando /dst/backspace.db
      chown 1000:1000 /dst/backspace.db
    '
  fi
}

registra_atualizacao() {  # estado instalada nova texto
  [[ -d "$ATU" ]] || return 0
  {
    printf 'estado=%s\n' "$1"
    printf 'instalada=%s\n' "$2"
    printf 'nova=%s\n' "$3"
    printf 'quando=%s\n' "$(date +%Y-%m-%dT%H:%M:%S%z)"
    printf 'detalhe=%s\n' "$4"
  } > "$ATU/resultado.txt.novo" 2>/dev/null && mv -f "$ATU/resultado.txt.novo" "$ATU/resultado.txt" 2>/dev/null || true
}

extrai_tar_seguro() { # arquivo.tar.gz destino_dir
  local arq="$1" dest="$2" lista membro
  [[ -f "$arq" && -d "$dest" ]] || return 1
  lista="$(tar -tzf "$arq" 2>/dev/null)" || return 1
  [[ -n "$lista" ]] || return 1
  while IFS= read -r membro; do
    [[ -z "$membro" ]] && continue
    if [[ "$membro" == /* || "$membro" == ".." || "$membro" == ../* || "$membro" == */.. || "$membro" == */../* ]]; then
      say "!! Arquivo tar rejeitado (caminho inseguro): $membro"
      return 1
    fi
  done <<< "$lista"
  if command -v python3 >/dev/null 2>&1; then
    python3 - "$arq" <<'PY' || return 1
import posixpath, sys, tarfile
with tarfile.open(sys.argv[1], 'r:gz') as tf:
    for m in tf.getmembers():
        name = m.name
        if not name or name.startswith('/') or '\x00' in name:
            sys.exit(1)
        if '..' in name.split('/'):
            sys.exit(1)
        if m.issym() or m.islnk() or m.isdev() or m.isfifo():
            sys.exit(1)
        norm = posixpath.normpath(name)
        if norm == '..' or norm.startswith('../') or norm.startswith('/'):
            sys.exit(1)
PY
  fi
  tar --no-same-owner --no-same-permissions -xzf "$arq" -C "$dest"
}

atualiza_app() {
  [[ -f "$ATU/axon-web.tar.gz" && -f "$ATU/versao" && -f "$ATU/base" ]] || return 0
  local quer bases tem recusada bk tmp cid
  quer="$(tr -dc 'A-Za-z0-9' < "$ATU/versao")"
  bases="$(tr -s ' ,\t\r\n' '\n' < "$ATU/base" | tr -dc 'A-Za-z0-9\n' | sed '/^$/d')"
  tem="$(commit_da_imagem axon:portatil)"
  if [[ -f "$ATU/tentar-de-novo" ]]; then
    rm -f .atualizacao-recusada "$ATU/tentar-de-novo"
  fi
  recusada="$(cat .atualizacao-recusada 2>/dev/null || true)"

  if [[ -z "$quer" || -z "$bases" ]]; then
    say "A correcao veio incompleta (falta a versao ou a base); nada foi trocado."
    registra_atualizacao falhou "$tem" "$quer" "A pasta atualizacao esta incompleta: falta a versao nova ou a lista de bases."
    return 0
  fi
  if [[ -z "$tem" ]]; then
    say "Nao sei qual versao do app esta instalada; nada foi trocado."
    registra_atualizacao versao-desconhecida "" "$quer" "A imagem instalada nao informa a versao (BACKSPACE_COMMIT), entao a correcao nao arrisca trocar o app."
    return 0
  fi
  if [[ "$tem" == "$quer" ]]; then
    say "O app ja esta na versao $quer."
    registra_atualizacao ja-atualizada "$tem" "$quer" "O app instalado ja esta na versao $quer."
    return 0
  fi
  if ! grep -qx "$tem" <<< "$bases"; then
    say "Esta correcao nao atualiza a versao instalada ($tem); nada foi trocado."
    registra_atualizacao versao-nao-suportada "$tem" "$quer" "A versao instalada ($tem) nao e uma das que esta correcao atualiza ($(tr '\n' ' ' <<< "$bases" | sed 's/ $//')). Use o Painel do Dono para atualizar automaticamente."
    return 0
  fi
  if [[ "$recusada" == "$quer" ]]; then
    say "A versao $quer ja foi tentada e nao respondeu; seguindo com a atual."
    registra_atualizacao recusada-antes "$tem" "$quer" "O app novo ($quer) ja foi tentado neste PC e nao respondeu, entao o Axon voltou para a versao anterior. Rode a correcao de novo para tentar outra vez."
    return 0
  fi

  say "Atualizando o app ($tem -> $quer). Contas, mensagens e amigos ficam."
  AXON_VERSAO_ANTERIOR="$tem"
  bk="$RAIZ/backups/antes-de-$quer-$(date +%Y%m%d-%H%M%S)"
  if ! backup_sqlite_portatil "$bk"; then
    say "Nao consegui fazer backup verificado do banco; nada foi trocado."
    registra_atualizacao falhou "$tem" "$quer" "Backup verificado do banco de dados falhou; mantendo a versao atual."
    return 0
  fi
  AXON_BACKUP_DIR="$bk"
  say "Copia verificada do banco guardada em $bk"

  tmp="$(mktemp -d "$RAIZ/.atualiza.XXXXXX")"
  cid=""
  if extrai_tar_seguro "$ATU/axon-web.tar.gz" "$tmp" && [[ -f "$tmp/dist/index.html" ]] \
    && docker tag axon:portatil axon:portatil-anterior \
    && cid="$(docker create --entrypoint sh axon:portatil-anterior -c 'rm -rf /app/packages/web/dist && mkdir -p /app/packages/web/dist')" \
    && docker start -a "$cid" >/dev/null 2>&1 \
    && docker cp "$tmp/dist/." "$cid:/app/packages/web/dist/" \
    && docker commit \
      --change 'ENTRYPOINT ["docker-entrypoint.sh"]' \
      --change 'CMD ["node", "--import", "tsx/esm", "src/index.ts"]' \
      --change "ENV BACKSPACE_COMMIT=$quer" \
      "$cid" axon:portatil >/dev/null; then
    AXON_ATUALIZADO="$quer"
    say "App atualizado"
    registra_atualizacao aplicada "$tem" "$quer" "App novo montado; falta confirmar que ele responde."
  else
    say "Nao consegui atualizar o app; seguindo com a versao atual."
    docker image inspect axon:portatil-anterior >/dev/null 2>&1 && docker tag axon:portatil-anterior axon:portatil
    registra_atualizacao falhou "$tem" "$quer" "Nao consegui montar o app novo (arquivo da correcao ilegivel ou sem espaco). O app continua na versao $tem."
  fi
  [[ -n "$cid" ]] && docker rm -f "$cid" >/dev/null 2>&1
  rm -rf "$tmp"
  return 0
}

compose_up_inicial() {
  # --scale link=0 so existe quando o profile `link` esta ativo (MODO=link);
  # passar --scale link=0 com LINK_PUBLICO=nao (MODO=local) ou MODO=dominio
  # faz o Docker Compose falhar com "no such service: link".
  if [[ -f .admin-ok || "$MODO" != link ]]; then
    compose_up
  else
    compose_up --scale link=0
  fi
}

fecha_atualizacao() {
  [[ -n "$AXON_ATUALIZADO" ]] || return 0
  if axon_responde 60; then
    registra_atualizacao atualizada "$AXON_VERSAO_ANTERIOR" "$AXON_ATUALIZADO" "App atualizado de $AXON_VERSAO_ANTERIOR para $AXON_ATUALIZADO e respondendo."
    return 0
  fi
  say "O app novo nao respondeu; voltando para a versao anterior e restaurando o backup do banco..."
  echo "$AXON_ATUALIZADO" > .atualizacao-recusada
  docker tag axon:portatil-anterior axon:portatil
  restaura_sqlite_portatil "$AXON_BACKUP_DIR" || say "!! Aviso: nao consegui restaurar o backup SQLite automaticamente (ele segue em $AXON_BACKUP_DIR)."
  compose_up_inicial
  registra_atualizacao voltou-atras "$AXON_VERSAO_ANTERIOR" "$AXON_ATUALIZADO" "O app novo ($AXON_ATUALIZADO) nao respondeu; o Axon voltou para a versao $AXON_VERSAO_ANTERIOR com o banco restaurado."
}
# <<< atualizacao-do-app
atualiza_app

# ---- codigo-fonte (AGPL-3.0): o servidor oferece o que veio no pacote --------
FONTE_ARQ=axon-portatil-codigo-fonte.tar.gz
mkdir -p codigo-fonte
if [[ -f "$PKG/codigo-fonte/$FONTE_ARQ" ]] && ! cmp -s "$PKG/codigo-fonte/$FONTE_ARQ" "codigo-fonte/$FONTE_ARQ"; then
  cp "$PKG/codigo-fonte/$FONTE_ARQ" "codigo-fonte/$FONTE_ARQ"
fi

# ---- segredos (gerados uma vez por instalacao) ----------------------------
etapa 3 5 "Preparando segredos, portas e permissões"
hex() { openssl rand -hex "$1"; }
if [[ ! -f segredos.env ]]; then
  umask 077
  cat > segredos.env <<EOF
JWT_SECRET=$(hex 32)
LIVEKIT_LOCAL_KEY=API$(hex 6)
LIVEKIT_LOCAL_SECRET=$(hex 32)
KOMODO_DB_SENHA=$(hex 16)
KOMODO_JWT_SECRET=$(hex 32)
KOMODO_WEBHOOK_SECRET=$(hex 16)
KOMODO_ADMIN_SENHA=$(openssl rand -base64 18 | tr -d '/+=' | cut -c1-16)
ADMIN_SENHA=$(openssl rand -base64 18 | tr -d '/+=' | cut -c1-16)
EOF
  umask 022
  say "Segredos novos gerados"
fi
chmod 600 segredos.env 2>/dev/null || true
# Parser seguro nao-executavel (nunca usar `source segredos.env` como root!)
while IFS='=' read -r k v; do
  k="${k//[$'\r\t ']/}"; v="${v%$'\r'}"
  case "$k" in
    JWT_SECRET|LIVEKIT_LOCAL_KEY|LIVEKIT_LOCAL_SECRET|KOMODO_DB_SENHA|KOMODO_JWT_SECRET|KOMODO_WEBHOOK_SECRET|KOMODO_ADMIN_SENHA|ADMIN_SENHA|PAINEL_TOKEN)
      printf -v "$k" '%s' "$v" ;;
  esac
done < segredos.env
if [[ -z "${ADMIN_SENHA:-}" ]]; then # instalacoes de antes da conta automatica
  umask 077
  ADMIN_SENHA="$(openssl rand -base64 18 | tr -d '/+=' | cut -c1-16)"; printf 'ADMIN_SENHA=%s\n' "$ADMIN_SENHA" >> segredos.env
  umask 022
fi
if [[ -z "${PAINEL_TOKEN:-}" ]]; then # chave do painel do dono (127.0.0.1:8095)
  umask 077
  PAINEL_TOKEN="$(hex 24)"; printf 'PAINEL_TOKEN=%s\n' "$PAINEL_TOKEN" >> segredos.env
  umask 022
fi
chmod 600 segredos.env 2>/dev/null || true
# O painel le daqui a pasta do pacote (onde fica o axon.conf que ele edita).
printf '%s\n' "$PKG" > .pacote

# ---- fallback inteligente de portas ocupadas --------------------------------
porta_tcp_ocupada() {
  python3 - "$1" "$2" <<'PY' >/dev/null 2>&1
import socket, sys
host, port = sys.argv[1], int(sys.argv[2])
s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
s.settimeout(0.35)
try:
    sys.exit(0 if s.connect_ex((host, port)) == 0 else 1)
finally:
    s.close()
PY
}

porta_do_axon_caddy() {
  docker port axon-caddy 80/tcp 2>/dev/null | grep -qE ":${1}$"
}

escolhe_porta_axon() {
  local orig="$AXON_PORTA" cand
  if porta_do_axon_caddy "$orig" || ! porta_tcp_ocupada "$HOST_LOCAL" "$orig"; then
    return 0
  fi
  for cand in 8090 8091 8092 8093 8094 8096 8097 8098 8099; do
    [[ "$cand" == "$orig" ]] && continue
    if porta_do_axon_caddy "$cand" || ! porta_tcp_ocupada "$HOST_LOCAL" "$cand"; then
      AXON_PORTA="$cand"
      say "!! Porta $orig ocupada por outro programa; usando porta $AXON_PORTA automaticamente."
      return 0
    fi
  done
}
escolhe_porta_axon

# Porta do painel admin (padrao 8095; fallback automatico 8096..8099 se ocupada por outro app)
PAINEL_PORTA_ANTIGA="$(grep -E '^PAINEL_PORTA=' compose.env 2>/dev/null | tail -1 | cut -d= -f2- | tr -dc '0-9' || true)"
PAINEL_PORTA="${PAINEL_PORTA:-${PAINEL_PORTA_ANTIGA:-8095}}"
[[ "$PAINEL_PORTA" =~ ^[0-9]+$ ]] || PAINEL_PORTA=8095
if [[ -z "${AXON_PAINEL_GERENCIADO:-}" ]]; then
  porta_eh_nosso_painel() {
    curl -fsS --max-time 1 "http://127.0.0.1:$1/" 2>/dev/null | grep -qi "Axon"
  }
  if [[ "$PAINEL_PORTA" == "$AXON_PORTA" ]] || { ! porta_eh_nosso_painel "$PAINEL_PORTA" && porta_tcp_ocupada 127.0.0.1 "$PAINEL_PORTA"; }; then
    orig_p="$PAINEL_PORTA"
    for cand in 8095 8096 8097 8098 8099; do
      [[ "$cand" == "$orig_p" || "$cand" == "$AXON_PORTA" ]] && continue
      if porta_eh_nosso_painel "$cand" || ! porta_tcp_ocupada 127.0.0.1 "$cand"; then
        PAINEL_PORTA="$cand"
        if [[ "$orig_p" == "$AXON_PORTA" ]]; then
          say "!! Porta $orig_p do painel coincide com AXON_PORTA; usando $PAINEL_PORTA automaticamente."
        else
          say "!! Porta $orig_p do painel ocupada por outro programa; usando $PAINEL_PORTA automaticamente."
        fi
        break
      fi
    done
  fi
  # Atualiza drop-in do systemd quando a porta do painel mudar (cobre tambem distros migradas)
  if [[ -d /run/systemd/system ]]; then
    dropin="/etc/systemd/system/axon-painel.service.d/porta.conf"
    if [[ "$PAINEL_PORTA" != "8095" ]]; then
      mkdir -p /etc/systemd/system/axon-painel.service.d
      novo_drop="[Service]
Environment=PAINEL_PORTA=$PAINEL_PORTA
"
      if [[ "$(cat "$dropin" 2>/dev/null || true)" != "$novo_drop" ]]; then
        printf '%s' "$novo_drop" > "$dropin"
        systemctl daemon-reload >/dev/null 2>&1 || true
        export AXON_PAINEL_MUDOU=1
      fi
    elif [[ -f "$dropin" ]]; then
      rm -f "$dropin"
      systemctl daemon-reload >/dev/null 2>&1 || true
      export AXON_PAINEL_MUDOU=1
    fi
  fi
fi

# ---- modo de acesso -----------------------------------------------------------
#   dominio: DOMINIO + CLOUDFLARE_TUNNEL_TOKEN (link fixo, tunel da conta do dono)
#   link:    tunel rapido da Cloudflare, link https aleatorio, sem conta (padrao)
#   local:   so este PC (LINK_PUBLICO=nao)
if [[ -n "$DOMINIO" && -n "$CLOUDFLARE_TUNNEL_TOKEN" ]]; then MODO=dominio
elif [[ "${LINK_PUBLICO,,}" =~ ^(nao|não|false|0|no)$ ]]; then MODO=local
else MODO=link; fi
case "${CADASTRO_ABERTO,,}" in nao|não|false|0|no) REG=false ;; *) REG=true ;; esac
ADMIN_USUARIO="$(printf '%s' "${ADMIN_USUARIO:-admin}" | tr 'A-Z' 'a-z' | tr -cd 'a-z0-9_')"
[[ -n "$ADMIN_USUARIO" ]] || ADMIN_USUARIO=admin

write_if_changed() { # destino, conteudo em stdin; devolve 0 se mudou
  (
    dst="$1"
    dir="$(dirname "$dst")"
    tmp="$(umask 077 && mktemp "${dir}/.tmp.XXXXXX")"
    trap 'rm -f "${tmp:-}"' EXIT
    cat > "$tmp"
    chmod 600 "$tmp"
    if ! cmp -s "$tmp" "$dst"; then
      mv -f "$tmp" "$dst"
      tmp=""
      exit 0
    fi
    chmod 600 "$dst" 2>/dev/null || true
    exit 1
  )
}

# Host publico conhecido agora (no modo link, o ultimo link gerado).
host_publico() {
  case "$MODO" in
    dominio) echo "$DOMINIO" ;;
    # Instalacoes antigas podem ter gravado o endereco da API de criacao do
    # tunel como se fosse o link (veja link_do_tunel); esse nao vale.
    link) grep -v '^api\.' .link-publico 2>/dev/null || true ;;
    local) ;;
  esac
}

# ---- link do tunel rapido -----------------------------------------------------
# O log do cloudflared tambem cita https://api.trycloudflare.com/tunnel (o
# servico que CRIA o tunel) quando a criacao falha. Esse NAO e o link do
# servidor, e confundi-lo deixava o painel mostrando "api.trycloudflare.com"
# (erro 10005 "Method Not Allowed" ao abrir). So vale um endereco de nome
# aleatorio, e so o da execucao atual do container: o de antes de um reinicio
# ja morreu.
log_do_tunel() {
  local desde
  desde="$(docker inspect -f '{{.State.StartedAt}}' axon-link 2>/dev/null || true)"
  if [[ -n "$desde" ]]; then docker logs --since "$desde" axon-link 2>&1 || true
  else docker logs axon-link 2>&1 || true; fi
}
link_do_tunel() { # host do link (sem https://) ou vazio
  log_do_tunel | grep -o 'https://[a-z0-9-]*\.trycloudflare\.com' | grep -v '^https://api\.' | tail -1 | sed 's#https://##' || true
}
erro_do_tunel() { # ultima linha de erro do cloudflared, sem a hora
  log_do_tunel | grep -iE 'failed to|error|unreachable|timeout|refused|too many|no such host' | tail -1 \
    | sed -E 's/^[0-9T:.Z+-]+ [A-Z]{3} //' | cut -c1-240 || true
}
dica_do_tunel() { # $1 = erro do cloudflared
  case "$1" in
    *'Too Many Requests'*|*429*|*1015*) echo "A Cloudflare limitou os pedidos deste PC. Espere uns 10 minutos." ;;
    *lookup*|*'no such host'*|*timeout*|*unreachable*|*refused*|*EOF*) echo "Este PC nao alcancou a Cloudflare (internet, DNS, firewall, antivirus ou VPN)." ;;
    *) echo "" ;;
  esac
}

espera_link() { # $1 = quantas voltas de 2 s; deixa o link em HOST_PUB (vazio se nao saiu)
  HOST_PUB=""
  for _ in $(seq 1 "$1"); do
    HOST_PUB="$(link_do_tunel)"
    [[ -n "$HOST_PUB" ]] && break
    sleep 2
  done
}

escreve_env() { # $1 = host publico (vazio = so local), $2 = REGISTRATION_OPEN
  local host="$1" reg="$2" lk_url lk_key lk_secret
  if [[ -n "$LIVEKIT_CLOUD_URL" ]]; then
    lk_url="$LIVEKIT_CLOUD_URL"; lk_key="$LIVEKIT_CLOUD_KEY"; lk_secret="$LIVEKIT_CLOUD_SECRET"
  else
    lk_key="$LIVEKIT_LOCAL_KEY"; lk_secret="$LIVEKIT_LOCAL_SECRET"
    if [[ -n "$host" ]]; then lk_url="wss://$host/livekit"; else lk_url="ws://localhost:$AXON_PORTA/livekit"; fi
  fi
  {
    echo "PORT=3000"
    echo "HOST=0.0.0.0"
    [[ -n "$host" ]] && echo "DOMAIN=$host"
    echo "JWT_SECRET=$JWT_SECRET"
    echo "REGISTRATION_OPEN=$reg"
    echo "MAX_UPLOAD_SIZE=$MAX_UPLOAD_BYTES"
    if [[ -n "$CODIGO_FONTE_URL" ]]; then echo "BACKSPACE_SOURCE_URL=$CODIGO_FONTE_URL"
    elif [[ -f "codigo-fonte/$FONTE_ARQ" && -n "$host" ]]; then echo "BACKSPACE_SOURCE_URL=https://$host/codigo-fonte/$FONTE_ARQ"
    elif [[ -f "codigo-fonte/$FONTE_ARQ" ]]; then echo "BACKSPACE_SOURCE_URL=http://localhost:$AXON_PORTA/codigo-fonte/$FONTE_ARQ"
    else echo "BACKSPACE_SOURCE_URL=https://github.com/skarL007/axon"; fi
    if [[ "${AUTO_UPDATE_CHECK,,}" =~ ^(nao|não|false|0|no)$ ]]; then
      echo "BACKSPACE_UPDATE_CHECK=false"
    else
      echo "BACKSPACE_UPDATE_CHECK=true"
    fi
    echo "AXON_RELEASE_FEED_URL=${UPDATE_FEED_URL:-https://github.com/skarL007/axon/releases/latest/download/latest-server.json}"
    echo "BACKSPACE_INSTALL_CHANNEL=prebuilt"
    # amigo -> Cloudflare -> tunel -> Caddy -> app: dois proxies escrevem o
    # X-Forwarded-For, e cada amigo precisa do proprio limite de pedidos.
    echo "TRUSTED_PROXY_HOPS=2"
    # Diretorio publico do Backspace original: desligado (servidor particular).
    echo "DIRECTORY_ENDPOINT="
    echo "LIVEKIT_URL=$lk_url"
    echo "LIVEKIT_API_KEY=$lk_key"
    echo "LIVEKIT_API_SECRET=$lk_secret"
  } | write_if_changed .env
}

axon_responde() {
  for _ in $(seq 1 "${1:-90}"); do
    curl -fsS "http://$HOST_LOCAL:$AXON_PORTA/api/health" >/dev/null 2>&1 && return 0
    sleep 2
  done
  return 1
}
espera_axon() {
  axon_responde && return 0
  echo "o Axon nao respondeu em http://$HOST_LOCAL:$AXON_PORTA/api/health" >&2
  docker compose --env-file compose.env ps >&2
  exit 1
}

compose_up() { # argumentos extras em $@
  # Uma falha passageira do Docker logo apos ligar a distro (cgroup, rede)
  # costuma sumir reiniciando o Docker; so desiste na segunda tentativa.
  docker compose --env-file compose.env up -d --remove-orphans --pull never "$@" >/dev/null 2>compose-erro.log && return 0
  say "Docker falhou ao criar um container; reiniciando o Docker e tentando de novo..."
  grep -i -m 3 'error' compose-erro.log | sed 's/^/     /' || true
  # Tira os containers que ficaram pela metade (os dados ficam nos volumes e
  # em ./data, que o down sem -v nao apaga).
  docker compose --env-file compose.env down --remove-orphans >/dev/null 2>&1 || true
  liga_docker restart
  docker compose --env-file compose.env up -d --remove-orphans --pull never "$@" >/dev/null 2>compose-erro.log \
    || { cat compose-erro.log >&2; exit 1; }
}

# ---- arquivos gerados ----------------------------------------------------------
# Ate a conta do dono existir, o cadastro fica aberto so para ela ser criada
# (o link publico ainda nao existe nesse momento).
REG_AGORA="$REG"; [[ -f .admin-ok ]] || REG_AGORA=true
escreve_env "$(host_publico)" "$REG_AGORA" || true

# Voz: rede do host da distro e candidatos por STUN (hole punching), sem
# node_ip fixo; funciona atras de NAT/CGNAT comum sem abrir porta no roteador.
# A interface e a da rota padrao: no WSL em modo NAT e a eth0, mas no modo
# "mirrored" ela copia os adaptadores do Windows e pode ter outro nome.
IFACE_VOZ="$(ip -4 route show default 2>/dev/null | awk '{for (i = 1; i < NF; i++) if ($i == "dev") { print $(i + 1); exit }}')"
IFACE_VOZ="${IFACE_VOZ:-eth0}"
# Rede "ponte" (Mac): o LiveKit roda num container comum, cuja interface e eth0.
[[ "$VOZ_REDE" == ponte ]] && IFACE_VOZ=eth0
# Modo host: vincula sinalizacao HTTP (7890) apenas em 127.0.0.1 e no IP local
# da bridge do Docker (para o Caddy alcancar), bloqueando acesso externo na LAN.
DOCKER_GW=""
if [[ "$VOZ_REDE" == host ]]; then
  DOCKER_GW="$(docker network inspect bridge --format '{{range .IPAM.Config}}{{if .Gateway}}{{.Gateway}}{{end}}{{end}}' 2>/dev/null | head -1 || true)"
  if [[ -z "$DOCKER_GW" ]]; then
    DOCKER_GW="$(ip -4 -o addr show dev docker0 2>/dev/null | awk '{print $4}' | cut -d/ -f1 | head -1 || true)"
  fi
  if [[ -n "$DOCKER_GW" && "$DOCKER_GW" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ && "$DOCKER_GW" != "127.0.0.1" ]]; then
    if ! ip -4 -o addr show 2>/dev/null | awk '{print $4}' | cut -d/ -f1 | grep -qxF "$DOCKER_GW"; then
      DOCKER_GW=""
    fi
  else
    DOCKER_GW=""
  fi
fi
{
  echo "port: 7890"
  echo "bind_addresses:"
  if [[ "$VOZ_REDE" == ponte ]]; then
    # Container isolado na rede bridge do compose (porta 7890 nao e publicada no host).
    echo "  - 0.0.0.0"
  else
    echo "  - 127.0.0.1"
    if [[ -n "$DOCKER_GW" ]]; then
      echo "  - $DOCKER_GW"
    fi
  fi
  echo "rtc:"
  echo "  tcp_port: 7891"
  echo "  udp_port: 7892"
  echo "  use_external_ip: false"
  echo "  stun_servers:"
  echo "    - stun.cloudflare.com:3478"
  echo "    - stun.l.google.com:19302"
  echo "  interfaces:"
  echo "    includes:"
  echo "      - $IFACE_VOZ"
  echo "keys:"
  echo "  $LIVEKIT_LOCAL_KEY: $LIVEKIT_LOCAL_SECRET"
  echo "room:"
  echo "  auto_create: true"
  echo "  empty_timeout: 300"
  echo "  departure_timeout: 20"
  echo "logging:"
  echo "  level: info"
} | write_if_changed livekit.yaml && {
  # Arquivo montado: o container so le o novo se for recriado (ex.: a rede do
  # PC mudou e a interface da voz e outra).
  docker rm -f axon-livekit axon-livekit-ponte >/dev/null 2>&1 || true
} || true

{
  echo "TZ=America/Sao_Paulo"
  echo "KOMODO_TITLE=Axon portatil"
  echo "KOMODO_HOST=http://localhost:$KOMODO_PORTA"
  echo "KOMODO_DATABASE_ADDRESS=komodo-ferretdb:27017"
  echo "KOMODO_DATABASE_USERNAME=admin"
  echo "KOMODO_DATABASE_PASSWORD=$KOMODO_DB_SENHA"
  echo "KOMODO_JWT_SECRET=$KOMODO_JWT_SECRET"
  echo "KOMODO_JWT_TTL=1-day"
  echo "KOMODO_WEBHOOK_SECRET=$KOMODO_WEBHOOK_SECRET"
  echo "KOMODO_LOCAL_AUTH=true"
  echo "KOMODO_INIT_ADMIN_USERNAME=admin"
  echo "KOMODO_INIT_ADMIN_PASSWORD=$KOMODO_ADMIN_SENHA"
  echo "KOMODO_DISABLE_USER_REGISTRATION=true"
  echo "KOMODO_ENABLE_NEW_USERS=false"
  echo "KOMODO_FIRST_SERVER_NAME=axon-portatil"
  echo "KOMODO_PERIPHERY_PUBLIC_KEY=file:/config/keys/periphery.pub"
  echo "KOMODO_MONITORING_INTERVAL=15-sec"
  echo "KOMODO_RESOURCE_POLL_INTERVAL=1-hr"
  echo "PERIPHERY_CORE_ADDRESS=ws://komodo-core:9120"
  echo "PERIPHERY_CONNECT_AS=axon-portatil"
  echo "PERIPHERY_CORE_PUBLIC_KEYS=file:/config/keys/core.pub"
  echo "PERIPHERY_PRIVATE_KEY=file:/config/keys/periphery.key"
  echo "PERIPHERY_ROOT_DIRECTORY=/etc/komodo"
  echo "PERIPHERY_INCLUDE_DISK_MOUNTS=/etc/hostname"
} | write_if_changed komodo.env || true

PROFILES=()
if [[ -z "$LIVEKIT_CLOUD_URL" ]]; then
  [[ "$VOZ_REDE" == ponte ]] && PROFILES+=(voz-ponte) || PROFILES+=(voz-local)
fi
[[ "$MODO" == dominio ]] && PROFILES+=(tunel)
[[ "$MODO" == link ]] && PROFILES+=(link)
[[ "$KOMODO" == sim ]] && PROFILES+=(komodo)
if [[ "$VOZ_REDE" == ponte ]]; then
  LK_UPSTREAM=livekit-ponte:7890
elif [[ -n "$DOCKER_GW" ]]; then
  LK_UPSTREAM="${DOCKER_GW}:7890"
else
  LK_UPSTREAM=host.docker.internal:7890
fi
{
  echo "AXON_PORTA=$AXON_PORTA"
  echo "PAINEL_PORTA=$PAINEL_PORTA"
  echo "KOMODO_PORTA=$KOMODO_PORTA"
  echo "KOMODO_DB_SENHA=$KOMODO_DB_SENHA"
  echo "CLOUDFLARE_TUNNEL_TOKEN=$CLOUDFLARE_TUNNEL_TOKEN"
  echo "AXON_DADOS=${AXON_DADOS:-./data}"
  echo "AXON_PROXIES=${AXON_PROXIES:-10.232.0.0/16}"
  echo "LIVEKIT_UPSTREAM=$LK_UPSTREAM"
  echo "COMPOSE_PROFILES=$(IFS=,; echo "${PROFILES[*]}")"
} | write_if_changed compose.env || true
# Containers de um perfil desligado nao somem sozinhos com --remove-orphans.
[[ "$KOMODO" == sim ]] || docker rm -f axon-komodo axon-komodo-periphery axon-komodo-ferretdb axon-komodo-postgres >/dev/null 2>&1 || true
[[ "$VOZ_REDE" == ponte && -z "$LIVEKIT_CLOUD_URL" ]] || docker rm -f axon-livekit-ponte >/dev/null 2>&1 || true
[[ "$VOZ_REDE" == host && -z "$LIVEKIT_CLOUD_URL" ]] || docker rm -f axon-livekit >/dev/null 2>&1 || true

# O Caddyfile entra no container como arquivo montado: o compose nao percebe
# quando ele muda (versao nova do pacote), entao o container e recriado.
caddy_md5="$(md5sum Caddyfile | cut -d' ' -f1)"
if [[ "$(cat .caddyfile-md5 2>/dev/null || true)" != "$caddy_md5" ]]; then
  docker rm -f axon-caddy >/dev/null 2>&1 || true
  echo "$caddy_md5" > .caddyfile-md5
fi

# ---- permissoes de dados (container `axon` roda como UID 1000 + cap_drop ALL) --
garante_permissoes_dados() {
  local dados="${AXON_DADOS:-./data}"
  if eh_caminho_dir_dados "$dados"; then
    local src="$dados"
    [[ "$src" == /* ]] || src="$RAIZ/${src#./}"
    mkdir -p "$src/uploads"
    chown -R 1000:1000 "$src" 2>/dev/null || true
  elif [[ ! -f .dados-uid-ok ]]; then
    docker run --rm -u 0:0 -v "${dados}:/d" --entrypoint sh axon:portatil -c 'mkdir -p /d/uploads && chown -R 1000:1000 /d' >/dev/null 2>&1 \
      && touch .dados-uid-ok || true
  fi
}
garante_permissoes_dados

# ---- sobe tudo (o link publico so depois da conta do dono) --------------------
etapa 4 5 "Subindo servidor Axon e voz"
say "Subindo containers..."
# Um tunel de modo desligado nao some sozinho (o perfil so deixa de subi-lo).
[[ "$MODO" == link ]] || docker rm -f axon-link >/dev/null 2>&1 || true
[[ "$MODO" == dominio ]] || docker rm -f axon-tunnel >/dev/null 2>&1 || true
compose_up_inicial
# App recem-atualizado que nao sobe volta para a imagem anterior e restaura o SQLite.
fecha_atualizacao
espera_axon
say "Axon respondendo"

# ---- conta do dono (administrador), criada uma vez ----------------------------
# Helpers seguros: corpo JSON via python3/stdin (`-d @-`) e header Authorization
# via FD (`-K <(printf ...)`), sem nunca expor senhas/tokens em argv/ps.
valida_jwt_tok() { [[ -n "${1:-}" && "$1" =~ ^[A-Za-z0-9._-]+$ ]]; }

axon_post_json() { # method path [bearer_token]  (JSON body no stdin)
  local method="$1" rota="$2" tok="${3:-}"
  if [[ -n "$tok" ]]; then
    if ! valida_jwt_tok "$tok"; then
      echo "token JWT invalido" >&2
      return 1
    fi
    curl -sS -X "$method" "http://$HOST_LOCAL:$AXON_PORTA$rota" \
      -H 'Content-Type: application/json' \
      -K <(printf 'header = "Authorization: Bearer %s"\n' "$tok") \
      --data-binary @-
  else
    curl -sS -X "$method" "http://$HOST_LOCAL:$AXON_PORTA$rota" \
      -H 'Content-Type: application/json' \
      --data-binary @-
  fi
}

if [[ ! -f .admin-ok ]]; then
  resp="$(AXON_U="$ADMIN_USUARIO" AXON_P="$ADMIN_SENHA" python3 -c 'import json,os; print(json.dumps({"username":os.environ["AXON_U"],"password":os.environ["AXON_P"]}))' \
    | curl -sS -X POST "http://$HOST_LOCAL:$AXON_PORTA/api/auth/register" -H 'Content-Type: application/json' --data-binary @- -w $'\n%{http_code}')"
  code="${resp##*$'\n'}"
  case "$code" in
    200|201) echo "$ADMIN_USUARIO" > .admin-ok; say "Conta de administrador '$ADMIN_USUARIO' criada" ;;
    409)     echo "$ADMIN_USUARIO" > .admin-ok; say "Conta de administrador '$ADMIN_USUARIO' ja existia" ;;
    *)       echo "nao consegui criar a conta de administrador (HTTP $code): ${resp%$'\n'*}" >&2; exit 1 ;;
  esac
fi

# ---- nome do servidor e telemetria (uma vez; depois o admin muda pelo app) ----
if [[ ! -f .nome-ok || ! -f .telemetria-ok || "$(cat .stream-ok 2>/dev/null)" != "$STREAM_ALVO" ]]; then
  admin_user_ok="$(tr -d '\r\n' < .admin-ok)"
  login="$(AXON_U="$admin_user_ok" AXON_P="$ADMIN_SENHA" python3 -c 'import json,os; print(json.dumps({"username":os.environ["AXON_U"],"password":os.environ["AXON_P"]}))' \
    | axon_post_json POST /api/auth/login || true)"
  tok="$(printf '%s' "$login" | python3 -c 'import json,sys
try: print(json.load(sys.stdin).get("token",""))
except Exception: pass')"
  if [[ -n "$tok" ]] && ! valida_jwt_tok "$tok"; then
    say "!! Token JWT retornado pelo login tem formato invalido; ignorando chamadas autenticadas."
    tok=""
  fi
  nome="$(printf '%s' "${NOME_SERVIDOR:-Axon}" | tr -d '\r\n' | cut -c1-32)"
  if [[ ! -f .nome-ok ]] && valida_jwt_tok "$tok" && AXON_N="$nome" python3 -c 'import json,os; print(json.dumps({"instanceName":os.environ["AXON_N"]}))' \
       | curl -fsS -X PATCH "http://$HOST_LOCAL:$AXON_PORTA/api/settings/instance" \
         -K <(printf 'header = "Authorization: Bearer %s"\n' "$tok") \
         -H 'Content-Type: application/json' --data-binary @- >/dev/null 2>&1; then
    touch .nome-ok; say "Servidor chamado '$nome'"
  fi
  if [[ ! -f .telemetria-ok ]] && valida_jwt_tok "$tok" && printf '%s' '{"enabled":false}' \
       | curl -fsS -X PUT "http://$HOST_LOCAL:$AXON_PORTA/api/admin/telemetry" \
         -K <(printf 'header = "Authorization: Bearer %s"\n' "$tok") \
         -H 'Content-Type: application/json' --data-binary @- >/dev/null 2>&1; then
    touch .telemetria-ok; say "Telemetria externa desligada"
  fi
  # .stream-ok guarda o teto aplicado ("kbps:resolucao"); so reaplica quando o
  # axon.conf pede outro, entao o que o admin escolher no app fica.
  if [[ "$(cat .stream-ok 2>/dev/null)" != "$STREAM_ALVO" ]] && valida_jwt_tok "$tok" \
     && printf '{"maxBitrateKbps":%s,"allowedResolutions":%s,"maxResolution":%s}' "$STREAM_MAX_KBPS" "$RESOLUCOES" "$STREAM_MAX_RES" \
        | curl -fsS -X PATCH "http://$HOST_LOCAL:$AXON_PORTA/api/settings/streaming" \
          -K <(printf 'header = "Authorization: Bearer %s"\n' "$tok") \
          -H 'Content-Type: application/json' --data-binary @- >/dev/null 2>stream-erro.log; then
    printf '%s' "$STREAM_ALVO" > .stream-ok; rm -f stream-erro.log
    say "Transmissao de tela: ate ${STREAM_MAX_RES}p a $((STREAM_MAX_KBPS / 1000)) Mbit/s"
  fi
fi

# ---- link publico -----------------------------------------------------------
etapa 5 5 "Abrindo link público e painel admin"
HOST_PUB="$(host_publico)"
if [[ "$MODO" == link ]]; then
  say "Abrindo o link publico (tunel da Cloudflare)..."
  compose_up
  # O tunel rapido gera um endereco novo a cada inicio do container (veja
  # link_do_tunel: o endereco da API de criacao nao conta).
  espera_link 30
  if [[ -z "$HOST_PUB" ]]; then
    # Degrau 1: container novo. O velho pode estar preso a uma rede ou DNS que
    # mudou (PC dormiu, trocou de Wi-Fi, VPN), e o Docker nao refaz isso nele.
    say "O link ainda nao saiu; recriando o tunel..."
    docker rm -f axon-link >/dev/null 2>&1 || true
    compose_up
    espera_link 30
  fi
  if [[ -z "$HOST_PUB" ]]; then
    case "$(erro_do_tunel)" in
      *'Too Many Requests'*|*429*|*1015*) : ;;  # a Cloudflare limitou: insistir so piora
      *)
        # Degrau 2: reinicia o Docker (refaz rede e DNS dos containers). E o que
        # "Zerar Axon" resolvia por acidente, so que sem apagar contas e mensagens.
        say "Ainda sem link; reiniciando o Docker para refazer a rede..."
        liga_docker restart
        compose_up
        espera_axon
        espera_link 45 ;;
    esac
  fi
  if [[ -n "$HOST_PUB" ]]; then
    echo "$HOST_PUB" > .link-publico
    rm -f .link-erro
  else
    # Sem endereco valido: nada de link velho ou falso. O container do tunel
    # continua tentando sozinho e o painel liga o link assim que sair.
    rm -f .link-publico
    LINK_ERRO="$(erro_do_tunel)"
    [[ -n "$LINK_ERRO" ]] || LINK_ERRO="a Cloudflare nao respondeu"
    LINK_DICA="$(dica_do_tunel "$LINK_ERRO")"
    printf '%s\n' "${LINK_DICA:+$LINK_DICA }Detalhe: $LINK_ERRO" > .link-erro
    say "!! O link publico nao saiu. ${LINK_DICA}"
    say "   Detalhe: $LINK_ERRO"
    say "   O Axon segue funcionando neste PC; o link liga sozinho quando a conexao com a Cloudflare voltar."
  fi
fi

# Grava o endereco final e a regra de cadastro do dono; recria so o app se mudou.
if escreve_env "$HOST_PUB" "$REG"; then
  compose_up
  espera_axon
fi

if [[ "$MODO" != local && -n "$HOST_PUB" ]]; then
  # Consulta o DNS da Cloudflare direto (DoH): um endereco recem-criado ainda
  # nao existe no DNS do provedor, e perguntar cedo demais por ele deixaria a
  # resposta "nao existe" guardada no cache do Windows por varios minutos.
  pub_ok=0
  for _ in $(seq 1 60); do
    if curl -fsS --doh-url https://1.1.1.1/dns-query "https://$HOST_PUB/api/health" >/dev/null 2>&1; then pub_ok=1; break; fi
    sleep 3
  done
  if [[ $pub_ok == 1 ]]; then say "Link publico no ar: https://$HOST_PUB"
  else say "!! O link publico ainda nao responde; espere 1 minuto e teste de novo."; fi
fi

# ---- registra a stack do Axon no Komodo (uma vez) ----------------------------
if [[ "$KOMODO" == sim && ! -f .komodo-stack-ok ]]; then
  if KOMODO_ADMIN_SENHA="$KOMODO_ADMIN_SENHA" "$RAIZ/komodo-registrar.sh" "$KOMODO_PORTA" >komodo-registro.log 2>&1; then
    touch .komodo-stack-ok; say "Stack 'axon' cadastrada no Komodo"
  else
    say "Komodo ainda iniciando; a stack sera cadastrada no proximo start (log: $RAIZ/komodo-registro.log)"
  fi
fi

# ---- acessos para o dono -----------------------------------------------------
if [[ -n "$HOST_PUB" ]]; then SITE="https://$HOST_PUB"; else SITE="http://localhost:$AXON_PORTA"; fi

# ---- primeiro convite pronto (quando servidor nasce privado) -----------------
if [[ "$REG" == false && -f .admin-ok && ! -f .convite-inicial-ok ]]; then
  admin_user_inv="$(tr -d '\r\n' < .admin-ok)"
  login_inv="$(AXON_U="$admin_user_inv" AXON_P="$ADMIN_SENHA" python3 -c 'import json,os; print(json.dumps({"username":os.environ["AXON_U"],"password":os.environ["AXON_P"]}))' \
    | axon_post_json POST /api/auth/login || true)"
  tok_inv="$(printf '%s' "$login_inv" | python3 -c 'import json,sys
try: print(json.load(sys.stdin).get("token",""))
except Exception: pass')"
  if [[ -n "$tok_inv" ]]; then
    exp_ms="$(python3 -c 'import time; print(int((time.time() + 7 * 86400) * 1000))')"
    inv_resp="$(printf '{"name":"Primeiro acesso","maxUses":10,"expiresAt":%s}' "$exp_ms" \
      | axon_post_json POST /api/admin/invites "$tok_inv" || true)"
    inv_tok="$(printf '%s' "$inv_resp" | python3 -c 'import json,sys
try:
  d=json.load(sys.stdin)
  print(d.get("token") or (d.get("invite") or {}).get("token") or "")
except Exception: pass')"
    if [[ -n "$inv_tok" ]]; then
      umask 077
      printf '%s\n' "$inv_tok" > .convite-inicial-ok
      umask 022
      say "Convite inicial criado (valido por 7 dias, ate 10 usos)"
    fi
  fi
fi
CONVITE_TXT=""
if [[ "$REG" == false && -s .convite-inicial-ok ]]; then
  inv_tok="$(tr -d '\r\n' < .convite-inicial-ok)"
  if [[ -n "$inv_tok" ]]; then
    CONVITE_TXT="CONVITE INICIAL (7 dias, ate 10 amigos):
  ${SITE}/register?invite=${inv_tok}
"
  fi
fi
if [[ -n "$LIVEKIT_CLOUD_URL" ]]; then VOZ="LiveKit Cloud"; else VOZ="LiveKit deste PC"; fi
[[ "$MODO" == link ]] || rm -f .link-erro
case "$MODO" in
  link)
    if [[ -n "$HOST_PUB" ]]; then
      LINK_TXT="$SITE
  Mande este link para os amigos. Ele MUDA toda vez que o Axon e religado
  (o painel e o Axon Servidor mostram o novo). Para um link fixo, veja
  DOMINIO no axon.conf."
    else
      LINK_TXT="(o link publico ainda nao saiu)
  $(cat .link-erro 2>/dev/null || true)
  O Axon funciona neste PC. O painel admin mostra o link assim que ele sair;
  se demorar, abra o painel e use \"Gerar link novo\"."
    fi ;;
  dominio) LINK_TXT="$SITE" ;;
  *)       LINK_TXT="(desligado: LINK_PUBLICO=nao no axon.conf)" ;;
esac
if [[ "$REG" == true ]]; then CAD="aberto (quem tem o link cria conta)"; else CAD="so por convite"; fi
if [[ "$KOMODO" == sim ]]; then
  KOMODO_TXT="Komodo (painel dos containers):  http://localhost:$KOMODO_PORTA
  usuario: admin
  senha:   $KOMODO_ADMIN_SENHA
"
else
  KOMODO_TXT=""
fi
chmod 600 segredos.env .env livekit.yaml 2>/dev/null || true
umask 077
cat > "$PKG/ACESSOS.txt" <<FIM
AXON SERVIDOR - acessos desta instalacao
========================================

LINK PARA OS AMIGOS: $LINK_TXT

${CONVITE_TXT}Voce (dono do servidor) e o administrador:
  usuario: $ADMIN_USUARIO
  senha:   $ADMIN_SENHA
  Neste computador tambem abre em http://localhost:$AXON_PORTA
  (troque a senha em Configuracoes > Conta, se quiser)

PAINEL ADMIN (link, convites, opcoes): atalho "Axon - Painel Admin"
  http://127.0.0.1:$PAINEL_PORTA/#t=$PAINEL_TOKEN

$KOMODO_TXT
Cadastro de amigos: $CAD
Voz e video: $VOZ

Gerado em $(date '+%d/%m/%Y %H:%M'). As senhas sao criadas uma vez; "Zerar Axon" apaga tudo e gera novas.
FIM
chmod 600 "$PKG/ACESSOS.txt" 2>/dev/null || true
umask 022
do_dono "$PKG/ACESSOS.txt"

# ---- painel do dono -----------------------------------------------------------
# Servico do systemd na distro WSL; no container de controle (Linux/Mac) o
# proprio container mantem o painel no ar (AXON_PAINEL_GERENCIADO); sem nenhum
# dos dois, processo solto. So inicia se nao estiver no ar: o proprio painel
# chama este script em "Reiniciar", e reinicia-lo agora mataria quem chamou.
# Depois de uma atualizacao do pacote (AXON_PAINEL_MUDOU) reinicia com o codigo novo.
painel_no_ar() { curl -fsS -o /dev/null "http://127.0.0.1:$PAINEL_PORTA/" 2>/dev/null; }
if [[ "${AXON_PAINEL_MUDOU:-}" == 1 ]]; then
  if [[ -d /run/systemd/system ]]; then systemctl restart axon-painel.service >/dev/null 2>&1 || true
  else pkill -f "$RAIZ/painel/painel.py" 2>/dev/null || true; sleep 1; fi
fi
if ! painel_no_ar; then
  if [[ -d /run/systemd/system ]]; then
    systemctl enable --now axon-painel.service >/dev/null 2>&1 || true
  elif [[ -z "${AXON_PAINEL_GERENCIADO:-}" ]]; then
    PAINEL_PORTA=$PAINEL_PORTA nohup python3 "$RAIZ/painel/painel.py" >/var/log/axon-painel.log 2>&1 9>&- &
  fi
  for _ in $(seq 1 40); do painel_no_ar && break; sleep 0.5; done
fi
echo "SITE=$SITE"
if [[ "$MODO" == link && -z "$HOST_PUB" && -s .link-erro ]]; then echo "LINK_ERRO=$(tr -d '\r\n' < .link-erro)"; fi
# Sem painel no ar o launcher abre o ACESSOS.txt e o site no lugar dele.
if painel_no_ar; then
  say "Painel admin no ar"
  echo "PAINEL=http://127.0.0.1:$PAINEL_PORTA/#t=$PAINEL_TOKEN"
else
  echo "o painel admin nao subiu (veja /var/log/axon-painel.log ou journalctl -u axon-painel)" >&2
fi