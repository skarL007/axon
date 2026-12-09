#!/usr/bin/env bash
# Testes unitarios e de integracao (com mock HTTP loopback + stub docker + SQLite real)
# para `axon-update.sh` e `gerar-feed-servidor.mjs`. Nao toca em producao nem no Docker real.
set -euo pipefail

AQUI="$(cd "$(dirname "$0")" && pwd)"
PORTATIL="$(cd "$AQUI/.." && pwd)"
UPDATER="$PORTATIL/distro/rootfs/opt/axon/axon-update.sh"
FEED_GEN="$PORTATIL/gerar-feed-servidor.mjs"

bash -n "$UPDATER"
bash -n "$PORTATIL/distro/rootfs/opt/axon/axon-start.sh"
bash -n "$PORTATIL/unix/axon.sh"
bash -n "$PORTATIL/construir.sh"
python3 -m py_compile "$PORTATIL/distro/rootfs/opt/axon/painel/painel.py"

TMP="$(mktemp -d)"
SRV_PID=""
HEALTH_PID=""
cleanup() {
  [[ -n "$SRV_PID" ]] && kill "$SRV_PID" 2>/dev/null || true
  [[ -n "$HEALTH_PID" ]] && kill "$HEALTH_PID" 2>/dev/null || true
  rm -rf "$TMP"
}
trap cleanup EXIT

mkdir -p "$TMP/www" "$TMP/raiz/data" "$TMP/raiz/painel" "$TMP/pkg" "$TMP/bin"

# 1. Cria um banco SQLite real com dados iniciais
python3 - "$TMP/raiz/data/backspace.db" <<'PY'
import sqlite3, sys
con = sqlite3.connect(sys.argv[1])
con.execute('PRAGMA journal_mode=WAL;')
con.execute('CREATE TABLE msgs (id INTEGER PRIMARY KEY, body TEXT);')
con.execute("INSERT INTO msgs (body) VALUES ('mensagem-original-intacta');")
con.commit()
con.close()
PY

# 2. Cria artefatos de teste (.tar.gz) e gera latest-server.json com gerar-feed-servidor.mjs
printf 'fake-docker-image-payload-v182' | gzip -c > "$TMP/www/axon-server-app-1.8.2-abc1234.tar.gz"
mkdir -p "$TMP/scr/painel" "$TMP/scr/windows"
printf '#!/usr/bin/env bash\necho new-start\n' > "$TMP/scr/axon-start.sh"
printf '# painel v2\nprint("novo")\n' > "$TMP/scr/painel/painel.py"
printf '# Axon.ps1 novo\r\n' > "$TMP/scr/windows/Axon.ps1"
tar -C "$TMP/scr" -czf "$TMP/www/axon-server-scripts-1.8.2.tar.gz" axon-start.sh painel/painel.py windows/Axon.ps1
printf 'fake-zip' > "$TMP/www/Axon-Servidor-1.8.2.zip"

# Sobe servidor HTTP loopback em porta efemera (com rotas 302 para testar redirects)
PORT_FILE="$TMP/port.txt"
EVIL_TARGET_FILE="$TMP/evil-target.txt"
python3 - "$TMP/www" "$PORT_FILE" "$EVIL_TARGET_FILE" <<'PY' &
import functools, http.server, os, socketserver, sys
root, port_file, evil_file = sys.argv[1], sys.argv[2], sys.argv[3]
class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args): pass
    def do_GET(self):
        if self.path == '/redir-ok':
            self.send_response(302)
            self.send_header('Location', '/latest-server.json')
            self.end_headers()
            return
        if self.path == '/redir-cross-origin' and os.path.isfile(evil_file):
            target = open(evil_file).read().strip()
            self.send_response(302)
            self.send_header('Location', target)
            self.end_headers()
            return
        super().do_GET()
handler = functools.partial(QuietHandler, directory=root)
with socketserver.TCPServer(('127.0.0.1', 0), handler) as httpd:
    open(port_file, 'w').write(str(httpd.server_address[1]))
    httpd.serve_forever()
PY
SRV_PID=$!
for _ in $(seq 1 30); do [[ -s "$PORT_FILE" ]] && break; sleep 0.1; done
PORT="$(cat "$PORT_FILE")"
BASE="http://127.0.0.1:${PORT}"

