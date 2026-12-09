#!/usr/bin/env bash
# Em host Linux ou WSL2, depois do teste-linux-dind.sh: simula no Docker
# isolado a falha que o amigo teve (a Cloudflare nao deixa criar o tunel) e a
# volta da conexao. Uso: teste-falha-tunel.sh estado|falha|volta
set -uo pipefail
D=axon-teste-dind
R=/root/.axon-servidor
PKG=/root/pkg/Axon-Servidor
dd() { docker exec -i "$D" "$@"; }
ctl() { docker exec -i "$D" docker exec -i axon-controle "$@"; }

estado() {
  echo "--- arquivos"
  echo "link-publico=[$(ctl cat $R/.link-publico 2>/dev/null)]"
  echo "link-erro=[$(ctl cat $R/.link-erro 2>/dev/null)]"
  echo "env: $(ctl grep -E '^(DOMAIN|LIVEKIT_URL|BACKSPACE_SOURCE_URL)=' $R/.env | tr '\n' ' ')"
  echo "--- painel /api/estado"
  ctl python3 - <<'PY'
import json, urllib.request
tok = [l.split('=', 1)[1].strip() for l in open('/root/.axon-servidor/segredos.env') if l.startswith('PAINEL_TOKEN=')][0]
req = urllib.request.Request('http://127.0.0.1:8095/api/estado', headers={'X-Painel-Token': tok})
e = json.load(urllib.request.urlopen(req, timeout=20))
print('link     =', repr(e.get('link')))
print('linkErro =', repr(e.get('linkErro')))
print('online   =', e.get('online'), '| tarefa =', e['tarefa'].get('nome'), 'rodando' if e['tarefa'].get('rodando') else 'parada', e['tarefa'].get('ok'))
print('containers =', ', '.join(f"{c['nome']}:{c['estado']}" for c in e.get('containers', [])))
PY
  echo "--- ACESSOS.txt (so o link)"
  dd sed -n '/^LINK PARA OS AMIGOS/,/^$/p' $PKG/ACESSOS.txt
  local h; h="$(ctl cat $R/.link-publico 2>/dev/null)"
  if [[ -n "$h" ]]; then
    echo "--- link publico por fora: https://$h/api/health"
    dd curl -sS -m 20 --doh-url https://1.1.1.1/dns-query -o /dev/null -w 'HTTP %{http_code}\n' "https://$h/api/health" || true
    dd curl -sS -m 20 --doh-url https://1.1.1.1/dns-query -o /dev/null -w 'pagina inicial HTTP %{http_code} %{content_type}\n' "https://$h/" || true
  fi
}

ips() { dd sh -c 'nslookup api.trycloudflare.com 2>/dev/null | awk "/^Address/ && !/:53|#53/ {print \$NF}" | grep -E "^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$" | sort -u'; }

case "${1:-estado}" in
  estado) estado ;;
  falha)
    echo "=== bloqueando api.trycloudflare.com (so a criacao do tunel)"
    for ip in $(ips); do echo "  REJECT $ip"; dd iptables -I DOCKER-USER -d "$ip" -j REJECT; echo "$ip" | dd sh -c 'cat >> /root/ips-bloqueados'; done
    dd iptables -S DOCKER-USER | head
    echo "=== deixando o estado como o do amigo (link falso gravado pela versao antiga)"
    ctl sh -c "echo api.trycloudflare.com > $R/.link-publico"
    dd docker rm -f axon-link >/dev/null
    echo "=== axon-start.sh"
    ctl bash "$PKG/scripts/servidor/axon-start.sh" "$PKG" 2>&1 | grep -v '^PAINEL='
    echo "=== log do tunel"
    dd docker logs --tail 4 axon-link 2>&1 | cut -c1-260
    estado
    ;;
  volta)
    echo "=== liberando a Cloudflare"
    for ip in $(dd cat /root/ips-bloqueados 2>/dev/null | sort -u); do dd iptables -D DOCKER-USER -d "$ip" -j REJECT 2>/dev/null; done
    dd rm -f /root/ips-bloqueados
    dd iptables -S DOCKER-USER | head -4
    echo "=== esperando o painel religar o link sozinho (ate 6 min)"
    for i in $(seq 1 72); do
      h="$(ctl cat $R/.link-publico 2>/dev/null)"
      [[ -n "$h" ]] && { echo "link voltou depois de ~$((i * 5))s: $h"; break; }
      sleep 5
    done
    # A tarefa do painel ainda confere o link por fora; espera ela terminar.
    for _ in $(seq 1 60); do
      ctl sh -c "flock -n $R/.axon-start.lock true" 2>/dev/null && break
      sleep 3
    done
    estado
    ;;
esac
