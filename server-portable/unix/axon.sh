#!/usr/bin/env bash
# Axon Servidor para Linux e macOS.
#
#   ./axon.sh                   liga o servidor, mostra o link e abre o painel admin
#   ./axon.sh painel            abre o painel admin (liga antes, se precisar)
#   ./axon.sh atualizar         baixa e instala atualizacao (backup SQLite + SHA-256 + rollback)
#   ./axon.sh checar-atualizacao consulta se existe versao nova do Axon Servidor
#   ./axon.sh desligar          desliga
#   ./axon.sh zerar             apaga tudo (contas, mensagens, arquivos) e volta ao zero
#   ./axon.sh atalhos           (re)cria os atalhos
#
# Precisa do Docker (Linux: Docker Engine; Mac: Docker Desktop ou OrbStack).
# Tudo roda em containers: um "axon-controle" (o mesmo sistema da versao
# Windows) fala com o Docker deste computador e sobe o Axon, a voz, o link
# publico e o painel admin. Os dados ficam em ~/.axon-servidor.
set -euo pipefail

PKG="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
RAIZ="${AXON_RAIZ:-$HOME/.axon-servidor}"
CONTROLE=axon-controle
PAINEL_PORTA=8095
SO="$(uname -s)"

cor() { if [[ -t 1 ]]; then printf '\033[%sm%s\033[0m\n' "$1" "$2"; else printf '%s\n' "$2"; fi; }
passo() { cor '1;36' "-> $*"; }
ok() { cor '32' "   OK  $*"; }
aviso() { cor '33' "   !!  $*"; }
falha() {
  echo
  cor '1;31' "Nao deu certo: $*"
  echo
  if [[ -t 0 && -z "${AXON_SEM_PAUSA:-}" ]]; then read -r -p 'Aperte Enter para fechar ' _ || true; fi
  exit 1
}

abre() {
  if [[ "$SO" == Darwin ]]; then open "$1" >/dev/null 2>&1 || true
  elif command -v xdg-open >/dev/null; then xdg-open "$1" >/dev/null 2>&1 || true
  else echo "   abra no navegador: $1"; fi
}

echo
cor '1;35' '  AXON  servidor'
echo

# ---- Docker ------------------------------------------------------------------
DOCKER=(docker)
docker_ok() { "${DOCKER[@]}" info >/dev/null 2>&1; }
if ! command -v docker >/dev/null; then
  if [[ "$SO" == Darwin ]]; then
    falha "o Docker nao esta instalado. Instale o Docker Desktop (https://www.docker.com/products/docker-desktop/)
   ou o OrbStack (https://orbstack.dev), abra uma vez e rode o Axon de novo."
  else
    falha "o Docker nao esta instalado. Instale com:
     curl -fsSL https://get.docker.com | sudo sh
     sudo usermod -aG docker \$USER     (depois saia e entre de novo na sessao)
   e rode o Axon de novo."
  fi
fi
if ! docker_ok; then
  if [[ "$SO" == Darwin ]]; then
    passo 'Abrindo o Docker'
    open -ga Docker >/dev/null 2>&1 || open -ga OrbStack >/dev/null 2>&1 || true
    for _ in $(seq 1 90); do docker_ok && break; sleep 2; done
  elif [[ -S /var/run/docker.sock ]] && ! docker info 2>&1 | grep -qi 'cannot connect'; then
    # Docker no ar, mas este usuario nao esta no grupo docker.
    aviso 'Seu usuario nao tem acesso ao Docker; vou usar sudo (pode pedir sua senha).'
    DOCKER=(sudo docker)
  else
    passo 'Ligando o Docker'
    sudo systemctl start docker >/dev/null 2>&1 || true
    for _ in $(seq 1 30); do docker_ok && break; sleep 2; done
    if ! docker_ok && sudo docker info >/dev/null 2>&1; then DOCKER=(sudo docker); fi
  fi
fi
docker_ok || falha "o Docker nao respondeu. Abra o Docker (Docker Desktop no Mac) e rode o Axon de novo."
"${DOCKER[@]}" compose version >/dev/null 2>&1 || true  # o compose usado e o de dentro do axon-controle

ARQ="$("${DOCKER[@]}" info --format '{{.Architecture}}' 2>/dev/null || echo x86_64)"
case "$ARQ" in
  x86_64|amd64) ;;
  aarch64|arm64)
    if [[ "$SO" == Darwin ]]; then
      aviso 'Mac com chip Apple: o Axon roda emulado (Rosetta). Funciona; no Docker Desktop deixe ligado'
      aviso 'Settings > General > "Use Rosetta for x86_64/amd64 emulation on Apple Silicon".'
    else
      falha "este Linux e ARM ($ARQ). O pacote do Axon e para PCs x86_64 (Intel/AMD)."
    fi ;;
  *) falha "arquitetura nao suportada: $ARQ" ;;
