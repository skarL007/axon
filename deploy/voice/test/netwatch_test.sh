#!/usr/bin/env bash
# Testes das partes puras do netwatch (sem docker, sem rede, sem root).
# Uso: bash deploy/voice/test/netwatch_test.sh
set -uo pipefail

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

export NETWATCH_LIB=1 STATE_DIR="$TMP/state"
# shellcheck source=../netwatch.sh
. "$HERE/../netwatch.sh"

fails=0
check() {
  local name=$1 got=$2 want=$3
  if [ "$got" = "$want" ]; then
    printf 'ok   %s\n' "$name"
  else
    printf 'FAIL %s\n     got:  %q\n     want: %q\n' "$name" "$got" "$want"
    fails=$((fails + 1))
  fi
}

# 1. `rtc.ips.includes` vem antes de `interfaces`: não pode ser lido nem trocado.
YAML="$TMP/block.yaml"
cat > "$YAML" <<'EOF'
port: 7880
rtc:
  ips:
    includes:
      - 192.168.0.0/16
  # comentario que deve sobreviver
  interfaces:
    includes:
      - eth0

  stun_servers:
    - stun.cloudflare.com:3478
keys:
  devkey: 'devsecret'
EOF
chmod 600 "$YAML"
check "get ignora rtc.ips.includes" "$(current_include)" "eth0"
rewrite_include eth1
check "set troca so interfaces.includes" "$(current_include)" "eth1"
check "ips.includes preservado" "$(grep -c '192.168.0.0/16' "$YAML")" "1"
check "comentario preservado" "$(grep -c 'comentario que deve sobreviver' "$YAML")" "1"
check "linha em branco preservada" "$(sed -n '10p' "$YAML")" ""
check "stun_servers preservado" "$(grep -c 'stun.cloudflare.com' "$YAML")" "1"
check "modo 0600 preservado" "$(stat -c '%a' "$YAML")" "600"
check "item com o mesmo recuo" "$(grep -n '^      - eth1$' "$YAML" | cut -d: -f1)" "9"

# 2. Forma em fluxo: includes: [eth0, eth2]
YAML="$TMP/flow.yaml"
printf 'rtc:\n  interfaces:\n    includes: [eth0, eth2]\nkeys:\n  k: s\n' > "$YAML"
check "get em fluxo" "$(current_include)" "eth0"
rewrite_include eth1
check "set em fluxo" "$(sed -n '3p' "$YAML")" "    includes: [eth1]"

# 3. CRLF continua CRLF.
YAML="$TMP/crlf.yaml"
printf 'rtc:\r\n  interfaces:\r\n    includes:\r\n      - eth0\r\nkeys:\r\n  k: s\r\n' > "$YAML"
rewrite_include eth1
check "CRLF preservado" "$(grep -c $'\r$' "$YAML")" "6"
check "get depois de CRLF" "$(current_include | tr -d '\r')" "eth1"

# 4. Sem bloco interfaces: get rc 1, set rc 3, arquivo intacto.
YAML="$TMP/none.yaml"
printf 'rtc:\n  ips:\n    includes:\n      - 10.0.0.0/8\n' > "$YAML"
before=$(cat "$YAML")
current_include >/dev/null; check "get sem interfaces rc" "$?" "1"
rewrite_include eth1; check "set sem interfaces rc" "$?" "3"
check "arquivo sem interfaces intacto" "$(cat "$YAML")" "$before"

# 5. Credenciais: chave/segredo com aspas e export para o lk.
YAML="$TMP/block.yaml"
unset LIVEKIT_API_KEY LIVEKIT_API_SECRET
read_keys
check "read_keys chave" "$KEY" "devkey"
check "read_keys segredo sem aspas" "$SECRET" "devsecret"
check "segredo exportado por env" "${LIVEKIT_API_SECRET:-}" "devsecret"

# 6. Sala ativa: ignora a sala do próprio teste e salas vazias.
LK_JSON=''
lk() { printf '%s' "$LK_JSON"; }
LK_JSON='[{"name":"netwatch-1","num_participants":2}]'
active_rooms_gt0; check "sala do teste ICE nao conta" "$?" "1"
LK_JSON='{"rooms":[{"name":"geral","num_participants":0}]}'
active_rooms_gt0; check "sala vazia nao conta" "$?" "1"
LK_JSON='[{"name":"geral","numParticipants":1}]'
active_rooms_gt0; check "sala com gente conta" "$?" "0"
LK_JSON='nao-json'
active_rooms_gt0; check "saida invalida = desconhecido" "$?" "2"

