#!/usr/bin/env bash
# Motor atomico de verificacao e atualizacao automatica do Axon Servidor (Portatil).
#
# Uso:
#   axon-update.sh check  [--json] [--feed URL]
#   axon-update.sh apply  [--force] [--dry-run] [--feed URL] [--pkg PASTA]
#
# Fluxo seguro de 8 passos:
#   1. Le latest-server.json via HTTPS (GitHub Releases oficial ou loopback em testes), <= 64 KB.
#   2. Compara versao/commit atual vs feed (recusa downgrade sem --force) e checa espaco livre em disco.
#   3. Baixa o pacote (webDelta ~9 MB se o commit do servidor for compativel, senao appUpdate full-image ~185 MB)
#      + scripts + codigo-fonte (AGPL-3.0) com limite rigido de bytes e confere tamanho + SHA-256 exatos.
#   4. Para o container `axon` e cria backup verificado do SQLite (`PRAGMA integrity_check`),
#      funcionando tanto em pasta local (bind-mount `./data`) quanto em volume nomeado Docker (`axon-dados` no Mac).
#   5. Guarda tag de rollback `axon:portatil-anterior` + copia dos scripts em `.rollback-scripts/`.
#   6. Carrega imagem nova (ou monta overlay limpo com `rm -rf /app/packages/web/dist`) e atualiza scripts/fonte.
#   7. Sobe o container `axon` e exige healthcheck duplo: `/api/health` = 200 e `/api/instance/info`
#      reportando a versao/commit esperados (e container estavel sem crash-loop).
#   8. Em QUALQUER falha apos a troca: ROLLBACK AUTOMATICO da imagem Docker, do SQLite (removendo
#      `-wal`/`-shm` da tentativa falha) e dos scripts, confirmando a volta do `/api/health` = 200.
set -euo pipefail

RAIZ="${AXON_RAIZ:-/opt/axon}"
PKG_OVERRIDE=""
FEED_OVERRIDE=""
JSON_OUT=0
FORCE=0
DRY_RUN=0
LOCK_HELD="${AXON_UPDATE_LOCK_HELD:-0}"

DEFAULT_FEED_URL="https://github.com/skarL007/axon/releases/latest/download/latest-server.json"
ALLOWED_GITHUB_REPO_PREFIX="/skarL007/axon/releases/"
ALLOWED_GITHUB_ASSET_HOSTS="objects.githubusercontent.com,release-assets.githubusercontent.com"
MAX_FEED_BYTES=65536
HEALTH_WAIT_SEC="${AXON_UPDATE_HEALTH_WAIT:-90}"

CMD="${1:-check}"
shift || true

while [[ $# -gt 0 ]]; do
  case "$1" in
    --json) JSON_OUT=1; shift ;;
    --force) FORCE=1; shift ;;
    --dry-run) DRY_RUN=1; shift ;;
    --feed) FEED_OVERRIDE="$2"; shift 2 ;;
    --pkg) PKG_OVERRIDE="$2"; shift 2 ;;
    --lock-held) LOCK_HELD=1; shift ;;
    -h|--help)
      sed -n '2,20p' "$0" | sed 's/^# \{0,1\}//'
      exit 0 ;;
    *) echo "opcao desconhecida: $1" >&2; exit 2 ;;
  esac
done

mkdir -p "$RAIZ"
cd "$RAIZ"

say() { [[ "$JSON_OUT" -eq 1 ]] && return 0; printf '   %s\n' "$*"; }
etapa() { [[ "$JSON_OUT" -eq 1 ]] && return 0; printf 'ETAPA=%s/%s:%s\n' "$1" "$2" "$3"; }
err() { printf 'ERRO: %s\n' "$*" >&2; }

# ---- helpers de leitura de configuracao -------------------------------------
le_pkg() {
  if [[ -n "$PKG_OVERRIDE" ]]; then printf '%s' "$PKG_OVERRIDE"; return; fi
  if [[ -f "$RAIZ/.pacote" ]]; then tr -d '\r\n' < "$RAIZ/.pacote"; fi
}

le_conf_chave() { # chave padrao
  local pkg chave padrao val=""
  pkg="$(le_pkg)"
  chave="$1"
  padrao="${2:-}"
  if [[ -n "$pkg" && -f "$pkg/axon.conf" ]]; then
    val="$(grep -E "^[[:space:]]*${chave}[[:space:]]*=" "$pkg/axon.conf" | tail -1 | cut -d= -f2- | tr -d '\r"' | sed -E 's/^[[:space:]]+|[[:space:]]+$//g' || true)"
  fi
  printf '%s' "${val:-$padrao}"
}

le_compose_env() { # chave padrao
  local val=""
  if [[ -f "$RAIZ/compose.env" ]]; then
    val="$(grep -E "^${1}=" "$RAIZ/compose.env" | tail -1 | cut -d= -f2- | tr -d '\r' || true)"
  fi
  printf '%s' "${val:-${2:-}}"
}

# ---- validacao de URL (HTTPS estrito GitHub Releases ou loopback em testes) --
valida_url_feed() {
  python3 - "$1" "$ALLOWED_GITHUB_REPO_PREFIX" "${AXON_ALLOW_FEED_HOST:-}" "${AXON_ALLOW_LOOPBACK_FEED:-0}" <<'PY'
import posixpath, sys, urllib.parse
url, gh_prefix, extra_hosts, allow_loopback = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4] == '1'
u = urllib.parse.urlparse(url)
host = (u.hostname or '').lower()
if not host or u.username is not None or u.password is not None:
    sys.exit(1)

def gh_path_ok(raw_path):
    if not raw_path or not raw_path.startswith(gh_prefix):
        return False
    low = raw_path.lower()
    if '%2e' in low or '%2f' in low or '%5c' in low or '\\' in raw_path:
        return False
    decoded = urllib.parse.unquote(raw_path)
    decoded2 = urllib.parse.unquote(decoded)
    for cand in (raw_path, decoded, decoded2):
        if '\\' in cand:
            return False
        segs = cand.split('/')
        if '..' in segs or '.' in segs:
            return False
    return posixpath.normpath(decoded).startswith(gh_prefix.rstrip('/') + '/')