esac

# Containers/volumes do projeto "axon" (sem xargs -r, que o Mac nao tem).
do_projeto() { # acao (stop|rm -f), tipo (ps|volume)
  local ids
  if [[ "$2" == volume ]]; then ids="$("${DOCKER[@]}" volume ls -q --filter label=com.docker.compose.project=axon)"
  else ids="$("${DOCKER[@]}" ps -aq --filter label=com.docker.compose.project=axon)"; fi
  [[ -z "$ids" ]] && return 0
  # shellcheck disable=SC2086
  if [[ "$2" == volume ]]; then "${DOCKER[@]}" volume rm $ids >/dev/null 2>&1 || true
  else "${DOCKER[@]}" $1 $ids >/dev/null 2>&1 || true; fi
}

controle_rodando() { [[ "$("${DOCKER[@]}" inspect -f '{{.State.Running}}' "$CONTROLE" 2>/dev/null || true)" == true ]]; }

url_painel() { grep -Eo 'http://127\.0\.0\.1:[0-9]+/#t=[A-Za-z0-9]+' "$PKG/ACESSOS.txt" 2>/dev/null | head -1 || true; }
porta_painel_atual() {
  local u p
  u="$(url_painel)"
  p="$(printf '%s' "$u" | sed -nE 's#^http://127\.0\.0\.1:([0-9]+)/.*#\1#p')"
  printf '%s' "${p:-$PAINEL_PORTA}"
}
link_atual_servidor() {
  [[ -f "$PKG/ACESSOS.txt" ]] || return 0
  local pub loc
  pub="$(grep -v '/register?invite=' "$PKG/ACESSOS.txt" | grep -Eo 'https://[A-Za-z0-9._-]+(:[0-9]+)?' | head -1 || true)"
  if [[ -n "$pub" ]]; then printf '%s' "$pub"; return 0; fi
  loc="$(grep -Eo 'http://localhost:[0-9]+' "$PKG/ACESSOS.txt" | head -1 || true)"
  printf '%s' "$loc"
}
painel_no_ar() {
  local p="${1:-$(porta_painel_atual)}"
  curl -fsS -o /dev/null "http://127.0.0.1:$p/" 2>/dev/null
}
porta_livre_local() {
  local p="$1"
  if command -v python3 >/dev/null 2>&1; then
    ! python3 - "$p" <<'PY' >/dev/null 2>&1
import socket, sys
s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
s.settimeout(0.3)
try:
    sys.exit(0 if s.connect_ex(('127.0.0.1', int(sys.argv[1]))) == 0 else 1)
finally:
    s.close()
PY
  else
    ! curl -fsS --max-time 1 "http://127.0.0.1:$p/" >/dev/null 2>&1
  fi
}

atualiza_conf_chave() { # chave valor
  local arq="$PKG/axon.conf" k="$1" v="$2"
  [[ -f "$arq" ]] || return 0
  if command -v python3 >/dev/null 2>&1; then
    python3 - "$arq" "$k" "$v" <<'PY'
import re, sys
path, key = sys.argv[1], sys.argv[2]
val = re.sub(r'[\x00-\x1f\x7f\x85\u2028\u2029]', '', sys.argv[3])
with open(path, 'r', encoding='utf-8') as f:
    raw = f.read()
lines = re.split(r'\r?\n', re.sub(r'\r?\n$', '', raw)) if raw else []
pat = re.compile(r'^\s*' + re.escape(key) + r'\s*=')
found = False
out = []
for line in lines:
    if pat.match(line):
        out.append(f'{key}={val}')
        found = True
    else:
        out.append(line)
if not found:
    out.append(f'{key}={val}')
with open(path, 'w', encoding='utf-8', newline='\n') as f:
    f.write('\n'.join(out) + '\n')
PY
  fi
}

