# Netwatch do LiveKit (voz do Axon)

Recuperação automática do nó de voz self-hosted que roda em Docker sobre WSL2
(`networkingMode=mirrored`). Nasceu do incidente de 2026-11-14: a sala ficava
presa em **Conectando…** com HTTP 200 e contêiner `healthy`, porque o WSL
preferia a interface Ethernet do satélite mesh sem internet (`eth0`) e o
`livekit.yaml` fixava `rtc.interfaces.includes: [eth0]`.

## O que ele corrige

| Sintoma / risco | Ação |
|---|---|
| Rota default prefere interface sem internet após reboot/reset | Testa egress IPv4 **por interface** e promove a interface boa para `metric 10` |
| `livekit.yaml` fixa uma interface que mudou de nome | Reescreve `interfaces.includes` e reinicia o LiveKit |
| IPv4 da LAN mudou (candidato host obsoleto) | Reinicia o LiveKit; se houver sala ativa, adia até esvaziar |
| Contêiner parado | `docker compose up -d livekit` |
| HTTP local sem resposta | Tenta 3 vezes por rodada; reinicia após 2 rodadas seguidas de falha, e só se a API do LiveKit também não responder |
| Mídia de alguém da casa dando a volta pelo roteador (hairpin) | Só avisa no journal (`AVISO hairpin`), uma vez por participante. No PC do servidor, a correção é `hostAddressLoopback=true` em `[experimental]` no `.wslconfig` |
| Mídia quebrada com HTTP 200 | `lk load-test` real (1 publisher + 1 subscriber) a cada 15 min; reinicia em falha/perda. Com sala em uso, re-testa na rodada seguinte e só reinicia se falhar 2 vezes |
| Túnel público fora com LiveKit local bom | Reinicia o túnel após 3 falhas seguidas |

HTTP 200, `healthy` e porta em `LISTEN` **não** são usados como prova de voz.

## Instalação

No host (WSL `axon-wsl`), como root:

```bash
cd /caminho/para/axon/deploy/voice   # ou copie a pasta para o host
sudo ./install.sh
```

O instalador copia o script para `/usr/local/bin/axon-livekit-watchdog`,
instala as units em `/etc/systemd/system/`, habilita o timer, garante o CLI
`lk` (usado no teste ICE) e roda uma vez.

## Verificação

```bash
systemctl status axon-livekit-watchdog.timer
systemctl start axon-livekit-watchdog.service
journalctl -u axon-livekit-watchdog.service -n 60 --no-pager
cat /var/lib/axon-livekit/ice_ok_at
```

Estado persistido em `/var/lib/axon-livekit/` (`lan4`, `ice_ts`, `ice_ok_at`,
contadores de falha e `pending_restart`). O `livekit.yaml` é salvo antes de
qualquer reescrita em `livekit.yaml.bak-netwatch-*` (mantém os 5 últimos).

## Depois de reiniciar o PC

1. Entre no Windows (inicie sua distro WSL automaticamente no logon).
2. O systemd sobe o Docker; os contêineres com `restart: unless-stopped`
   voltam sozinhos.
3. O timer do netwatch roda 30 s após o boot e a cada 2 min: corrige a rota,
   a interface do LiveKit e valida ICE.

## O que ele não resolve

- Port forward/NAT do roteador: se o IP LAN do PC mudar e o encaminhamento
  estiver fixo no IP antigo, o teste externo (celular) ainda é necessário.
- Teste com cliente em outra rede: o `lk load-test` local prova a mídia no
  host; a prova ponta a ponta externa é um cliente real fora da LAN.
- Reset do próprio roteador/ISP.

## Variáveis

`LIVEKIT_DIR`, `LIVEKIT_YAML`, `STATE_DIR`, `CONTAINER`, `TUNNEL`,
`PUBLIC_URL`, `LOCAL_URL`, `ROUTE_METRIC` (10), `ICE_INTERVAL` (900 s),
`ICE_ENABLED` (1), `DRY_RUN` (0), `LOCAL_WAIT` (20 s).

## Testes

```bash
bash deploy/voice/test/netwatch_test.sh
```

Cobre a reescrita do `livekit.yaml` (só o bloco `interfaces:`, nunca
`rtc.ips.includes`; comentários, CRLF, modo e dono preservados), a leitura das
chaves e a detecção de sala ativa. Roda sem docker, rede ou root, e também no
job `voice-ice` do CircleCI. Para conferir no host sem mexer em nada:

```bash
sudo DRY_RUN=1 ICE_ENABLED=0 STATE_DIR="$(mktemp -d)" /usr/local/bin/axon-livekit-watchdog
```

## Segurança

O script lê as chaves do próprio `livekit.yaml` e as passa ao `lk` por
`LIVEKIT_API_KEY`/`LIVEKIT_API_SECRET`, nunca por argumento (argumentos
aparecem em `ps`). Nenhum segredo é copiado para o repositório, para as units
ou para o log. A reescrita do `livekit.yaml` preserva modo e dono do arquivo.
Roda como root porque precisa de `ip route` e `docker`.