if u.scheme == 'https':
    if u.port not in (None, 443):
        sys.exit(1)
    if host == 'github.com' and gh_path_ok(u.path):
        print('https://github.com')
        sys.exit(0)
    extra = {h.strip().lower() for h in extra_hosts.split(',') if h.strip()}
    if host in extra:
        print(f'https://{host}')
        sys.exit(0)
    sys.exit(1)
if allow_loopback and u.scheme == 'http' and host in ('127.0.0.1', 'localhost', '::1'):
    print(f'{u.scheme}://{u.netloc}')
    sys.exit(0)
sys.exit(1)
PY
}

valida_host_download() { # feed_origin target_url
  python3 - "$1" "$2" "$ALLOWED_GITHUB_REPO_PREFIX" "$ALLOWED_GITHUB_ASSET_HOSTS" "${AXON_ALLOW_LOOPBACK_FEED:-0}" <<'PY'
import posixpath, sys, urllib.parse
origin, target, gh_prefix, asset_hosts_s, allow_loopback = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4], sys.argv[5] == '1'
uo = urllib.parse.urlparse(origin)
ut = urllib.parse.urlparse(target)
oh = (uo.hostname or '').lower()
th = (ut.hostname or '').lower()
if not th or ut.username is not None or ut.password is not None:
    sys.exit(1)

def gh_path_ok(raw_path):
    if not raw_path or not raw_path.startswith(gh_prefix):
        return False
    low = raw_path.lower()
    if '%2e' in low or '%2f' in low or '%5c' in low or '\\' in raw_path:
        return False
    decoded = urllib.parse.unquote(raw_path)
    decoded2 = urllib.parse.unquote(decoded)
    for cand in (raw_path, decoded, decoded2):
        if '\\' in cand:
            return False
        segs = cand.split('/')
        if '..' in segs or '.' in segs:
            return False
    return posixpath.normpath(decoded).startswith(gh_prefix.rstrip('/') + '/')

# Loopback (somente quando explicitamente habilitado em testes locais)
if allow_loopback and uo.scheme == 'http' and oh in ('127.0.0.1', 'localhost', '::1'):
    if f'{ut.scheme}://{ut.netloc}' == origin:
        sys.exit(0)
    sys.exit(1)
# Producao: exige HTTPS na porta 443
if ut.scheme != 'https' or ut.port not in (None, 443):
    sys.exit(1)
# Feed oficial GitHub Releases: aceita somente o proprio repo ou hosts oficiais de release assets
if uo.scheme == 'https' and oh == 'github.com':
    asset_hosts = {h.strip().lower() for h in asset_hosts_s.split(',') if h.strip()}
    if th == 'github.com' and gh_path_ok(ut.path):
        sys.exit(0)
    if th in asset_hosts:
        sys.exit(0)
    sys.exit(1)
# Espelho HTTPS proprio explicitamente configurado via AXON_ALLOW_FEED_HOST: mesma origem estrita
if uo.scheme == 'https' and th == oh and uo.port in (None, 443):
    sys.exit(0)
sys.exit(1)
PY
}

baixa_seguro() { # url destino max_bytes
  local cur_url="$1" dest="$2" max="$3"
  local proto="=https" hdr_file="" code="" loc="" next_url="" hop=0
  if [[ "${AXON_ALLOW_LOOPBACK_FEED:-0}" == "1" ]] && [[ "$cur_url" == http://127.0.0.1* || "$cur_url" == http://localhost* || "$cur_url" == http://\[::1\]* ]]; then
    proto="=http,https"
  fi
  hdr_file="$(mktemp)"
  rm -f "$dest"
  # Loop manual de redirecionamento (max 5 hops): valida CADA Location contra
  # a allowlist ANTES de disparar qualquer requisicao ao proximo host.
  while (( hop <= 5 )); do
    if [[ -n "${FEED_ORIGIN:-}" ]] && ! valida_host_download "$FEED_ORIGIN" "$cur_url"; then
      rm -f "$dest" "$hdr_file"
      err "URL/redirecionamento recusado fora da allowlist: $cur_url"
      return 1
    fi
    : > "$hdr_file"
    code="$(curl -sS \
      --proto "$proto" \
      --max-redirs 0 \
      --connect-timeout 15 \
      --max-time 600 \
      --max-filesize "$max" \
      -A "AxonServidorUpdater/2.0" \
      -D "$hdr_file" \
      -o "$dest" \
      -w '%{http_code}' \
      "$cur_url")" || { rm -f "$dest" "$hdr_file"; return 1; }
    case "$code" in
      200)
        rm -f "$hdr_file"
        local real_sz
        real_sz="$(stat -c '%s' "$dest" 2>/dev/null || wc -c < "$dest")"
        if (( real_sz <= 0 || real_sz > max )); then
          rm -f "$dest"
          err "tamanho inesperado ao baixar $(basename "$dest"): $real_sz bytes (limite $max)"
          return 1
        fi
        return 0 ;;
      301|302|303|307|308)
        loc="$(awk 'BEGIN{IGNORECASE=1} /^location:[[:space:]]*/{sub(/^[^:]*:[[:space:]]*/, ""); sub(/\r$/, ""); print; exit}' "$hdr_file")"
        rm -f "$dest"
        if [[ -z "$loc" ]]; then
          rm -f "$hdr_file"
          err "redirecionamento HTTP $code sem cabecalho Location"
          return 1
        fi
        next_url="$(python3 -c 'import sys, urllib.parse; print(urllib.parse.urljoin(sys.argv[1], sys.argv[2]))' "$cur_url" "$loc")"
        cur_url="$next_url"
        hop=$((hop + 1)) ;;
      *)
        rm -f "$dest" "$hdr_file"
        err "falha HTTP $code ao baixar $(basename "$dest")"
        return 1 ;;
    esac
  done
  rm -f "$dest" "$hdr_file"
  err "excesso de redirecionamentos (>5) ao baixar $(basename "$dest")"
  return 1
}