assistente_primeira_vez() {
  [[ -f "$RAIZ/.admin-ok" || ! -t 0 || -n "${AXON_NAO_INTERATIVO:-}" ]] && return 0
  [[ -f "$PKG/axon.conf" ]] || return 0
  echo '  Configuracao rapida (primeira vez — Enter aceita o padrao):'
  echo
  local nome_in admin_in priv_in pub_in
  read -r -p '  Nome do servidor [Axon]: ' nome_in || true
  nome_in="${nome_in:-Axon}"
  read -r -p '  Usuario administrador [admin]: ' admin_in || true
  admin_in="$(printf '%s' "${admin_in:-admin}" | tr 'A-Z' 'a-z' | tr -cd 'a-z0-9_')"
  admin_in="${admin_in:-admin}"
  read -r -p '  Servidor privado (so por convite)? [S/n]: ' priv_in || true
  if [[ "${priv_in,,}" =~ ^(n|nao|no)$ ]]; then
    atualiza_conf_chave CADASTRO_ABERTO sim
  else
    atualiza_conf_chave CADASTRO_ABERTO nao
  fi
  read -r -p '  Gerar link publico automatico (Cloudflare)? [S/n]: ' pub_in || true
  if [[ "${pub_in,,}" =~ ^(n|nao|no)$ ]]; then
    atualiza_conf_chave LINK_PUBLICO nao
  else
    atualiza_conf_chave LINK_PUBLICO sim
  fi
  atualiza_conf_chave NOME_SERVIDOR "$nome_in"
  atualiza_conf_chave ADMIN_USUARIO "$admin_in"
  echo
}