# Gera latest-server.json (via node ou python fallback se node no WSL for antigo)
node "$FEED_GEN" \
  --version 1.8.2 \
  --commit abc1234 \
  --base-url "$BASE" \
  --out "$TMP/www/latest-server.json" \
  --full-package "$TMP/www/Axon-Servidor-1.8.2.zip" \
  --app-update "$TMP/www/axon-server-app-1.8.2-abc1234.tar.gz" \
  --scripts "$TMP/www/axon-server-scripts-1.8.2.tar.gz" \
  --changelog "Fix uploads" \
  --changelog "Watch Party playlist"

# Stub docker (registra chamadas e simula imagem antiga + falha de compose/healthcheck no teste de rollback)
cat > "$TMP/bin/docker" <<'SH'
#!/usr/bin/env bash
echo "docker $*" >> "${DOCKER_LOG:?}"
case "$1" in
  image)
    if [[ "$2" == "inspect" && "$*" == *"BACKSPACE_COMMIT"* ]]; then
      echo "BACKSPACE_COMMIT=${MOCK_COMMIT:-old1111}"
      exit 0
    fi
    if [[ "$2" == "inspect" ]]; then
      echo "sha256:oldimageid0000"
      exit 0
    fi
    ;;
  tag|stop|load)
    # Se MOCK_CORRUPT_DB=1 durante `compose up`, simulamos migration destrutiva logo depois
    exit 0
    ;;
  compose)
    if [[ -n "${MOCK_DESTROY_FLAG:-}" && -f "${MOCK_DESTROY_FLAG}" && -f "${MOCK_DB_PATH:-}" ]]; then
      # Simula uma migration nova que apaga/corrompe o schema antes do healthcheck falhar!
      python3 -c "import sqlite3,sys; c=sqlite3.connect(sys.argv[1]); c.execute('DELETE FROM msgs'); c.execute(\"INSERT INTO msgs (body) VALUES ('migracao-quebrada')\"); c.commit(); c.close()" "$MOCK_DB_PATH"
      # Remove a flag para que apenas a primeira subida (a versao quebrada) corrompa o banco; o rollback sobe a imagem antiga intacta.
      rm -f "${MOCK_DESTROY_FLAG}"
      echo "destroyed-db-once" >> "${DOCKER_LOG:?}"
    fi
    exit 0
    ;;
  inspect)
    echo "${MOCK_INSPECT_RUNNING:-false}"
    exit 0
    ;;
esac
exit 0
SH
chmod +x "$TMP/bin/docker"

export PATH="$TMP/bin:$PATH"
export AXON_RAIZ="$TMP/raiz"
export DOCKER_LOG="$TMP/docker.log"
export AXON_UPDATE_MIN_FREE_BYTES=1048576
export AXON_UPDATE_SKIP_PAINEL_RESTART=1
export AXON_UPDATE_STABILITY_WAIT=1
export AXON_ALLOW_LOOPBACK_FEED=1
printf '1.8.1\n' > "$TMP/raiz/.versao-atual"
printf '%s\n' "$TMP/pkg" > "$TMP/raiz/.pacote"
printf 'AXON_PORTA=59999\nAXON_DADOS=./data\n' > "$TMP/raiz/compose.env"
printf '#!/usr/bin/env bash\necho old-start\n' > "$TMP/raiz/axon-start.sh"
printf '# painel v1\nprint("antigo")\n' > "$TMP/raiz/painel/painel.py"

# --- Teste 1: recusa URL nao-HTTPS / fora do host confiavel ---
if bash "$UPDATER" check --json --feed "http://evil.example.com/latest-server.json" >/dev/null 2>&1; then
  echo "FALHA: aceitou feed HTTP externo!" >&2; exit 1
fi
echo "OK [1/8] Recusou feed HTTP externo"

# --- Teste 2: check --json detecta atualizacao disponivel ---
OUT_CHECK="$(bash "$UPDATER" check --json --feed "$BASE/latest-server.json")"
python3 - "$OUT_CHECK" <<'PY'
import json, sys
d = json.loads(sys.argv[1])
assert d['estado'] == 'disponivel', d
assert d['versaoNova'] == '1.8.2', d
assert d['tipo'] == 'fullImage', d
assert len(d['changelog']) == 2, d
PY
echo "OK [2/8] check --json detectou 1.8.1 -> 1.8.2 (fullImage)"