confere_sha256() { # arquivo sha256_esperado tamanho_esperado
  local arq="$1" want_sha="${2,,}" want_sz="$3"
  local got_sz got_sha
  got_sz="$(stat -c '%s' "$arq" 2>/dev/null || wc -c < "$arq")"
  if [[ "$got_sz" != "$want_sz" ]]; then
    err "tamanho de $(basename "$arq") nao confere (recebido $got_sz, esperado $want_sz)"
    return 1
  fi
  got_sha="$(sha256sum "$arq" | awk '{print tolower($1)}')"
  if [[ "$got_sha" != "$want_sha" ]]; then
    err "SHA-256 de $(basename "$arq") nao confere (recebido $got_sha, esperado $want_sha)"
    return 1
  fi
}

# ---- leitura de estado atual do servidor ------------------------------------
versao_e_commit_atuais() {
  local porta host_local ver="" commit="" info=""
  porta="$(le_compose_env AXON_PORTA 8090)"
  host_local="${AXON_HOST_LOCAL:-127.0.0.1}"
  info="$(curl -fsS --max-time 5 "http://${host_local}:${porta}/api/instance/info" 2>/dev/null || true)"
  if [[ -n "$info" ]]; then
    ver="$(python3 -c 'import json,sys; d=json.loads(sys.argv[1]); print(d.get("version") or "")' "$info" 2>/dev/null || true)"
    commit="$(python3 -c 'import json,sys; d=json.loads(sys.argv[1]); print(d.get("commit") or "")' "$info" 2>/dev/null || true)"
  fi
  if [[ -z "$commit" ]] && command -v docker >/dev/null 2>&1; then
    commit="$(docker image inspect axon:portatil --format '{{range .Config.Env}}{{println .}}{{end}}' 2>/dev/null | sed -n 's/^BACKSPACE_COMMIT=//p' | head -1 || true)"
  fi
  if [[ -z "$ver" && -f "$RAIZ/.versao-atual" ]]; then
    ver="$(tr -dc '0-9.' < "$RAIZ/.versao-atual")"
  fi
  printf '%s\t%s\n' "$ver" "$commit"
}