# ---- comandos simples --------------------------------------------------------
cmd="${1:-ligar}"
case "$cmd" in
  desligar)
    passo 'Desligando o Axon'
    if controle_rodando; then
      "${DOCKER[@]}" exec -w "$RAIZ" "$CONTROLE" docker compose --env-file compose.env stop >/dev/null 2>&1 || true
    fi
    do_projeto stop ps
    "${DOCKER[@]}" stop "$CONTROLE" >/dev/null 2>&1 || true
    ok 'Axon desligado'
    exit 0 ;;
  zerar)
    if [[ -z "${RAIZ:-}" || "$RAIZ" != /* || -L "$RAIZ" ]]; then
      falha "AXON_RAIZ invalido ou inseguro para zerar: '${RAIZ:-}'"
    fi
    raiz_real="$(if [[ -d "$RAIZ" ]]; then cd "$RAIZ" 2>/dev/null && pwd -P; else printf '%s' "${RAIZ%/}"; fi)"
    home_real="$(cd "$HOME" 2>/dev/null && pwd -P || printf '%s' "${HOME%/}")"
    case "$raiz_real" in
      ""|"/"|"."|".."|"$home_real"|"/home"|"/Users"|"/root"|"/tmp"|"/var"|"/etc"|"/usr"|"/opt")
        falha "AXON_RAIZ invalido ou inseguro para zerar: '$RAIZ'" ;;
    esac
    cor 33 'Isto APAGA tudo do Axon: contas, mensagens, arquivos enviados e senhas.'
    read -r -p 'Digite ZERAR para confirmar: ' r || r=""
    [[ "$r" == ZERAR ]] || { echo 'Cancelado.'; exit 0; }
    do_projeto "rm -f" ps
    "${DOCKER[@]}" rm -f "$CONTROLE" >/dev/null 2>&1 || true
    do_projeto rm volume
    # Os arquivos de ~/.axon-servidor foram criados pelo container (root no Linux).
    if [[ -d "$RAIZ" && ! -L "$RAIZ" ]]; then
      img="$("${DOCKER[@]}" images -q 'axon-portatil-controle' | head -1)"
      [[ -n "$img" ]] && "${DOCKER[@]}" run --rm -v "$RAIZ:/x" "$img" sh -c 'rm -rf /x/* /x/.[!.]*' >/dev/null 2>&1 || true
      rm -rf -- "$RAIZ" 2>/dev/null || true
    fi
    rm -f "$PKG/ACESSOS.txt"
    ok 'Axon zerado. Rode o Axon de novo para comecar do zero.'
    exit 0 ;;
  painel)
    u="$(url_painel)"
    if [[ -n "$u" ]] && controle_rodando && painel_no_ar; then abre "$u"; ok 'Painel admin aberto no navegador'; exit 0; fi
    ;;
  atualizar|checar-atualizacao)
    controle_rodando || falha 'o Axon Servidor nao esta ligado. Rode "./axon.sh" primeiro.'
    sub="$([[ "$cmd" == atualizar ]] && echo apply || echo check)"
    if [[ -f "$PKG/scripts/servidor/axon-update.sh" ]]; then
      "${DOCKER[@]}" exec "$CONTROLE" sh -c 'tr -d "\r" < "$1" > "$2/axon-update.sh.novo" && mv -f "$2/axon-update.sh.novo" "$2/axon-update.sh" && chmod 755 "$2/axon-update.sh"' _ "$PKG/scripts/servidor/axon-update.sh" "$RAIZ"
    fi
    "${DOCKER[@]}" exec "$CONTROLE" bash "$RAIZ/axon-update.sh" "$sub" --pkg "$PKG"
    exit $? ;;
  atalhos|ligar) ;;
  *) echo "uso: $0 [painel|atualizar|checar-atualizacao|desligar|zerar|atalhos]"; exit 2 ;;
esac

# ---- atalhos -------------------------------------------------------------------
desktop_escape_val() {
  local s="$1"
  s="${s//\\/\\\\}"
  printf '%s' "$s"
}
desktop_escape_exec() {
  local s="$1"
  # FreeDesktop Desktop Entry Spec: dentro de aspas em Exec=, escapar \, ", `, $ e %
  # (camada 1 string value + camada 2 Exec quoting).
  s="${s//\\/\\\\\\\\}"
  s="${s//\"/\\\\\"}"
  s="${s//\`/\\\\\`}"
  s="${s//\$/\\\\\$}"
  s="${s//%/%%}"
  printf '%s' "$s"
}

cria_atalhos() {
  chmod +x "$PKG/axon.sh" "$PKG"/*.command 2>/dev/null || true
  if [[ "$SO" == Darwin ]]; then
    # Tira a "quarentena" do download para o Mac nao bloquear os atalhos .command.
    xattr -dr com.apple.quarantine "$PKG" 2>/dev/null || true
    for f in "Axon Servidor" "Axon - Painel Admin" "Desligar Axon Servidor"; do
      [[ -f "$PKG/$f.command" ]] && ln -sf "$PKG/$f.command" "$HOME/Desktop/$f.command" 2>/dev/null || true
    done
    return
  fi
  if [[ "$PKG" == *$'\n'* || "$PKG" == *$'\r'* ]]; then
    aviso 'Caminho da pasta contem quebra de linha; pulando criacao de atalhos .desktop.'
    return
  fi
  local apps="${XDG_DATA_HOME:-$HOME/.local/share}/applications" mesa pkg_exec pkg_icon exec_arg
  mesa="$(xdg-user-dir DESKTOP 2>/dev/null || echo "$HOME/Desktop")"
  mkdir -p "$apps"
  pkg_exec="$(desktop_escape_exec "$PKG/axon.sh")"
  pkg_icon="$(desktop_escape_val "$PKG/axon.png")"
  local -a nomes=("Axon Servidor" "Axon - Painel Admin" "Desligar Axon Servidor")
  local -a args=("" "painel" "desligar")
  local -a ids=("axon-servidor" "axon-painel-admin" "axon-desligar")
  local i
  for i in 0 1 2; do
    exec_arg="${args[$i]:+ ${args[$i]}}"
    cat > "$apps/${ids[$i]}.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=${nomes[$i]}
Comment=Axon: seu proprio servidor de chat, voz e video
Exec=bash "$pkg_exec"$exec_arg
Icon=$pkg_icon
Terminal=true
Categories=Network;Chat;
EOF
    chmod +x "$apps/${ids[$i]}.desktop"
    if [[ -d "$mesa" ]]; then
      cp "$apps/${ids[$i]}.desktop" "$mesa/" 2>/dev/null && chmod +x "$mesa/${ids[$i]}.desktop" 2>/dev/null || true
      command -v gio >/dev/null && gio set "$mesa/${ids[$i]}.desktop" metadata::trusted true 2>/dev/null || true
    fi
  done
}
cria_atalhos
if [[ "$cmd" == atalhos ]]; then ok 'Atalhos criados'; exit 0; fi

# ---- deteccao rapida se servidor ja esta no ar -------------------------------
if [[ "$cmd" == ligar && -z "${AXON_FORCAR_REINICIO:-}" ]]; then
  u_ja="$(url_painel)"
  if [[ -n "$u_ja" ]] && controle_rodando && painel_no_ar; then
    site_ja="$(link_atual_servidor)"
    ok "Axon Servidor ja esta no ar!"
    [[ -n "$site_ja" ]] && echo "   Link atual: $site_ja"
    echo "   Painel admin: $u_ja"
    abre "$u_ja"
    exit 0
  fi
fi

# ---- assistente leve na primeira vez (se terminal interativo) ----------------
if [[ "$cmd" == ligar ]]; then
  assistente_primeira_vez
fi

# ---- pacote completo? ----------------------------------------------------------
for f in imagens/axon-distro.tar.gz imagens/axon-imagens.tar.gz scripts/servidor/axon-start.sh axon.conf; do
  [[ -f "$PKG/$f" ]] || falha "falta $f no pacote. Baixe o Axon-Servidor.zip de novo e extraia tudo."
done

# ---- espaco em disco -------------------------------------------------------------
livre_gb="$(df -Pk "$HOME" | awk 'NR==2 {print int($4/1048576)}')"
if [[ ! -f "$RAIZ/.imagens-carregadas" && "${livre_gb:-99}" -lt 10 ]]; then
  aviso "So ${livre_gb} GB livres no disco. A primeira vez precisa de uns 10 GB."
fi

# ---- imagens -------------------------------------------------------------------
mkdir -p "$RAIZ"
stamp_de() { if [[ "$SO" == Darwin ]]; then stat -f '%z-%m' "$1"; else stat -c '%s-%Y' "$1"; fi; }
DISTRO_TAR="$PKG/imagens/axon-distro.tar.gz"
IMG_TAR="$PKG/imagens/axon-imagens.tar.gz"
img_controle="axon-portatil-controle:$(stamp_de "$DISTRO_TAR" | tr -c 'a-zA-Z0-9\n' '-')"
if ! "${DOCKER[@]}" image inspect "$img_controle" >/dev/null 2>&1; then
  passo 'Preparando o sistema do Axon (so na primeira vez)'
  "${DOCKER[@]}" import --platform linux/amd64 "$DISTRO_TAR" "$img_controle" >/dev/null \
    || falha 'nao consegui importar o sistema do Axon no Docker.'
  ok 'Sistema pronto'
fi
# As imagens do Axon (imagens/axon-imagens.tar.gz) sao carregadas pelo
# axon-start.sh, de dentro do controle, como na versao Windows.

# ---- container de controle ---------------------------------------------------------
# Mesmo caminho dentro e fora (RAIZ e PKG): o compose roda dentro dele, mas
# quem cria os containers e o Docker deste computador.
PAINEL_PORTA="$(porta_painel_atual)"
if ! controle_rodando && ! porta_livre_local "$PAINEL_PORTA"; then
  for cand_p in 8095 8096 8097 8098 8099; do
    if porta_livre_local "$cand_p"; then
      aviso "Porta $PAINEL_PORTA ocupada por outro programa; painel usando $cand_p."
      PAINEL_PORTA="$cand_p"
      break
    fi
  done
fi
if [[ "$SO" == Darwin ]]; then
  REDE=(-p "127.0.0.1:$PAINEL_PORTA:$PAINEL_PORTA")
  AMB=(-e AXON_HOST_LOCAL=host.docker.internal -e PAINEL_BIND=0.0.0.0 -e AXON_VOZ_REDE=ponte
       -e AXON_DADOS=axon-dados -e AXON_PROXIES=private_ranges)
else
  REDE=(--network host)
  AMB=(-e AXON_HOST_LOCAL=127.0.0.1 -e PAINEL_BIND=127.0.0.1 -e AXON_VOZ_REDE=host
       -e AXON_DADOS=./data -e AXON_PROXIES=private_ranges)
fi
assinatura="$img_controle|$PKG|$RAIZ|${REDE[*]}|${AMB[*]}"
atual="$("${DOCKER[@]}" inspect -f '{{index .Config.Labels "axon.assinatura"}}' "$CONTROLE" 2>/dev/null || true)"
if [[ "$atual" != "$assinatura" ]]; then
  "${DOCKER[@]}" rm -f "$CONTROLE" >/dev/null 2>&1 || true
  passo 'Criando o controle do Axon'
  "${DOCKER[@]}" run -d --name "$CONTROLE" --restart unless-stopped --platform linux/amd64 \
    --label "axon.assinatura=$assinatura" \
    "${REDE[@]}" "${AMB[@]}" \
    -e AXON_RAIZ="$RAIZ" -e AXON_KOMODO=nao -e AXON_PAINEL_GERENCIADO=1 -e PAINEL_PORTA=$PAINEL_PORTA \
    -e AXON_UID="$(id -u)" -e AXON_GID="$(id -g)" \
    -v /var/run/docker.sock:/var/run/docker.sock \
    -v "$RAIZ:$RAIZ" -v "$PKG:$PKG" \
    --entrypoint /bin/bash "$img_controle" \
    -c 'while :; do if [ -f "$AXON_RAIZ/painel/painel.py" ]; then python3 "$AXON_RAIZ/painel/painel.py" >>/var/log/axon-painel.log 2>&1; fi; sleep 2; done' \
    >/dev/null || falha 'nao consegui criar o container de controle.'
elif ! controle_rodando; then
  "${DOCKER[@]}" start "$CONTROLE" >/dev/null || falha 'nao consegui ligar o container de controle.'
fi

# ---- liga ------------------------------------------------------------------------------
passo 'Subindo o Axon'
saida=""
limpa_saida() { rm -f "${saida:-}"; }
trap limpa_saida EXIT
trap 'limpa_saida; exit 130' INT
trap 'limpa_saida; exit 143' TERM
saida="$(umask 077 && mktemp)"
set +e
"${DOCKER[@]}" exec "$CONTROLE" bash "$PKG/scripts/servidor/axon-start.sh" "$PKG" 2>&1 | tee "$saida" | grep -v '^\(PAINEL\|LINK_ERRO\|ETAPA\)='
codigo=${PIPESTATUS[0]}
set -e
SITE="$(grep '^SITE=' "$saida" | tail -1 | cut -d= -f2- || true)"
PAINEL="$(grep '^PAINEL=' "$saida" | tail -1 | cut -d= -f2- || true)"
LINK_ERRO="$(grep '^LINK_ERRO=' "$saida" | tail -1 | cut -d= -f2- || true)"
rm -f "$saida"
saida=""
[[ $codigo == 0 ]] || falha 'o servidor nao subiu (mensagens acima).'

echo
if [[ "$SITE" == https://* ]]; then
  cor '1;35' '  =============================================================='
  cor '1;35' '   LINK PARA OS AMIGOS:'
  cor '1;37' "   $SITE"
  cor '1;35' '  =============================================================='
  if [[ "$SO" == Darwin ]]; then printf '%s' "$SITE" | pbcopy 2>/dev/null && echo '   (ja copiado)'
  elif command -v wl-copy >/dev/null; then printf '%s' "$SITE" | wl-copy 2>/dev/null && echo '   (ja copiado)'
  elif command -v xclip >/dev/null; then printf '%s' "$SITE" | xclip -selection clipboard 2>/dev/null && echo '   (ja copiado)'
  fi
else
  ok "Axon no ar so neste computador: ${SITE:-http://localhost:8090}"
  [[ -z "$LINK_ERRO" ]] || aviso "O link publico nao saiu: $LINK_ERRO"
fi
echo
echo '   Voce e o administrador. O painel admin abre no navegador: link para'
echo '   mandar, senhas, convites e opcoes. Atalho: "Axon - Painel Admin".'
echo '   O servidor continua ligado ate "Desligar Axon Servidor".'
if [[ -n "$PAINEL" ]]; then abre "$PAINEL"; else abre "${SITE:-http://localhost:8090}"; fi
if [[ -t 0 && -z "${AXON_SEM_PAUSA:-}" ]]; then sleep 6; fi