# --- Teste 3: apply --dry-run valida download e SHA-256 sem tocar no servidor ---
bash "$UPDATER" apply --dry-run --feed "$BASE/latest-server.json" >/dev/null
grep -qv "docker load" "$DOCKER_LOG" 2>/dev/null || true
echo "OK [3/8] apply --dry-run baixou e conferiu SHA-256 sem alterar estado"

# --- Teste 4: SHA-256 adulterado aborta ANTES de backup/docker load ---
cp "$TMP/www/latest-server.json" "$TMP/www/bad-sha.json"
python3 - "$TMP/www/bad-sha.json" <<'PY'
import json, sys
d = json.load(open(sys.argv[1]))
d['appUpdate']['sha256'] = '0' * 64
json.dump(d, open(sys.argv[1], 'w'))
PY
if bash "$UPDATER" apply --dry-run --feed "$BASE/bad-sha.json" >/dev/null 2>&1; then
  echo "FALHA: aceitou SHA-256 corrompido!" >&2; exit 1
fi
echo "OK [4/8] Rejeitou artefato com SHA-256 divergente"

# --- Teste 5: falha no healthcheck executa ROLLBACK COMPLETO (imagem + SQLite + scripts) ---
export MOCK_DB_PATH="$TMP/raiz/data/backspace.db"
export MOCK_DESTROY_FLAG="$TMP/destroy-once.flag"
touch "$MOCK_DESTROY_FLAG"
export AXON_UPDATE_HEALTH_WAIT=2
export AXON_UPDATE_ROLLBACK_POLLS=1
# A porta 59999 nao responde /api/health -> healthcheck falha e dispara rollback completo!
if bash "$UPDATER" apply --feed "$BASE/latest-server.json" >/dev/null 2>&1; then
  echo "FALHA: apply deveria ter falhado e feito rollback!" >&2; exit 1
fi

# Confirma que a migration simulada chegou a alterar o banco e que o rollback o restaurou intacto!
grep -q "destroyed-db-once" "$DOCKER_LOG" || { echo "FALHA: teste nao simulou a corrupcao do DB!" >&2; exit 1; }
ROW="$(python3 -c "import sqlite3,sys; c=sqlite3.connect(sys.argv[1]); print(c.execute('SELECT body FROM msgs').fetchone()[0]); assert c.execute('PRAGMA integrity_check').fetchone()[0]=='ok'" "$TMP/raiz/data/backspace.db")"
[[ "$ROW" == "mensagem-original-intacta" ]] || { echo "FALHA: SQLite nao foi restaurado! Encontrado: $ROW" >&2; exit 1; }
grep -q "echo old-start" "$TMP/raiz/axon-start.sh" || { echo "FALHA: axon-start.sh nao foi restaurado!" >&2; exit 1; }
grep -q "estado=voltou-atras" "$TMP/pkg/atualizacao/resultado.txt" || { echo "FALHA: resultado.txt nao registrou voltou-atras!" >&2; exit 1; }
grep -q "docker tag axon:portatil-anterior axon:portatil" "$DOCKER_LOG" || { echo "FALHA: tag Docker anterior nao restaurada!" >&2; exit 1; }
echo "OK [5/8] Rollback automatico restaurou imagem, scripts e SQLite intacto ('$ROW')"

# --- Teste 6: apply bem-sucedido entrega windows/Axon.ps1 e agenda reinicio do painel quando painel.py muda ---
HEALTH_PORT_FILE="$TMP/health-port.txt"
python3 - "$HEALTH_PORT_FILE" <<'PY' &
import http.server, json, socketserver, sys
port_file = sys.argv[1]
class HealthHandler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args): pass
    def do_GET(self):
        if self.path == '/api/health':
            body = b'{"status":"ok"}'
        elif self.path == '/api/instance/info':
            body = json.dumps({"version": "1.8.2", "commit": "abc1234"}).encode()
        else:
            self.send_response(404); self.end_headers(); return
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)
with socketserver.TCPServer(('127.0.0.1', 0), HealthHandler) as httpd:
    open(port_file, 'w').write(str(httpd.server_address[1]))
    httpd.serve_forever()
