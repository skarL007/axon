#!/usr/bin/env bash
# Cadastra a stack do Axon (/opt/axon/compose.yaml) no Komodo local, para ver
# e controlar os containers pelo painel. Chamado uma vez por axon-start.sh.
#   KOMODO_ADMIN_SENHA=... komodo-registrar.sh <porta-komodo>
# API do Komodo v2: login em /auth/login/LoginLocalUser, o resto em
# /read e /write com {"type": ..., "params": ...}.
set -euo pipefail
PORTA="$1"
SENHA="${KOMODO_ADMIN_SENHA:-${2:-}}"
[[ -n "$SENHA" ]] || { echo "KOMODO_ADMIN_SENHA ausente" >&2; exit 2; }
API="http://127.0.0.1:$PORTA"

for _ in $(seq 1 60); do curl -fsS "$API/version" >/dev/null 2>&1 && break; sleep 2; done

JWT=""
post_stdin() {
  if [[ -n "$JWT" ]]; then
    [[ "$JWT" =~ ^[A-Za-z0-9._-]+$ ]] || { echo "token JWT invalido" >&2; return 1; }
    curl -fsS -X POST "$API/$1" \
      -H 'Content-Type: application/json' \
      -K <(printf 'header = "Authorization: %s"\n' "$JWT") \
      --data-binary @-
  else
    curl -fsS -X POST "$API/$1" \
      -H 'Content-Type: application/json' \
      --data-binary @-
  fi
}

resp=""
for _ in $(seq 1 30); do
  resp="$(KOMODO_P="$SENHA" python3 -c 'import json,os; print(json.dumps({"username":"admin","password":os.environ["KOMODO_P"]}))' \
    | post_stdin auth/login/LoginLocalUser 2>/dev/null || true)"
  JWT="$(printf '%s' "$resp" | python3 -c 'import json,sys
try: print(json.load(sys.stdin).get("jwt",""))
except Exception: pass')"
  [[ -n "$JWT" ]] && break
  sleep 2
done
[[ -n "$JWT" ]] || { echo "login no Komodo falhou" >&2; exit 1; }

# O servidor local aparece sozinho (KOMODO_FIRST_SERVER_NAME); pega o id dele.
SERVER_ID=""
for _ in $(seq 1 30); do
  SERVER_ID="$(printf '%s' '{"type":"ListServers","params":{}}' | post_stdin read \
    | grep -o '"id":"[^"]*","type":"Server","name":"axon-portatil"' | sed 's/"id":"\([^"]*\)".*/\1/' || true)"
  [[ -n "$SERVER_ID" ]] && break
  sleep 2
done
[[ -n "$SERVER_ID" ]] || { echo "servidor axon-portatil nao apareceu no Komodo" >&2; exit 1; }

if printf '%s' '{"type":"ListStacks","params":{}}' | post_stdin read | grep -q '"name":"axon"'; then
  echo "stack ja existe"; exit 0
fi

KOMODO_SID="$SERVER_ID" python3 -c 'import json,os
print(json.dumps({
  "type": "CreateStack",
  "params": {
    "name": "axon",
    "config": {
      "server_id": os.environ["KOMODO_SID"],
      "files_on_host": True,
      "run_directory": "/opt/axon",
      "file_paths": ["compose.yaml"],
      "additional_env_files": ["compose.env"],
      "project_name": "axon",
      "auto_pull": False,
    },
  },
}))' | post_stdin write
echo
