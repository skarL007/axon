#!/usr/bin/env bash
# Axon LiveKit netwatch — recuperação adaptativa do nó de voz self-hosted.
#
# Incidente 2026-11-14: depois de um reset de internet, o WSL2 (modo mirrored)
# passou a preferir a interface Ethernet ligada ao satélite mesh sem internet
# (eth0, 192.168.1.2) em vez do Wi-Fi com internet (eth1, 192.168.0.232), e o
# livekit.yaml continuava fixando `interfaces.includes: [eth0]`. Resultado:
# sinalização HTTP 200, contêiner "healthy", mas nenhum candidato ICE utilizável
# e a sala presa em "Conectando…".
#
# Este script roda a cada 2 minutos (systemd timer) e corrige, sem intervenção:
#   1. escolhe a interface que realmente tem saída IPv4 (teste de egress por
#      interface, não pela rota default) e promove a rota default dela para
#      metric 10;
#   2. reescreve `rtc.interfaces.includes` no livekit.yaml quando o nome da
#      interface muda e reinicia o LiveKit;
#   3. reinicia o LiveKit quando o IPv4 da LAN muda (candidato host obsoleto);
#   4. valida mídia de verdade a cada 15 min com `lk load-test` (1 publisher +
#      1 subscriber) e reinicia em caso de falha/perda — HTTP 200 não conta;
#   5. reinicia o túnel público depois de 3 falhas seguidas, mas só quando o
#      LiveKit local está saudável.
#
# Reinícios só por mudança de IP são adiados enquanto houver sala ativa.
# Mudança de interface/rota e falha de HTTP reiniciam na hora (a mídia já está
# quebrada). Falha de ICE com sala ativa precisa de 2 testes seguidos, para uma
# perda isolada no teste não derrubar uma chamada que está funcionando.
#
# Limite: o `lk load-test` roda no próprio host e usa candidatos host/loopback.
# Ele prova que o LiveKit troca mídia, não que um cliente fora da LAN alcança o
# nó (NAT/port forward do roteador). Ver ADR 0003.
#
# Variáveis: LIVEKIT_DIR, LIVEKIT_YAML, STATE_DIR, CONTAINER, TUNNEL,
# PUBLIC_URL, LOCAL_URL, ROUTE_METRIC, ICE_INTERVAL, ICE_ENABLED, DRY_RUN,
# LOCAL_WAIT. Com NETWATCH_LIB=1 o script só define as funções (testes).
set -uo pipefail