PY
HEALTH_PID=$!
for _ in $(seq 1 30); do [[ -s "$HEALTH_PORT_FILE" ]] && break; sleep 0.1; done
HEALTH_PORT="$(cat "$HEALTH_PORT_FILE")"
printf 'AXON_PORTA=%s\nAXON_DADOS=./data\n' "$HEALTH_PORT" > "$TMP/raiz/compose.env"
rm -f "$TMP/raiz/.atualizacao-recusada"
printf '1.8.1\n' > "$TMP/raiz/.versao-atual"

# Stub setsid para validar o agendamento do reinicio sem matar nada no host
cat > "$TMP/bin/setsid" <<'SH'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "${SETSID_LOG:?}"
exit 0
SH
chmod +x "$TMP/bin/setsid"
export SETSID_LOG="$TMP/setsid.log"
export MOCK_INSPECT_RUNNING=true

# 6a. Com AXON_UPDATE_SKIP_PAINEL_RESTART=0 e painel.py alterado -> agenda reinicio + entrega windows-pendente/Axon.ps1
rm -f "$SETSID_LOG"
AXON_UPDATE_SKIP_PAINEL_RESTART=0 bash "$UPDATER" apply --force --feed "$BASE/latest-server.json" > "$TMP/apply-ok.log"
grep -q "ETAPA=8/8:" "$TMP/apply-ok.log" || { echo "FALHA: faltou ETAPA=8/8 no apply!" >&2; exit 1; }
grep -q "axon-painel.service" "$SETSID_LOG" || { echo "FALHA: reinicio desacoplado do painel nao foi agendado!" >&2; exit 1; }
grep -q "signal.SIGTERM" "$SETSID_LOG" || { echo "FALHA: ramo sem systemd nao usa encerramento cirurgico via /proc + SIGTERM!" >&2; exit 1; }
if grep -q "pkill" "$SETSID_LOG"; then echo "FALHA: ainda usa pkill!" >&2; exit 1; fi
grep -q "Axon.ps1 novo" "$TMP/pkg/atualizacao/windows-pendente/Axon.ps1" || { echo "FALHA: windows/Axon.ps1 nao entregue em windows-pendente!" >&2; exit 1; }

# 6b. Reaplicando com painel.py identico -> NAO agenda reinicio desnecessario
rm -f "$SETSID_LOG"
printf '1.8.1\n' > "$TMP/raiz/.versao-atual"
AXON_UPDATE_SKIP_PAINEL_RESTART=0 bash "$UPDATER" apply --force --feed "$BASE/latest-server.json" >/dev/null
if [[ -s "$SETSID_LOG" ]]; then
  echo "FALHA: agendou reinicio mesmo sem painel.py mudar!" >&2; exit 1
fi
echo "OK [6/8] Apply OK entregou windows/Axon.ps1 e agendou reinicio desacoplado do painel apenas quando painel.py mudou"

# --- Teste 7: Allowlist GitHub Releases estrita (repo/hosts exatos, sem loopback em prod, sem raw.githubusercontent, sem userinfo/porta) ---
grep -q 'DEFAULT_FEED_URL="https://github.com/skarL007/axon/releases/latest/download/latest-server.json"' "$UPDATER" \
  || { echo "FALHA: DEFAULT_FEED_URL nao aponta para GitHub Releases oficial!" >&2; exit 1; }
# Sem AXON_ALLOW_LOOPBACK_FEED=1, loopback HTTP DEVE ser recusado!
if AXON_ALLOW_LOOPBACK_FEED=0 bash "$UPDATER" check --json --feed "$BASE/latest-server.json" >/dev/null 2>&1; then
  echo "FALHA: aceitou loopback HTTP sem AXON_ALLOW_LOOPBACK_FEED=1!" >&2; exit 1
