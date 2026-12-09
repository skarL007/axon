#!/usr/bin/env bash
# Mede a RAM do servidor de voz (LiveKit) do pacote com transmissoes ao vivo,
# no Docker isolado do teste-linux-dind.sh. Roda em host Linux ou WSL2 como root:
#   bash teste-carga-voz.sh [publicadores_video] [espectadores] [duracao]
# Padrao: 2 telas (video + audio) e 8 espectadores por 2 minutos, como duas
# pessoas transmitindo tela com som para os amigos.
set -uo pipefail
D=axon-teste-dind
R=/root/.axon-servidor
PUB="${1:-2}"; SUBS="${2:-8}"; DUR="${3:-2m}"
ctl() { docker exec "$D" docker exec axon-controle "$@"; }
mem() { docker exec "$D" docker stats --no-stream --format '{{.Name}} {{.MemUsage}}' | sort | tr '\n' ';'; }

chave="$(ctl sh -c "awk '/^keys:/{getline; print; exit}' $R/livekit.yaml" | tr -d ' ')"
KEY="${chave%%:*}"; SECRET="${chave#*:}"
[[ -n "$KEY" && -n "$SECRET" ]] || { echo "nao achei a chave do LiveKit em $R/livekit.yaml" >&2; exit 1; }
docker image inspect livekit/livekit-cli:latest >/dev/null 2>&1 || docker pull -q livekit/livekit-cli:latest

# LIMITE=8mbit: simula o upload de casa estreito (a midia do teste passa pelo
# loopback do Docker isolado).
if [[ -n "${LIMITE:-}" ]]; then
  docker exec "$D" sh -c 'command -v tc >/dev/null || apk add -q iproute2'
  docker exec "$D" tc qdisc replace dev lo root tbf rate "$LIMITE" burst 64kb latency 50ms
  trap 'docker exec "$D" tc qdisc del dev lo root 2>/dev/null' EXIT
  echo "=== banda limitada a $LIMITE"
fi
echo "=== antes:  $(mem)"
docker run --rm --network "container:$D" livekit/livekit-cli:latest load-test \
  --url ws://127.0.0.1:7890 --api-key "$KEY" --api-secret "$SECRET" --room carga \
  --video-publishers "$PUB" --audio-publishers "$PUB" --subscribers "$SUBS" \
  --video-resolution high --duration "$DUR" --num-per-second 4 >/root/carga-voz.log 2>&1 &
lt=$!
pico=0
while kill -0 "$lt" 2>/dev/null; do
  sleep 15
  linha="$(mem)"
  lk="$(printf '%s' "$linha" | tr ';' '\n' | awk '/^axon-livekit /{print $2}')"
  echo "    $(date +%H:%M:%S) livekit=$lk | $linha"
done
wait "$lt"; echo "load-test saiu com $?"
echo "=== resumo do load-test"
tail -25 /root/carga-voz.log
sleep 20
echo "=== 20 s depois de todos sairem: $(mem)"
echo "=== OOM no LiveKit? $(docker exec "$D" docker inspect -f '{{.State.OOMKilled}} reinicios={{.RestartCount}} limite={{.HostConfig.Memory}}' axon-livekit)"