DIR=${LIVEKIT_DIR:-/root/axon-livekit-local}
YAML=${LIVEKIT_YAML:-$DIR/livekit.yaml}
STATE=${STATE_DIR:-/var/lib/axon-livekit}
CONTAINER=${CONTAINER:-axon-livekit-local}
TUNNEL=${TUNNEL:-axon-tunnel}
PUBLIC_URL=${PUBLIC_URL:-https://lk.example.com/}
LOCAL_URL=${LOCAL_URL:-http://127.0.0.1:7880/}
ROUTE_METRIC=${ROUTE_METRIC:-10}
ICE_INTERVAL=${ICE_INTERVAL:-900}
ICE_ENABLED=${ICE_ENABLED:-1}
DRY_RUN=${DRY_RUN:-0}
LOCAL_WAIT=${LOCAL_WAIT:-20}
# O HTTP local às vezes falha por alguns segundos logo depois que o WSL sobe.
# Antes de contar uma falha, tenta de novo dentro da mesma rodada.
LOCAL_RETRIES=${LOCAL_RETRIES:-3}
LOCAL_RETRY_SLEEP=${LOCAL_RETRY_SLEEP:-2}
# Arquivo de log do contêiner; vazio = perguntar ao Docker.
LIVEKIT_LOG=${LIVEKIT_LOG:-}
RESTARTED=0

log() { printf '%s %s\n' "$(date -Is)" "$*"; }

state_get() { cat "$STATE/$1" 2>/dev/null || true; }
state_set() { printf '%s' "$2" > "$STATE/$1"; }

bump() {
  local n
  n=$(state_get "$1"); n=${n:-0}; n=$((n + 1))
  state_set "$1" "$n"
  printf '%s\n' "$n"
}

reset() { state_set "$1" 0; }

wait_local() {
  local i
  for i in $(seq 1 "$LOCAL_WAIT"); do
    curl -fsS -o /dev/null --max-time 2 "$LOCAL_URL" 2>/dev/null && return 0
    sleep 1
  done
  return 1
}

restart_livekit() {
  local why=$1
  log "reiniciando $CONTAINER ($why)"
  if [ "$DRY_RUN" = 1 ]; then
    log "DRY: docker restart $CONTAINER"
    return 0
  fi
  if ! docker restart "$CONTAINER" >/dev/null 2>&1; then
    log "ERRO: docker restart $CONTAINER falhou"
    return 1
  fi
  RESTARTED=1
  wait_local || log "aviso: $CONTAINER nao respondeu em ${LOCAL_WAIT}s apos restart"
  return 0
}

compose_up() {
  if [ "$DRY_RUN" = 1 ]; then
    log "DRY: docker compose up -d livekit"
    return 0
  fi
  if ! docker compose --project-directory "$DIR" -f "$DIR/compose.yaml" up -d livekit >/dev/null 2>&1; then
    log "ERRO: docker compose up -d livekit falhou"
    return 1
  fi
  wait_local
}

ipv4_of() {
  ip -4 -o addr show dev "$1" scope global 2>/dev/null | awk '{print $4}' | cut -d/ -f1 | head -n1
}

default_ifaces() {
  ip -4 route show default 2>/dev/null |
    awk '{for (i = 1; i <= NF; i++) if ($i == "dev") { print $(i + 1); break }}' |
    awk '!seen[$0]++'
}

gateway_of() {
  ip -4 route show default dev "$1" 2>/dev/null |
    awk '/ via /{for (i = 1; i <= NF; i++) if ($i == "via") { print $(i + 1); exit }}'
}

route_metric_of() {
  ip -4 route show default dev "$1" 2>/dev/null |
    awk '/ metric /{for (i = 1; i <= NF; i++) if ($i == "metric") { print $(i + 1); exit }}'
}

has_egress() {
  local iface=$1
  # curl --interface só fixa o IP de origem; a rota default ainda pode sair por
  # outra interface. SO_BINDTODEVICE (25) força a saída pela interface testada.
  if command -v python3 >/dev/null 2>&1; then
    python3 - "$iface" <<'PY'
import socket
import sys

iface = sys.argv[1].encode()
for host in ("1.1.1.1", "8.8.8.8", "9.9.9.9"):
    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        s.setsockopt(socket.SOL_SOCKET, 25, iface)
        s.settimeout(4)
        s.connect((host, 443))
        sys.exit(0)
    except OSError:
        pass
    finally:
        s.close()
sys.exit(1)
PY
    return $?
  fi
  ping -I "$iface" -c1 -W2 1.1.1.1 >/dev/null 2>&1
}

pick_active_iface() {
  local iface
  for iface in $(default_ifaces); do
    [ -n "$(ipv4_of "$iface")" ] || continue
    if has_egress "$iface"; then
      printf '%s\n' "$iface"
      return 0
    fi
  done
  return 1
}

ensure_default_route() {
  local iface=$1 gw metric
  gw=$(gateway_of "$iface")
  if [ -z "$gw" ]; then
    log "sem gateway em $iface; rota nao alterada"
    return 0
  fi
  metric=$(route_metric_of "$iface")
  if [ -n "$metric" ] && [ "$metric" -le "$ROUTE_METRIC" ]; then
    return 0
  fi
  if [ "$DRY_RUN" = 1 ]; then
    log "DRY: ip route replace default via $gw dev $iface metric $ROUTE_METRIC"
    ROUTE_CHANGED=1
    return 0
  fi
  if ip route replace default via "$gw" dev "$iface" metric "$ROUTE_METRIC"; then
    ROUTE_CHANGED=1
    log "rota default: via $gw dev $iface metric $ROUTE_METRIC (antes: metric=${metric:-none})"
  else
    log "ERRO: ip route replace default via $gw dev $iface metric $ROUTE_METRIC"
  fi
}

# Lê ou reescreve `rtc.interfaces.includes`. O livekit.yaml também pode ter
# `rtc.ips.includes` (CIDRs); por isso a busca fica presa ao bloco
# `interfaces:` e nunca pega o primeiro `includes:` do arquivo. Edição textual
# (sem PyYAML) para preservar os comentários do arquivo.
#   iface_include get  -> imprime a 1ª interface; rc 1 se não houver bloco
#   iface_include set X -> reescreve para [X]; rc 3 se não houver bloco
iface_include() {
  python3 - "$YAML" "$@" <<'PY'
import re
import sys

path, op = sys.argv[1], sys.argv[2]
with open(path, encoding="utf-8", newline="") as f:
    lines = f.read().splitlines(keepends=True)

def indent(s):
    return len(s) - len(s.lstrip(" \t"))

def meaningful(s):
    t = s.strip()
    return t and not t.startswith("#")

# Acha `interfaces:` e, dentro dele, a linha `includes:`.
start = None
for i, line in enumerate(lines):
    if re.match(r"^[ \t]*interfaces:[ \t]*(#.*)?$", line.rstrip("\r\n")):
        start = i
        break
if start is None:
    sys.exit(1 if op == "get" else 3)
base = indent(lines[start])
inc = None
for j in range(start + 1, len(lines)):
    if not meaningful(lines[j]):
        continue
    if indent(lines[j]) <= base:
        break
    if re.match(r"^[ \t]*includes:", lines[j]):
        inc = j
        break
if inc is None:
    sys.exit(1 if op == "get" else 3)

head = lines[inc]
flow = re.match(r"^([ \t]*)includes:[ \t]*\[([^\]]*)\]", head)
inc_ind = indent(head)
end = inc + 1
items = []
if flow:
    items = [x.strip().strip("'\"") for x in flow.group(2).split(",") if x.strip()]
else:
    item_ind = None
    for k in range(inc + 1, len(lines)):
        if not meaningful(lines[k]):
            continue
        m = re.match(r"^([ \t]*)-[ \t]*([^#\r\n]*)", lines[k])
        if m and indent(lines[k]) >= inc_ind:
            item_ind = item_ind or m.group(1)
            items.append(m.group(2).strip().strip("'\""))
            end = k + 1
            continue
        break

if op == "get":
    if not items:
        sys.exit(1)
    print(items[0])
    sys.exit(0)

iface = sys.argv[3]
nl = "\r\n" if head.endswith("\r\n") else "\n"
if flow:
    new = [f"{flow.group(1)}includes: [{iface}]{nl}"]
else:
    new = [f"{head[:inc_ind]}includes:{nl}", f"{item_ind or head[:inc_ind] + '  '}- {iface}{nl}"]
lines[inc:end] = new
# Escrita atômica preservando modo e dono: o arquivo tem o segredo da API e
# costuma ser 0600; um arquivo novo nasceria com o umask (0644).
import os
import shutil

tmp = path + ".netwatch-tmp"
with open(tmp, "w", encoding="utf-8", newline="") as f:
    f.write("".join(lines))
shutil.copymode(path, tmp)
st = os.stat(path)
try:
    os.chown(tmp, st.st_uid, st.st_gid)
except PermissionError:
    pass
os.replace(tmp, path)
PY
}

current_include() { iface_include get; }
rewrite_include() { iface_include set "$1"; }

cleanup_backups() {
  ls -1t "$YAML".bak-netwatch-* 2>/dev/null | tail -n +6 | xargs -r rm -f
}

# As credenciais vão para o `lk` por variável de ambiente, não por argumento:
# argumentos aparecem em `ps`/`/proc/*/cmdline` para qualquer usuário do host.
read_keys() {
  local key secret
  key=$(awk '/^keys:/{f=1;next} f && /^[^[:space:]#]/{exit} f && /^[[:space:]]+[^[:space:]#]/{print $1; exit}' "$YAML" 2>/dev/null | tr -d ":'\"")
  secret=$(awk '/^keys:/{f=1;next} f && /^[^[:space:]#]/{exit} f && /^[[:space:]]+[^[:space:]#]/{print $2; exit}' "$YAML" 2>/dev/null | tr -d "'\"")
  KEY=$key
  SECRET=$secret
  if [ -n "$KEY" ] && [ -n "$SECRET" ]; then
    export LIVEKIT_API_KEY="$KEY" LIVEKIT_API_SECRET="$SECRET"
  fi
}

# rc 0 = há sala ativa, 1 = nenhuma, 2 = não foi possível saber.
active_rooms_gt0() {
  local out
  command -v lk >/dev/null 2>&1 || return 2
  [ -n "${KEY:-}" ] && [ -n "${SECRET:-}" ] || return 2
  out=$(lk room list --json --quiet --url "$LOCAL_URL" 2>/dev/null) || return 2
  printf '%s' "$out" | python3 -c '
import json
import sys

try:
    data = json.load(sys.stdin)
except Exception:
    sys.exit(2)
rooms = data if isinstance(data, list) else (data or {}).get("rooms", [])

def busy(room):
    # A sala do próprio teste ICE fica listada até o empty_timeout.
    if str(room.get("name", "")).startswith("netwatch-"):
        return False
    n = room.get("num_participants", room.get("numParticipants"))
    return n is None or int(n) > 0

sys.exit(0 if any(busy(r) for r in rooms) else 1)
'
}

ice_ok() {
  local out rc room
  command -v lk >/dev/null 2>&1 || { log "ICE: lk nao instalado"; return 1; }
  [ -n "${KEY:-}" ] && [ -n "${SECRET:-}" ] || { log "ICE: credenciais ausentes em $YAML"; return 1; }
  room="netwatch-$(date +%s)"
  out=$(lk load-test --url "ws://127.0.0.1:7880" \
    --room "$room" --publishers 1 --subscribers 1 --duration 8s --yes --quiet 2>&1)
  rc=$?
  if [ "$rc" -ne 0 ]; then
    log "ICE: lk load-test rc=$rc"
    printf '%s\n' "$out" | tail -n 6
    return 1
  fi
  if printf '%s\n' "$out" | grep -qE 'Total.*0 \(0%\)'; then
    return 0
  fi
  log "ICE: perda de pacotes ou resumo ausente"
  printf '%s\n' "$out" | tail -n 8
  return 1
}

# rc 0 se o HTTP local respondeu em alguma das tentativas.
local_alive() {
  local i
  for i in $(seq 1 "$LOCAL_RETRIES"); do
    curl -fsS -o /dev/null --max-time 5 "$LOCAL_URL" 2>/dev/null && return 0
    [ "$i" -lt "$LOCAL_RETRIES" ] && sleep "$LOCAL_RETRY_SLEEP"
  done
  return 1
}

# Avisa quando um participante publica mídia pelo IP público do próprio
# servidor (par srflx <-> srflx no mesmo endereço). Isso é a volta pelo NAT do
# roteador (hairpin): a mídia de quem está na mesma casa sai e volta pelo
# roteador em vez de ir pela LAN, e com vídeo alto perde pacotes. Foi a causa da
# transmissão em 90p de 15/11/2026. Só registra; não reinicia nada.
# Cada participante é avisado uma vez (estado em $STATE/hairpin_seen).
hairpin_report() {
  local logpath
  logpath=$LIVEKIT_LOG
  [ -n "$logpath" ] || logpath=$(docker inspect -f '{{.LogPath}}' "$CONTAINER" 2>/dev/null)
  [ -n "$logpath" ] && [ -r "$logpath" ] || return 0
  tail -n 4000 "$logpath" 2>/dev/null | python3 -c '
import json
import re
import sys

seen_path = sys.argv[1]
try:
    with open(seen_path, encoding="utf-8") as f:
        seen = [x for x in f.read().split() if x]
except OSError:
    seen = []

pair = re.compile(
    r"\"localCandidateType\": \"(\w+)\", \"localAddress\": \"([^\"]+)\".*?"
    r"\"remoteCandidateType\": \"(\w+)\", \"remoteAddress\": \"([^\"]+)\""
)
found = {}
for raw in sys.stdin:
    try:
        line = json.loads(raw).get("log", "")
    except ValueError:
        line = raw
    if "remoteCandidateType" not in line or "netwatch-" in line:
        continue
    pairs = pair.findall(line)
    if not pairs:
        continue
    ltype, laddr, rtype, raddr = pairs[-1]  # o par novo vem por último
    pid = re.search(r"\"participantID\": \"([^\"]+)\"", line)
    who = re.search(r"\"participant\": \"([^\"]+)\"", line)
    if not pid:
        continue
    # O LiveKit mascara o endereço remoto ("203.0.113...."): compara o prefixo.
    prefix = raddr.rstrip(".")
    hairpin = (
        ltype == "srflx" and rtype == "srflx" and len(prefix) >= 7
        and (laddr == prefix or laddr.startswith(prefix + "."))
    )
    found[pid.group(1)] = (hairpin, who.group(1) if who else pid.group(1))

new = [(pid, who) for pid, (hairpin, who) in found.items() if hairpin and pid not in seen]
for pid, who in new:
    print(who)
if new:
    seen = (seen + [pid for pid, _ in new])[-50:]
    with open(seen_path, "w", encoding="utf-8") as f:
        f.write(" ".join(seen))
' "$STATE/hairpin_seen" | awk '!seen[$0]++' | while IFS= read -r who; do
    log "AVISO hairpin: $who publica pelo IP publico do proprio servidor (volta pelo roteador). Se for o PC do servidor, ligue hostAddressLoopback=true em [experimental] no .wslconfig; se for outro aparelho da casa, o candidato host da LAN nao esta alcancavel"
  done
  return 0
}

main() {
  command -v docker >/dev/null 2>&1 || { log "docker ausente"; return 1; }
  [ -f "$YAML" ] || { log "livekit.yaml ausente: $YAML"; return 1; }
  mkdir -p "$STATE"
  read_keys

  # 1. Contêiner
  if [ "$(docker inspect -f '{{.State.Running}}' "$CONTAINER" 2>/dev/null)" != "true" ]; then
    log "container $CONTAINER parado; subindo"
    compose_up || true
  fi

  # 2. Reinício pendente de uma rodada anterior
  pending=$(state_get pending_restart)
  if [ -n "$pending" ]; then
    case "$pending" in
      # Interface/rota errada: a mídia já está quebrada, não espera sala.
      *interface* | *rota*)
        if restart_livekit "pendente: $pending"; then state_set pending_restart ""; fi
        ;;
      *)
        active_rooms_gt0
        case $? in
          0) log "restart pendente aguardando sala esvaziar: $pending" ;;
          *)
            if restart_livekit "pendente: $pending"; then state_set pending_restart ""; fi
            ;;
        esac
        ;;
    esac
  fi

  # 3. Rede: interface com saída real, rota default e config do LiveKit
  net_ok=0
  if iface=$(pick_active_iface); then
    net_ok=1

    reasons=""
    force_restart=0
    ip_changed=0

    # 3a. Config: a interface do LiveKit precisa ser a que tem saída.
    cur_include=$(current_include || true)
    if [ -n "$cur_include" ] && [ "$cur_include" != "$iface" ]; then
      log "livekit.yaml: includes '$cur_include' -> '$iface'"
      if [ "$DRY_RUN" = 1 ]; then
        log "DRY: reescrever $YAML"
        reasons="interface $cur_include -> $iface"
        force_restart=1
      else
        cp -a "$YAML" "$YAML.bak-netwatch-$(date +%Y%m%dT%H%M%S)"
        if rewrite_include "$iface"; then
          cleanup_backups
          reasons="interface $cur_include -> $iface"
          force_restart=1
        else
          log "ERRO: nao consegui reescrever includes em $YAML"
        fi
      fi
    fi

    # 3b. Rota default. Se mudou, o LiveKit precisa reiniciar: o candidato
    # srflx (STUN) é coletado no start e não é recriado só corrigindo a rota.
    ROUTE_CHANGED=0
    ensure_default_route "$iface"
    if [ "$ROUTE_CHANGED" = 1 ]; then
      reasons="${reasons:+$reasons; }rota default corrigida"
      force_restart=1
    fi

    # 3c. IPv4 da LAN: candidato host obsoleto.
    ip4=$(ipv4_of "$iface")
    prev_ip=$(state_get lan4)
    if [ -n "$prev_ip" ] && [ -n "$ip4" ] && [ "$ip4" != "$prev_ip" ]; then
      log "LAN IPv4 mudou: $prev_ip -> $ip4 ($iface)"
      reasons="${reasons:+$reasons; }LAN IPv4 $prev_ip -> $ip4"
      ip_changed=1
    fi
    [ -n "$ip4" ] && state_set lan4 "$ip4"

    # 3d. Um único reinício, se necessário. Mudança de interface ou de rota
    # reinicia mesmo com sala ativa (a mídia já está quebrada); mudança só de
    # IP espera a sala esvaziar.
    # Se o passo 2 acabou de reiniciar, o IP novo já foi coletado nesse start.
    if [ "$force_restart" = 1 ]; then
      restart_livekit "$reasons" || state_set pending_restart "$reasons"
    elif [ "$ip_changed" = 1 ] && [ "$RESTARTED" = 1 ]; then
      log "LAN IPv4 novo ja coberto pelo restart desta rodada"
    elif [ "$ip_changed" = 1 ]; then
      if active_rooms_gt0; then
        state_set pending_restart "$reasons"
        log "restart adiado: ha sala ativa ($reasons)"
      elif ! restart_livekit "$reasons"; then
        state_set pending_restart "$reasons"
      fi
    fi
  else
    log "nenhuma interface com saida IPv4; mantendo estado"
  fi

  # 4. Saúde local (HTTP não prova mídia; só evita restart cego)
  # Em 15/11/2026 o curl falhou três rodadas seguidas logo após o boot do WSL
  # com o LiveKit saudável (o teste ICE passava 2 s depois), e cada restart
  # derrubou as chamadas. Por isso: várias tentativas por rodada e, se a API do
  # LiveKit responde, o servidor está vivo e não é reiniciado.
  local_ok=0
  if local_alive; then
    local_ok=1
    reset local_fail
  else
    active_rooms_gt0
    if [ $? -ne 2 ]; then
      local_ok=1
      reset local_fail
      log "LiveKit HTTP sem resposta, mas a API respondeu; sem restart"
    else
      n=$(bump local_fail)
      log "LiveKit HTTP sem resposta ($n)"
      if [ "$n" -ge 2 ]; then
        restart_livekit "HTTP sem resposta" && reset local_fail
      fi
    fi
  fi

  # 4b. Caminho de mídia com volta pelo roteador (só aviso)
  hairpin_report

  # 5. ICE real a cada ICE_INTERVAL
  if [ "$ICE_ENABLED" = 1 ]; then
    now=$(date +%s)
    last=$(state_get ice_ts); last=${last:-0}
    if [ $((now - last)) -ge "$ICE_INTERVAL" ]; then
      state_set ice_ts "$now"
      if ice_ok; then
        reset ice_fail
        state_set ice_ok_at "$(date -Is)"
        log "ICE ok (0% perda)"
      else
        n=$(bump ice_fail)
        log "ICE falhou ($n)"
        if [ "$n" -lt 2 ] && active_rooms_gt0; then
          # Há chamada em curso: uma perda isolada no teste não justifica
          # derrubá-la. Re-testa na próxima rodada em vez de esperar 15 min.
          state_set ice_ts "$((now - ICE_INTERVAL))"
          log "ICE: sala ativa; restart so se falhar de novo na proxima rodada"
        elif restart_livekit "ICE falhou"; then
          reset ice_fail
          sleep 5
          if ice_ok; then
            state_set ice_ok_at "$(date -Is)"
            log "ICE ok apos restart"
          else
            log "ICE continua falhando apos restart"
          fi
        fi
      fi
    fi
  fi

  # 6. Túnel público (só reinicia se a rede e o LiveKit local estão bons)
  code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "$PUBLIC_URL" 2>/dev/null || true)
  if [ "$code" = "200" ]; then
    reset public_fail
  elif [ "$net_ok" = 1 ] && [ "$local_ok" = 1 ]; then
    n=$(bump public_fail)
    log "tunel publico: HTTP '$code' ($n)"
    if [ "$n" -ge 3 ]; then
      log "reiniciando tunel $TUNNEL"
      if [ "$DRY_RUN" = 1 ]; then
        log "DRY: docker restart $TUNNEL"
      elif ! docker restart "$TUNNEL" >/dev/null 2>&1; then
        log "ERRO: docker restart $TUNNEL falhou"
      fi
      reset public_fail
    fi
  else
    log "tunel publico: HTTP '$code' (rede ou LiveKit local fora; tunel nao reiniciado)"
  fi

  return 0
}

if [ "${NETWATCH_LIB:-0}" != 1 ]; then
  main "$@"
fi