# ---- backup e restauracao verificados do SQLite (bind-mount OU volume Docker)
# Suporta tanto AXON_DADOS=./data (Linux/WSL) quanto AXON_DADOS=axon-dados (macOS).
eh_caminho_dir() {
  [[ "$1" == /* || "$1" == ./* || "$1" == ../* || -d "$1" ]]
}

verifica_integridade_sqlite() { # caminho_arquivo_db
  local db="$1"
  [[ -s "$db" ]] || return 1
  python3 - "$db" <<'PY'
import sqlite3, sys
con = sqlite3.connect(f'file:{sys.argv[1]}?mode=ro', uri=True)
try:
    res = con.execute('PRAGMA integrity_check;').fetchone()
    if not res or str(res[0]).lower() != 'ok':
        sys.exit(1)
finally:
    con.close()
PY
}

faz_backup_sqlite() { # destino_dir
  local bk="$1" dados
  dados="$(le_compose_env AXON_DADOS "${AXON_DADOS:-./data}")"
  mkdir -p "$bk"

  # Para o container axon antes da copia para garantir flush completo do WAL.
  if command -v docker >/dev/null 2>&1; then
    docker stop axon >/dev/null 2>&1 || true
  fi

  if eh_caminho_dir "$dados"; then
    local src_dir="$dados"
    [[ "$src_dir" == /* ]] || src_dir="$RAIZ/${src_dir#./}"
    if [[ ! -f "$src_dir/backspace.db" ]]; then
      say "Banco SQLite ainda nao criado em $src_dir (instalacao nova); seguindo sem snapshot."
      echo "vazio" > "$bk/.tipo"
      return 0
    fi
    # Usa sqlite3.backup do Python (WAL-safe, atomico) para gerar uma copia limpa sem depender de -wal/-shm.
    python3 - "$src_dir/backspace.db" "$bk/backspace.db" <<'PY'
import sqlite3, sys
src = sqlite3.connect(sys.argv[1])
dst = sqlite3.connect(sys.argv[2])
try:
    src.backup(dst)
finally:
    dst.close()
    src.close()
PY
    verifica_integridade_sqlite "$bk/backspace.db" || { err "backup do SQLite falhou no integrity_check"; return 1; }
    echo "dir:$src_dir" > "$bk/.tipo"
  else
    # Volume nomeado Docker (ex.: macOS `axon-dados`)
    docker run --rm -v "${dados}:/src:ro" -v "${bk}:/dst" --entrypoint sh axon:portatil -c '
      set -e
      if [ ! -f /src/backspace.db ]; then
        echo vazio > /dst/.tipo
        exit 0
      fi
      cp -a /src/backspace.db* /dst/
    ' || { err "falha ao copiar SQLite do volume Docker $dados"; return 1; }
    if [[ "$(cat "$bk/.tipo" 2>/dev/null || true)" == "vazio" ]]; then
      return 0
    fi
    # Consolida WAL em arquivo unico verificado
    if [[ -f "$bk/backspace.db-wal" || -f "$bk/backspace.db-shm" ]]; then
      python3 - "$bk/backspace.db" "$bk/backspace.clean.db" <<'PY'
import sqlite3, sys
src = sqlite3.connect(sys.argv[1])
dst = sqlite3.connect(sys.argv[2])
try:
    src.backup(dst)
finally:
    dst.close()
    src.close()
PY
      mv -f "$bk/backspace.clean.db" "$bk/backspace.db"
      rm -f "$bk/backspace.db-wal" "$bk/backspace.db-shm"
    fi
    verifica_integridade_sqlite "$bk/backspace.db" || { err "backup do SQLite (volume) falhou no integrity_check"; return 1; }
    echo "vol:$dados" > "$bk/.tipo"
  fi
  # Mantem os 5 backups pre-atualizacao mais recentes
  ls -1d "$RAIZ"/backups/antes-de-* 2>/dev/null | sort | head -n -5 | xargs -r rm -rf || true
  return 0
}

restaura_backup_sqlite() { # origem_dir
  local bk="$1" tipo alvo
  [[ -f "$bk/.tipo" ]] || return 0
  tipo="$(cat "$bk/.tipo")"
  [[ "$tipo" == "vazio" ]] && return 0
  [[ -s "$bk/backspace.db" ]] || { err "arquivo de backup ausente em $bk"; return 1; }
  verifica_integridade_sqlite "$bk/backspace.db" || { err "backup corrompido em $bk; recusando sobrescrever"; return 1; }

  if command -v docker >/dev/null 2>&1; then
    docker stop axon >/dev/null 2>&1 || true
  fi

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

registra_resultado() { # estado atual nova detalhe
  local pkg atu
  pkg="$(le_pkg)"
  [[ -n "$pkg" ]] || return 0
  atu="$pkg/atualizacao"
  mkdir -p "$atu" 2>/dev/null || return 0
  {
    printf 'estado=%s\n' "$1"
    printf 'instalada=%s\n' "$2"
    printf 'nova=%s\n' "$3"
    printf 'quando=%s\n' "$(date +%Y-%m-%dT%H:%M:%S%z)"
    printf 'detalhe=%s\n' "$4"
  } > "$atu/resultado.txt.novo" 2>/dev/null && mv -f "$atu/resultado.txt.novo" "$atu/resultado.txt" 2>/dev/null || true
}

# ---- leitura e analise do feed ----------------------------------------------
[[ "$CMD" == "apply" ]] && etapa 1 8 "Consultando manifesto de atualização"
FEED_URL="${FEED_OVERRIDE:-$(le_conf_chave UPDATE_FEED_URL "$DEFAULT_FEED_URL")}"
[[ -n "$FEED_URL" ]] || FEED_URL="$DEFAULT_FEED_URL"

if [[ "$(le_conf_chave AUTO_UPDATE_CHECK sim)" =~ ^(nao|não|false|0|no)$ ]] && [[ "$FORCE" -eq 0 && -z "$FEED_OVERRIDE" ]]; then
  if [[ "$JSON_OUT" -eq 1 ]]; then
    printf '{"estado":"desligado","erro":"AUTO_UPDATE_CHECK=nao no axon.conf"}\n'
  else
    say "Verificacao automatica desligada (AUTO_UPDATE_CHECK=nao no axon.conf)."
  fi
  exit 0
fi

FEED_ORIGIN="$(valida_url_feed "$FEED_URL")" || {
  msg="endereco de atualizacao recusado (precisa ser HTTPS no servidor oficial do Axon): $FEED_URL"
  if [[ "$JSON_OUT" -eq 1 ]]; then
    python3 -c 'import json,sys; print(json.dumps({"estado":"erro","erro":sys.argv[1]}))' "$msg"
  else
    err "$msg"
  fi
  exit 1
}

TMP_FEED="$(mktemp)"
trap 'rm -f "$TMP_FEED"' EXIT

if ! baixa_seguro "$FEED_URL" "$TMP_FEED" "$MAX_FEED_BYTES"; then
  msg="nao consegui consultar o servidor de atualizacoes ($FEED_URL)"
  if [[ "$JSON_OUT" -eq 1 ]]; then
    python3 -c 'import json,sys; print(json.dumps({"estado":"erro","erro":sys.argv[1]}))' "$msg"
  else
    err "$msg"
  fi
  exit 1
fi

IFS=$'\t' read -r CUR_VER CUR_COMMIT < <(versao_e_commit_atuais)

PLAN_JSON="$(python3 - "$TMP_FEED" "$FEED_ORIGIN" "$CUR_VER" "$CUR_COMMIT" "$FORCE" "$ALLOWED_GITHUB_REPO_PREFIX" "$ALLOWED_GITHUB_ASSET_HOSTS" "${AXON_ALLOW_LOOPBACK_FEED:-0}" <<'PY'
import json, posixpath, re, sys, urllib.parse

feed_path, feed_origin, cur_ver, cur_commit, force_s, gh_prefix, asset_hosts_s, allow_lb_s = sys.argv[1:9]
force = force_s == '1'
allow_loopback = allow_lb_s == '1'
SHA256_RE = re.compile(r'^[a-fA-F0-9]{64}$')
SEMVER_RE = re.compile(r'^(\d+)\.(\d+)\.(\d+)$')
ASSET_HOSTS = {h.strip().lower() for h in asset_hosts_s.split(',') if h.strip()}
UO = urllib.parse.urlparse(feed_origin)
OH = (UO.hostname or '').lower()

def gh_path_ok(raw_path):
    if not raw_path or not raw_path.startswith(gh_prefix):
        return False
    low = raw_path.lower()
    if '%2e' in low or '%2f' in low or '%5c' in low or '\\' in raw_path:
        return False
    decoded = urllib.parse.unquote(raw_path)
    decoded2 = urllib.parse.unquote(decoded)
    for cand in (raw_path, decoded, decoded2):
        if '\\' in cand:
            return False
        segs = cand.split('/')
        if '..' in segs or '.' in segs:
            return False
    return posixpath.normpath(decoded).startswith(gh_prefix.rstrip('/') + '/')

def host_allowed(url):
    u = urllib.parse.urlparse(url)
    th = (u.hostname or '').lower()
    if not th or u.username is not None or u.password is not None:
        return False
    if allow_loopback and UO.scheme == 'http' and OH in ('127.0.0.1', 'localhost', '::1'):
        return f'{u.scheme}://{u.netloc}' == feed_origin
    if u.scheme != 'https' or u.port not in (None, 443):
        return False
    if UO.scheme == 'https' and OH == 'github.com':
        if th == 'github.com' and gh_path_ok(u.path):
            return True
        return th in ASSET_HOSTS
    return UO.scheme == 'https' and th == OH and UO.port in (None, 443)

def parse_ver(v):
    m = SEMVER_RE.match((v or '').strip())
    return tuple(int(x) for x in m.groups()) if m else None

def valid_art(obj, max_bytes=2*1024*1024*1024):
    if not isinstance(obj, dict):
        return None
    fn = obj.get('filename')
    url = obj.get('url')
    sz = obj.get('size')
    sha = obj.get('sha256')
    if not isinstance(fn, str) or '/' in fn or '\\' in fn or '..' in fn or not fn:
        return None
    if not isinstance(url, str) or not host_allowed(url):
        return None
    if not isinstance(sz, int) or sz <= 0 or sz > max_bytes:
        return None
    if not isinstance(sha, str) or not SHA256_RE.match(sha):
        return None
    return {'filename': fn, 'url': url, 'size': sz, 'sha256': sha.lower()}

try:
    feed = json.load(open(feed_path, encoding='utf-8'))
except Exception as e:
    print(json.dumps({'estado': 'erro', 'erro': f'manifesto invalido: {e}'}))
    sys.exit(0)

if not isinstance(feed, dict) or feed.get('schemaVersion') != 1:
    print(json.dumps({'estado': 'erro', 'erro': 'schemaVersion nao suportado'}))
    sys.exit(0)

new_ver = str(feed.get('version') or '').strip()
new_commit = re.sub(r'[^A-Za-z0-9]', '', str(feed.get('commit') or ''))[:40]
if not parse_ver(new_ver):
    print(json.dumps({'estado': 'erro', 'erro': 'versao invalida no manifesto'}))
    sys.exit(0)

changelog = [str(x)[:200] for x in (feed.get('changelog') or []) if isinstance(x, str)][:12]
released_at = str(feed.get('releasedAt') or '')

app_upd = feed.get('appUpdate') if isinstance(feed.get('appUpdate'), dict) else None
web_delta = feed.get('webDelta') if isinstance(feed.get('webDelta'), dict) else None

chosen_kind = None
chosen_art = None
if web_delta and cur_commit and cur_commit in [str(c) for c in (web_delta.get('compatibleServerCommits') or [])]:
    art = valid_art(web_delta)
    if art:
        chosen_kind = 'webDelta'
        chosen_art = art

if chosen_art is None and app_upd:
    art = valid_art(app_upd)
    if art:
        chosen_kind = 'fullImage'
        chosen_art = art

scripts_art = valid_art(app_upd.get('scripts')) if app_upd and app_upd.get('scripts') else None
source_art = valid_art(app_upd.get('source')) if app_upd and app_upd.get('source') else None

cur_t = parse_ver(cur_ver)
new_t = parse_ver(new_ver)

estado = 'disponivel'
motivo = ''
if cur_t is not None and new_t is not None:
    if new_t < cur_t and not force:
        estado = 'atualizado'
        motivo = f'versao instalada ({cur_ver}) e mais nova que o feed ({new_ver})'
    elif new_t == cur_t and (not new_commit or cur_commit == new_commit) and not force:
        estado = 'atualizado'
        motivo = f'ja esta na versao {cur_ver}'
elif cur_commit and new_commit and cur_commit == new_commit and not force:
    estado = 'atualizado'
    motivo = f'ja esta na revisao {cur_commit}'

if estado == 'disponivel' and chosen_art is None:
    estado = 'erro'
    motivo = 'manifesto nao traz pacote de atualizacao valido para esta origem'

total_bytes = (chosen_art['size'] if chosen_art else 0) + (scripts_art['size'] if scripts_art else 0) + (source_art['size'] if source_art else 0)

print(json.dumps({
    'estado': estado,
    'motivo': motivo,
    'versaoAtual': cur_ver,
    'commitAtual': cur_commit,
    'versaoNova': new_ver,
    'commitNovo': new_commit,
    'releasedAt': released_at,
    'changelog': changelog,
    'tipo': chosen_kind,
    'tamanhoBytes': total_bytes,
    'artefato': chosen_art,
    'scripts': scripts_art,
    'source': source_art,
}))
PY
)"

ESTADO="$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])["estado"])' "$PLAN_JSON")"

if [[ "$CMD" == "check" ]]; then
  if [[ "$JSON_OUT" -eq 1 ]]; then
    printf '%s\n' "$PLAN_JSON"
  else
    python3 - "$PLAN_JSON" <<'PY'
import json, sys
p = json.loads(sys.argv[1])
if p['estado'] == 'disponivel':
    mb = p['tamanhoBytes'] / (1024*1024)
    print(f"Atualizacao disponivel: {p['versaoAtual'] or '?'} -> {p['versaoNova']} ({p['tipo']}, {mb:.1f} MB)")
    for line in p.get('changelog') or []:
        print(f"  - {line}")
elif p['estado'] == 'atualizado':
    print(f"Axon Servidor ja esta atualizado ({p['versaoAtual'] or p['commitAtual']}).")
else:
    print(f"Erro ao verificar atualizacoes: {p.get('motivo') or p.get('erro')}")
    sys.exit(1)
PY
  fi
  [[ "$ESTADO" == "erro" ]] && exit 1
  exit 0
fi

if [[ "$CMD" != "apply" ]]; then
  err "comando invalido: $CMD (use check ou apply)"
  exit 2
fi

if [[ "$ESTADO" == "erro" ]]; then
  err "$(python3 -c 'import json,sys; d=json.loads(sys.argv[1]); print(d.get("motivo") or d.get("erro"))' "$PLAN_JSON")"
  exit 1
fi

if [[ "$ESTADO" == "atualizado" ]]; then
  say "Axon Servidor ja esta atualizado ($(python3 -c 'import json,sys; d=json.loads(sys.argv[1]); print(d["versaoNova"])' "$PLAN_JSON")). Nada a fazer."
  exit 0
fi

# ---- Trava exclusiva para aplicar -------------------------------------------
if [[ "$LOCK_HELD" != "1" ]]; then
  exec 9>"$RAIZ/.axon-start.lock"
  flock -w 900 9 || { err "outra operacao do Axon esta em andamento"; exit 1; }
fi

# Extrai campos do plano validado
eval "$(python3 - "$PLAN_JSON" <<'PY'
import json, shlex, sys
p = json.loads(sys.argv[1])
def emit(k, v): print(f'{k}={shlex.quote(str(v or ""))}')
emit('NEW_VER', p['versaoNova'])
emit('NEW_COMMIT', p['commitNovo'])
emit('KIND', p['tipo'])
emit('TOTAL_BYTES', p['tamanhoBytes'])
emit('ART_URL', p['artefato']['url'])
emit('ART_FILE', p['artefato']['filename'])
emit('ART_SIZE', p['artefato']['size'])
emit('ART_SHA', p['artefato']['sha256'])
if p.get('scripts'):
    emit('SCR_URL', p['scripts']['url'])
    emit('SCR_FILE', p['scripts']['filename'])
    emit('SCR_SIZE', p['scripts']['size'])
    emit('SCR_SHA', p['scripts']['sha256'])
else:
    emit('SCR_URL', ''); emit('SCR_FILE', ''); emit('SCR_SIZE', '0'); emit('SCR_SHA', '')
if p.get('source'):
    emit('SRC_URL', p['source']['url'])
    emit('SRC_FILE', p['source']['filename'])
    emit('SRC_SIZE', p['source']['size'])
    emit('SRC_SHA', p['source']['sha256'])
else:
    emit('SRC_URL', ''); emit('SRC_FILE', ''); emit('SRC_SIZE', '0'); emit('SRC_SHA', '')
PY
)"

# ---- 2. Espaco livre em disco (minimo 3x pacote + 512 MiB; ou 2 GiB em prod) -
etapa 2 8 "Verificando espaço livre em disco"
MIN_PAD="${AXON_UPDATE_MIN_FREE_BYTES:-536870912}"
NEED_BYTES=$(( TOTAL_BYTES * 3 + MIN_PAD ))
AVAIL_BYTES="$(df -PB1 "$RAIZ" | awk 'NR==2 {print $4}')"
if (( AVAIL_BYTES < NEED_BYTES )); then
  err "espaco livre insuficiente em $RAIZ (disponivel: $((AVAIL_BYTES / 1048576)) MB, necessario: $((NEED_BYTES / 1048576)) MB)"
  exit 1
fi

say "Atualizando Axon Servidor: ${CUR_VER:-?} -> ${NEW_VER} (${KIND}, $((TOTAL_BYTES / 1048576)) MB)..."

# ---- 3. Download + verificacao SHA-256 em staging ---------------------------
etapa 3 8 "Baixando pacote e validando SHA-256"
STAGING="$RAIZ/.update-staging/${NEW_VER}-$$"
mkdir -p "$STAGING"
cleanup_staging() { rm -rf "$STAGING" "$TMP_FEED"; }
trap cleanup_staging EXIT

say "Baixando ${ART_FILE}..."
baixa_seguro "$ART_URL" "$STAGING/$ART_FILE" "$ART_SIZE"
confere_sha256 "$STAGING/$ART_FILE" "$ART_SHA" "$ART_SIZE"
say "SHA-256 conferido (${ART_FILE})"

if [[ -n "$SCR_URL" ]]; then
  say "Baixando ${SCR_FILE}..."
  baixa_seguro "$SCR_URL" "$STAGING/$SCR_FILE" "$SCR_SIZE"
  confere_sha256 "$STAGING/$SCR_FILE" "$SCR_SHA" "$SCR_SIZE"
  say "SHA-256 conferido (${SCR_FILE})"
fi

if [[ -n "$SRC_URL" ]]; then
  say "Baixando codigo-fonte ${SRC_FILE}..."
  baixa_seguro "$SRC_URL" "$STAGING/$SRC_FILE" "$SRC_SIZE"
  confere_sha256 "$STAGING/$SRC_FILE" "$SRC_SHA" "$SRC_SIZE"
fi

if [[ "$DRY_RUN" -eq 1 ]]; then
  say "DRY-RUN concluido com sucesso: manifesto, downloads e SHA-256 validados. Nenhuma alteracao aplicada."
  exit 0
fi

# ---- 4. Backup verificado do SQLite -----------------------------------------
etapa 4 8 "Criando backup verificado do SQLite"
BK_DIR="$RAIZ/backups/antes-de-${NEW_VER}-$(date +%Y%m%d-%H%M%S)"
say "Fazendo backup verificado do banco de dados..."
if ! faz_backup_sqlite "$BK_DIR"; then
  err "backup do banco falhou; abortando sem alterar a imagem."
  docker compose --env-file compose.env up -d --no-deps --pull never axon >/dev/null 2>&1 || true
  registra_resultado falhou "${CUR_VER:-$CUR_COMMIT}" "$NEW_VER" "Falha ao criar backup verificado do banco; nada foi alterado."
  exit 1
fi
say "Backup SQLite verificado em $BK_DIR"

# ---- 5. Snapshot da imagem e scripts atuais para rollback -------------------
etapa 5 8 "Salvando snapshot de rollback"
OLD_IMAGE_ID="$(docker image inspect axon:portatil --format '{{.Id}}' 2>/dev/null || true)"
[[ -n "$OLD_IMAGE_ID" ]] || { err "imagem atual axon:portatil nao encontrada"; exit 1; }
docker tag axon:portatil axon:portatil-anterior

ROLLBACK_SCRIPTS="$RAIZ/.rollback-scripts"
rm -rf "$ROLLBACK_SCRIPTS"
mkdir -p "$ROLLBACK_SCRIPTS/painel"
for f in axon-start.sh axon-update.sh compose.yaml Caddyfile komodo-registrar.sh painel/painel.py painel/index.html; do
  [[ -f "$RAIZ/$f" ]] && cp -a "$RAIZ/$f" "$ROLLBACK_SCRIPTS/$f"
done

rollback_completo() {
  local motivo="$1"
  err "Falha na atualizacao ($motivo). Iniciando rollback automatico..."
  docker stop axon >/dev/null 2>&1 || true
  docker tag axon:portatil-anterior axon:portatil >/dev/null 2>&1 || true
  if ! restaura_backup_sqlite "$BK_DIR"; then
    err "ATENCAO: falha ao restaurar SQLite de $BK_DIR — o backup intacto continua salvo la!"
  else
    say "Banco SQLite restaurado com integridade verificada."
  fi
  for f in axon-start.sh axon-update.sh compose.yaml Caddyfile komodo-registrar.sh painel/painel.py painel/index.html; do
    [[ -f "$ROLLBACK_SCRIPTS/$f" ]] && cp -a "$ROLLBACK_SCRIPTS/$f" "$RAIZ/$f"
  done
  docker compose --env-file compose.env up -d --no-deps --pull never axon >/dev/null 2>&1 || true
  local porta host_local voltou=0 rb_polls="${AXON_UPDATE_ROLLBACK_POLLS:-30}"
  porta="$(le_compose_env AXON_PORTA 8090)"
  host_local="${AXON_HOST_LOCAL:-127.0.0.1}"
  for _ in $(seq 1 "$rb_polls"); do
    if curl -fsS "http://${host_local}:${porta}/api/health" >/dev/null 2>&1; then voltou=1; break; fi
    sleep 2
  done
  printf '%s\n' "${NEW_COMMIT:-$NEW_VER}" > "$RAIZ/.atualizacao-recusada"
  registra_resultado voltou-atras "${CUR_VER:-$CUR_COMMIT}" "$NEW_VER" "Rollback automatico executado ($motivo). Versao anterior restaurada (health=${voltou})."
  if [[ "$voltou" -eq 1 ]]; then
    say "Rollback concluido: versao anterior voltou respondendo HTTP 200."
  else
    err "Rollback aplicado, mas o container anterior demorou a responder."
  fi
  exit 1
}

extrai_tar_seguro() {
  local arq="$1" dest="$2" lista membro
  [[ -f "$arq" && -d "$dest" ]] || return 1
  lista="$(tar -tzf "$arq" 2>/dev/null)" || return 1
  [[ -n "$lista" ]] || return 1
  while IFS= read -r membro; do
    [[ -z "$membro" ]] && continue
    if [[ "$membro" == /* || "$membro" == ".." || "$membro" == ../* || "$membro" == */.. || "$membro" == */../* ]]; then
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

# ---- 6. Aplica nova imagem + scripts + codigo-fonte -------------------------
etapa 6 8 "Aplicando nova imagem e scripts"
painel_antes="$(md5sum "$RAIZ/painel/painel.py" 2>/dev/null | cut -d' ' -f1 || true)"
if [[ "$KIND" == "fullImage" ]]; then
  say "Carregando nova imagem Docker..."
  if command -v pigz >/dev/null 2>&1; then
    pigz -dc "$STAGING/$ART_FILE" | docker load >/dev/null || rollback_completo "docker load falhou"
  else
    gzip -dc "$STAGING/$ART_FILE" | docker load >/dev/null || rollback_completo "docker load falhou"
  fi
else
  say "Montando nova imagem web limpa (rm -rf dist anterior)..."
  mkdir -p "$STAGING/web"
  extrai_tar_seguro "$STAGING/$ART_FILE" "$STAGING/web" || rollback_completo "extracao do pacote web falhou"
  [[ -f "$STAGING/web/dist/index.html" ]] || rollback_completo "pacote web sem dist/index.html"
  # Limpa o dist antigo em um container efemero antes de copiar para nunca deixar chunks orfaos
  cid="$(docker create --entrypoint sh axon:portatil-anterior -c 'rm -rf /app/packages/web/dist && mkdir -p /app/packages/web/dist')" \
    || rollback_completo "docker create falhou"
  if ! docker start -a "$cid" >/dev/null 2>&1 \
    || ! docker cp "$STAGING/web/dist/." "$cid:/app/packages/web/dist/" \
    || ! docker commit \
      --change 'ENTRYPOINT ["docker-entrypoint.sh"]' \
      --change 'CMD ["node", "--import", "tsx/esm", "src/index.ts"]' \
      --change "ENV BACKSPACE_COMMIT=${NEW_COMMIT}" \
      "$cid" axon:portatil >/dev/null; then
    docker rm -f "$cid" >/dev/null 2>&1 || true
    rollback_completo "montagem da imagem web falhou"
  fi
  docker rm -f "$cid" >/dev/null 2>&1 || true
fi

if [[ -n "$SCR_URL" ]]; then
  mkdir -p "$STAGING/scripts"
  extrai_tar_seguro "$STAGING/$SCR_FILE" "$STAGING/scripts" || rollback_completo "extracao de scripts falhou"
  pkg="$(le_pkg)"
  for f in axon-start.sh axon-update.sh compose.yaml Caddyfile komodo-registrar.sh painel/painel.py painel/index.html; do
    if [[ -f "$STAGING/scripts/$f" ]]; then
      mkdir -p "$(dirname "$RAIZ/$f")"
      tr -d '\r' < "$STAGING/scripts/$f" > "$RAIZ/$f.novo" && mv -f "$RAIZ/$f.novo" "$RAIZ/$f"
      if [[ -n "$pkg" && -d "$pkg/scripts/servidor" ]]; then
        mkdir -p "$(dirname "$pkg/scripts/servidor/$f")"
        cp -f "$RAIZ/$f" "$pkg/scripts/servidor/$f" 2>/dev/null || true
      fi
    fi
  done
  chmod 755 "$RAIZ"/*.sh
  # Launcher Windows pendente (aplicado com seguranca pelo Axon.ps1 no lado Windows)
  if [[ -n "$pkg" && -d "$STAGING/scripts/windows" ]]; then
    mkdir -p "$pkg/atualizacao/windows-pendente"
    cp -a "$STAGING/scripts/windows/." "$pkg/atualizacao/windows-pendente/" 2>/dev/null || true
  fi
fi

if [[ -n "$SRC_URL" ]]; then
  mkdir -p "$RAIZ/codigo-fonte"
  cp -f "$STAGING/$SRC_FILE" "$RAIZ/codigo-fonte/axon-portatil-codigo-fonte.tar.gz"
fi

# ---- 7. Recria o container `axon` e executa healthcheck rigoroso ------------
etapa 7 8 "Subindo nova versão e validando saúde"
say "Subindo nova versao do Axon e validando saude..."
# Garante dono UID 1000:1000 nos dados (necessario com user: 1000:1000 + cap_drop ALL no compose.yaml)
dados_alvo="$(le_compose_env AXON_DADOS "${AXON_DADOS:-./data}")"
if eh_caminho_dir "$dados_alvo"; then
  src_dados="$dados_alvo"
  [[ "$src_dados" == /* ]] || src_dados="$RAIZ/${src_dados#./}"
  mkdir -p "$src_dados/uploads" 2>/dev/null || true
  chown -R 1000:1000 "$src_dados" 2>/dev/null || true
elif command -v docker >/dev/null 2>&1; then
  docker run --rm -u 0:0 -v "${dados_alvo}:/d" --entrypoint sh axon:portatil -c 'mkdir -p /d/uploads && chown -R 1000:1000 /d' >/dev/null 2>&1 || true
fi
if ! docker compose --env-file compose.env up -d --no-deps --pull never axon >/dev/null 2>&1; then
  rollback_completo "docker compose up falhou"
fi

PORTA="$(le_compose_env AXON_PORTA 8090)"
HOST_LOCAL="${AXON_HOST_LOCAL:-127.0.0.1}"
HEALTH_OK=0
DEADLINE=$(( $(date +%s) + HEALTH_WAIT_SEC ))

while (( $(date +%s) < DEADLINE )); do
  if curl -fsS --max-time 4 "http://${HOST_LOCAL}:${PORTA}/api/health" >/dev/null 2>&1; then
    info="$(curl -fsS --max-time 4 "http://${HOST_LOCAL}:${PORTA}/api/instance/info" 2>/dev/null || true)"
    got_ver="$(python3 -c 'import json,sys; d=json.loads(sys.argv[1]); print(d.get("version") or "")' "$info" 2>/dev/null || true)"
    got_commit="$(python3 -c 'import json,sys; d=json.loads(sys.argv[1]); print(d.get("commit") or "")' "$info" 2>/dev/null || true)"
    if [[ "$got_ver" == "$NEW_VER" && ( -z "$NEW_COMMIT" || "$got_commit" == "$NEW_COMMIT" ) ]]; then
      HEALTH_OK=1
      break
    fi
  fi
  sleep 2
done

if [[ "$HEALTH_OK" -ne 1 ]]; then
  rollback_completo "healthcheck/versao nao confirmou ${NEW_VER} (${NEW_COMMIT}) em ${HEALTH_WAIT_SEC}s"
fi

# Estabilidade extra: garante que nao entrou em crash-loop logo apos responder
sleep "${AXON_UPDATE_STABILITY_WAIT:-5}"
estado_c="$(docker inspect -f '{{.State.Running}}' axon 2>/dev/null || true)"
if [[ "$estado_c" != "true" ]] || ! curl -fsS --max-time 4 "http://${HOST_LOCAL}:${PORTA}/api/health" >/dev/null 2>&1; then
  rollback_completo "container axon caiu logo apos iniciar"
fi

# ---- 8. Sucesso! ------------------------------------------------------------
etapa 8 8 "Finalizando atualização"
printf '%s\n' "$NEW_VER" > "$RAIZ/.versao-atual"
rm -f "$RAIZ/.atualizacao-recusada"
rm -rf "$ROLLBACK_SCRIPTS"
registra_resultado atualizada "${CUR_VER:-$CUR_COMMIT}" "$NEW_VER" "Atualizado com sucesso para ${NEW_VER} (${NEW_COMMIT}); backup do banco guardado em ${BK_DIR}."
painel_depois="$(md5sum "$RAIZ/painel/painel.py" 2>/dev/null | cut -d' ' -f1 || true)"
if [[ -n "$painel_depois" && "$painel_antes" != "$painel_depois" && "${AXON_UPDATE_SKIP_PAINEL_RESTART:-0}" != "1" ]]; then
  say "Painel admin atualizado; agendando reinicio automatico em 2s..."
  setsid sh -c 'sleep 2; if [ -d /run/systemd/system ]; then systemctl restart axon-painel.service >/dev/null 2>&1 || true; else python3 -c "$1" >/dev/null 2>&1 || true; fi' _ '
import os, signal
for p in os.listdir("/proc"):
    if not p.isdigit():
        continue
    pid = int(p)
    if pid <= 1 or pid == os.getpid():
        continue
    try:
        args = open(f"/proc/{pid}/cmdline", "rb").read().split(b"\0")
    except OSError:
        continue
    if args and b"python" in os.path.basename(args[0]).lower() and any(a.endswith(b"/painel/painel.py") for a in args[1:]):
        try:
            os.kill(pid, signal.SIGTERM)
        except OSError:
            pass
' </dev/null >/dev/null 2>&1 9>&- &
fi
say "Axon Servidor atualizado com sucesso para ${NEW_VER} (${NEW_COMMIT})!"
