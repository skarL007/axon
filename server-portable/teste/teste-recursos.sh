#!/usr/bin/env bash
# Valida o servidor portátil em Docker isolado, com teto de 6 GiB e 4 CPUs.
# Não abre portas no host nem altera imagens, configurações ou dados ao vivo.
# Uso no WSL: bash teste-recursos.sh [preparar|carga|parar] [cpus] [duracao] [ram]
set -euo pipefail
D=axon-teste-recursos
SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CPUS=${2:-4}
DUR=${3:-90s}
RAM=${4:-6g}
case "${1:-preparar}" in
preparar)
  if docker inspect "$D" >/dev/null 2>&1; then echo "Já existe $D; não sobrescrevi o teste." >&2; exit 1; fi
  docker run -d --privileged --name "$D" --memory 6g --memory-swap 6g --cpus "$CPUS" \
    --tmpfs /var/lib/docker:rw,size=4g --tmpfs /root:rw,size=512m \
    -e DOCKER_TLS_CERTDIR= -v "$SRC:/fonte:ro" --entrypoint sh docker:dind -c 'while :; do sleep 3600; done' >/dev/null
  docker exec -d "$D" dockerd-entrypoint.sh
  for _ in $(seq 1 60); do docker exec "$D" docker info >/dev/null 2>&1 && break; sleep 1; done
  docker exec "$D" sh -c 'apk add -q bash curl python3 openssl coreutils util-linux'
  docker save axon:portatil caddy:2.11-alpine livekit/livekit-server:v1.13.11 cloudflare/cloudflared:latest | docker exec -i "$D" docker load >/dev/null
  docker exec "$D" sh -c 'mkdir -p /root/pkg/scripts; cp -a /fonte/distro/rootfs/opt/axon /root/pkg/scripts/servidor; cp /fonte/windows/axon.conf /root/pkg/axon.conf'
  docker exec -e AXON_RAIZ=/root/.axon-servidor -e AXON_KOMODO=nao -e AXON_PROXIES=private_ranges \
    "$D" bash /root/pkg/scripts/servidor/axon-start.sh /root/pkg > /tmp/axon-recursos-inicio.log 2>&1
  docker exec "$D" curl -fsS -o /dev/null -w 'health=%{http_code}\n' http://127.0.0.1:8090/api/health
  docker exec "$D" docker ps --format '{{.Names}} {{.Status}}'
  ;;
carga)
  docker update --cpus "$CPUS" --memory "$RAM" --memory-swap "$RAM" "$D" >/dev/null
  chave=$(docker exec "$D" sh -c "awk '/^keys:/{getline; print; exit}' /root/.axon-servidor/livekit.yaml" | tr -d ' ')
  KEY=${chave%%:*}; SECRET=${chave#*:}
  [[ -n "$KEY" && -n "$SECRET" ]]
  # O gerador fica fora do orçamento do servidor, como os clientes reais.
  docker run --rm --name axon-teste-recursos-clientes --network "container:$D" --memory 512m --cpus 2 \
    livekit/livekit-cli:latest load-test --url ws://127.0.0.1:7890 --api-key "$KEY" --api-secret "$SECRET" \
    --room carga --video-publishers 2 --audio-publishers 2 --subscribers 8 --video-resolution high \
    --duration "$DUR" --num-per-second 4 > /tmp/axon-recursos-carga.log 2>&1 &
  lt=$!
  while kill -0 "$lt" 2>/dev/null; do
    docker stats --no-stream --format 'TOTAL {{.Name}} CPU={{.CPUPerc}} RAM={{.MemUsage}}' "$D"
    docker exec "$D" docker stats --no-stream --format '{{.Name}} CPU={{.CPUPerc}} RAM={{.MemUsage}}'
    docker exec "$D" curl -fsS --max-time 5 -o /dev/null -w 'health=%{http_code} tempo=%{time_total}\n' http://127.0.0.1:8090/api/health
    sleep 5
  done
  wait "$lt"
  tail -25 /tmp/axon-recursos-carga.log
  docker exec "$D" docker ps -aq | while read -r cid; do
    docker exec "$D" docker inspect --format '{{.Name}} OOM={{.State.OOMKilled}} reinicios={{.RestartCount}}' "$cid"
    [[ "$(docker exec "$D" docker inspect --format '{{.State.OOMKilled}}:{{.RestartCount}}' "$cid")" == false:0 ]] || exit 1
  done
  docker exec "$D" sh -c 'cat /sys/fs/cgroup/memory.peak /sys/fs/cgroup/memory.events 2>/dev/null || true'
  [[ "$(docker inspect --format '{{.State.OOMKilled}}' "$D")" == false ]]
  echo "PASSOU carga com $CPUS CPUs e RAM $RAM"
  ;;
parar) docker stop "$D" >/dev/null ;;
*) echo 'Uso: teste-recursos.sh [preparar|carga|parar] [cpus] [duracao] [ram]' >&2; exit 2 ;;
esac