# 7. HTTP local: tenta de novo na mesma rodada antes de contar falha.
LOCAL_RETRIES=3 LOCAL_RETRY_SLEEP=0
CURL_CALLS=0 CURL_OK_AT=0
curl() { CURL_CALLS=$((CURL_CALLS + 1)); [ "$CURL_OK_AT" -ne 0 ] && [ "$CURL_CALLS" -ge "$CURL_OK_AT" ]; }
CURL_OK_AT=3
local_alive; check "HTTP volta na 3a tentativa" "$?" "0"
check "HTTP tentou 3 vezes" "$CURL_CALLS" "3"
CURL_CALLS=0 CURL_OK_AT=0
local_alive; check "HTTP morto apos as tentativas" "$?" "1"
check "HTTP morto: nao passa do limite" "$CURL_CALLS" "3"
unset -f curl

# 8. Hairpin: par srflx <-> srflx no IP público do próprio servidor.
mkdir -p "$STATE"
LIVEKIT_LOG="$TMP/livekit-json.log"
pairline() { # id identidade tipoLocal endLocal tipoRemoto endRemoto [sala]
  python3 - "$@" <<'PY'
import json
import sys

pid, who, ltype, laddr, rtype, raddr = sys.argv[1:7]
room = sys.argv[7] if len(sys.argv) > 7 else "sala"
fields = {
    "room": room, "participant": who, "participantID": pid, "transport": "PUBLISHER",
    "existingPair": {
        "localProtocol": "udp", "localCandidateType": "host", "localAddress": "192.168.0.232",
        "localPort": 7882, "remoteProtocol": "udp", "remoteCandidateType": "host",
        "remoteAddress": "192.168.0....", "remotePort": 5000,
    },
    "newPair": {
        "localProtocol": "udp", "localCandidateType": ltype, "localAddress": laddr,
        "localPort": 12792, "remoteProtocol": "udp", "remoteCandidateType": rtype,
        "remoteAddress": raddr, "remotePort": 12794,
    },
}
# Mesmo formato do LiveKit: campos separados por ", " e ": ".
text = "2026-11-15T22:54:59Z\tINFO\tlivekit.transport\tice reconnected or switched pair\t" + json.dumps(fields) + "\n"
print(json.dumps({"log": text, "stream": "stdout", "time": "2026-11-15T22:54:59Z"}))
PY
}
{
  pairline PA_casa   '1:dono'    srflx 203.0.113.231 srflx '203.0.113....'
  pairline PA_fora   '2:amigo'   srflx 203.0.113.231 srflx '198.51.100....'
  pairline PA_lan    '3:tablet'  host  192.168.0.232 host  '192.168.0....'
  pairline PA_quase  '4:vizinho' srflx 203.0.113.231 srflx '203.0.11....'
  pairline PA_teste  '5:teste'   srflx 203.0.113.231 srflx '203.0.113....' netwatch-1
} > "$LIVEKIT_LOG"
out=$(hairpin_report)
check "hairpin: avisa so quem volta pelo roteador" "$(printf '%s\n' "$out" | grep -c 'AVISO hairpin')" "1"
check "hairpin: nomeia o participante" "$(printf '%s\n' "$out" | grep -c '1:dono')" "1"
check "hairpin: nao avisa de novo" "$(hairpin_report | grep -c 'AVISO hairpin')" "0"
# O mesmo participante sai do hairpin: o último par é o que vale.
pairline PA_curado '6:curado' srflx 203.0.113.231 srflx '203.0.113....' > "$LIVEKIT_LOG"
pairline PA_curado '6:curado' host 192.168.0.232 host '192.168.0....' >> "$LIVEKIT_LOG"
check "hairpin: vale o ultimo par" "$(hairpin_report | grep -c 'AVISO hairpin')" "0"
LIVEKIT_LOG="$TMP/nao-existe.log"
hairpin_report; check "hairpin: sem log nao falha" "$?" "0"

if [ "$fails" -ne 0 ]; then
  printf '\n%d falha(s)\n' "$fails"
  exit 1
fi
printf '\ntodos os testes passaram\n'