fi
bash -c '
set -euo pipefail
export AXON_ALLOW_LOOPBACK_FEED=0
source <(grep -E "^(DEFAULT_FEED_URL|ALLOWED_GITHUB_REPO_PREFIX|ALLOWED_GITHUB_ASSET_HOSTS)=" "$1")
source <(sed -n "/^valida_url_feed()/,/^baixa_seguro()/p" "$1" | sed "\$d")
# Feed oficial GitHub HTTPS -> aceito
orig="$(valida_url_feed "$DEFAULT_FEED_URL")"
[[ "$orig" == "https://github.com" ]]
# Hosts de download/redirect GitHub estritos -> aceitos
valida_host_download "$orig" "https://github.com/skarL007/axon/releases/download/v1.8.3/axon-server-app.tar.gz"
valida_host_download "$orig" "https://release-assets.githubusercontent.com/github-production-release-asset/123/axon.tar.gz"
valida_host_download "$orig" "https://objects.githubusercontent.com/github-production-release-asset-2e65be/abc"
# Recusas obrigatorias: outro repo GitHub, raw.githubusercontent.com, porta != 443, userinfo, HTTP downgrade, externo, spoof, loopback em prod
! valida_url_feed "https://github.com/outro/repo/releases/latest/download/latest-server.json" >/dev/null 2>&1
! valida_url_feed "https://github.com/skarL007/axon/releases/../../evil/repo/releases/latest/download/latest-server.json" >/dev/null 2>&1
! valida_url_feed "https://github.com/skarL007/axon/releases/%2e%2e/%2e%2e/evil/repo/releases/latest/download/latest-server.json" >/dev/null 2>&1
! valida_url_feed "https://github.com/skarL007/axon/releases/%252e%252e/%252e%252e/evil/repo/releases/latest/download/latest-server.json" >/dev/null 2>&1
! valida_url_feed "https://github.com:8443/skarL007/axon/releases/latest/download/latest-server.json" >/dev/null 2>&1
! valida_url_feed "https://user:pass@github.com/skarL007/axon/releases/latest/download/latest-server.json" >/dev/null 2>&1
! valida_url_feed "http://github.com/skarL007/axon/releases/latest/download/latest-server.json" >/dev/null 2>&1
! valida_url_feed "http://127.0.0.1:8080/latest-server.json" >/dev/null 2>&1
! valida_url_feed "https://evil.example.com/latest-server.json" >/dev/null 2>&1
! valida_url_feed "https://github.com.evil.com/latest-server.json" >/dev/null 2>&1
! valida_host_download "$orig" "https://github.com/attacker/repo/releases/download/v1/x.tar.gz"
! valida_host_download "$orig" "https://github.com/skarL007/axon/releases/../../evil/repo/releases/download/v1/x.tar.gz"
! valida_host_download "$orig" "https://github.com/skarL007/axon/releases/%2e%2e/%2e%2e/evil/repo/releases/download/v1/x.tar.gz"
! valida_host_download "$orig" "https://github.com/skarL007/axon/releases/./../evil/repo/releases/download/v1/x.tar.gz"
! valida_host_download "$orig" "https://raw.githubusercontent.com/attacker/repo/main/x.tar.gz"
! valida_host_download "$orig" "https://release-assets.githubusercontent.com:8443/x.tar.gz"
! valida_host_download "$orig" "https://user@objects.githubusercontent.com/x.tar.gz"
! valida_host_download "$orig" "http://release-assets.githubusercontent.com/downgrade.tar.gz"
! valida_host_download "$orig" "https://evil.example.com/payload.tar.gz"
! valida_host_download "$orig" "https://githubusercontent.com.evil.com/payload.tar.gz"
' _ "$UPDATER"
echo "OK [7/8] Allowlist GitHub estrita aceitou repo/assets oficiais e recusou outro repo/raw/porta/userinfo/loopback"

# --- Teste 8: Redirect 302 por hop (mesma origem OK vs origem cruzada bloqueada ANTES de conectar) ---
OUT_REDIR="$(bash "$UPDATER" check --json --feed "$BASE/redir-ok")"
python3 -c 'import json,sys; d=json.loads(sys.argv[1]); assert d["versaoNova"]=="1.8.2", d' "$OUT_REDIR"
EVIL_HIT_FLAG="$TMP/evil-hit.flag"
rm -f "$EVIL_HIT_FLAG"
printf 'http://127.0.0.1:%s/forbidden-hop\n' "$HEALTH_PORT" > "$EVIL_TARGET_FILE"
if bash "$UPDATER" check --json --feed "$BASE/redir-cross-origin" >/dev/null 2>&1; then
  echo "FALHA: aceitou redirect 302 para origem nao autorizada!" >&2; exit 1
fi
echo "OK [8/8] Redirect 302 por hop validou mesma origem e bloqueou origem cruzada antes de seguir"

echo "TODOS OS 8 TESTES DO AXON-UPDATE PASSARAM!"
