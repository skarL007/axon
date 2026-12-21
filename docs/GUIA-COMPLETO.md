# Axon — Guia Completo (v1.8.9)

> **Plataforma de comunicação auto-hospedada de código aberto (GNU AGPL-3.0-only)** — Voz e Vídeo até 4K (LiveKit WebRTC), Watch Party colaborativo multi-link, Modo Estudo em Grupo, Monitor de Recursos (CPU/RAM/GPU), PWA com atualização em 1 F5, Desktop endurecido e Servidor Portátil em 1 clique.

**Versão em PDF editorial (10 páginas ilustradas):** [`Axon-Guia-Completo-v1.8.9.pdf`](Axon-Guia-Completo-v1.8.9.pdf)  
**Repositório oficial e Releases:** `https://github.com/skarL007/axon`

---

## Sumário

1. [Visão Geral & Ecossistema Axon](#1-visão-geral--ecossistema-axon)
2. [Arquitetura Técnica, Portas e Fluxos de Dados](#2-arquitetura-técnica-portas-e-fluxos-de-dados)
3. [Guia de Uso (Voz/Vídeo 4K, Watch Party, Modo Estudo, PiP e 1-F5 PWA)](#3-guia-de-uso-vozvídeo-4k-watch-party-modo-estudo-pip-e-1-f5-pwa)
4. [Instalação do Axon Servidor Portátil (Windows, Linux e macOS)](#4-instalação-do-axon-servidor-portátil-windows-linux-e-macos)
5. [Painel do Dono v2 (`http://127.0.0.1:8095`)](#5-painel-do-dono-v2-http1270018095)
6. [Painel Admin Integrado no App (`⚙️ › Administração › Instância`)](#6-painel-admin-integrado-no-app-️--administração--instância)
7. [Implantação em Produção (VPS / Linux e Docker Compose)](#7-implantação-em-produção-vps--linux-e-docker-compose)
8. [App Desktop Windows (Instalador vs. Portátil e Electron Fuses)](#8-app-desktop-windows-instalador-vs-portátil-e-electron-fuses)
9. [Atualizações Automáticas via GitHub Releases & `SHA256SUMS.txt`](#9-atualizações-automáticas-via-github-releases--sha256sumstxt)
10. [Segurança & Hardening (10 Domínios), FAQ e Licença AGPL-3.0](#10-segurança--hardening-10-domínios-faq-e-licença-agpl-30)

---

## 1. Visão Geral & Ecossistema Axon

O **Axon** entrega uma experiência moderna de comunicação em tempo real no seu próprio hardware — sem mensalidades, sem venda de dados e sem telemetria obrigatória. Cada grupo ou comunidade controla integralmente suas contas, mensagens, mídia, políticas de convite e limites de transmissão.

| Componente | Onde roda | Para quem serve |
| --- | --- | --- |
| **Web PWA** | Qualquer navegador moderno (desktop e celular, instalável na tela inicial) | Uso imediato sem instalar nada, com atualização em 1 F5 e suporte completo a voz/vídeo |
| **Axon Desktop** | Windows 10/11 x64 (Instalador NSIS ou executável Portátil) e macOS | Atalhos globais de voz (Push-to-Talk, silenciar), captura de áudio do sistema, bandeja e auto-update via GitHub Releases |
| **Axon Servidor Portátil** | PC doméstico Windows 10/11 (WSL2), Linux ou macOS | Quem quer subir um servidor privado completo em minutos com assistente guiado de 3 passos e Painel do Dono v2 |
| **Axon VPS / Docker Compose** | Servidor Linux em nuvem ou homelab 24/7 | Comunidades que precisam de disponibilidade contínua, domínio próprio (`https://axon.exemplo.com`), LiveKit SFU dedicado e backups cifrados |

---

## 2. Arquitetura Técnica, Portas e Fluxos de Dados

O Axon combina um monólito modular enxuto (Node.js 24 + Fastify + SQLite WAL + React/Vite SPA) com o servidor de mídia **LiveKit WebRTC SFU** e, no modo portátil, com um **Painel do Dono v2** local isolado em loopback.

```mermaid
flowchart LR
  subgraph Clientes["Clientes"]
    Web["Web PWA (Desktop / Mobile)"]
    Desk["Axon Desktop (Electron)"]
  end

  subgraph Borda["Borda HTTPS"]
    Edge["Cloudflare Tunnel / Caddy / Proxy Reverso"]
  end

  subgraph Host["Servidor Axon"]
    App["Axon App (:3000 — API REST, WebSocket, SPA)"]
    SQLite["SQLite WAL + Uploads (/app/data)"]
    LiveKit["LiveKit SFU (:7880 sinalização · :7881 TCP · UDP WebRTC)"]
    Painel["Painel do Dono v2 (127.0.0.1:8095)"]
  end

  subgraph GitHub["GitHub Releases (skarL007/axon)"]
    Feed["latest-server.json · latest.yml · SHA256SUMS.txt"]
  end

  Web -->|"HTTPS / WSS"| Edge
  Desk -->|"HTTPS / WSS"| Edge
  Edge --> App
  Edge --> LiveKit
  App <--> SQLite
  App <-->|"Tokens & Salas"| LiveKit
  Painel <-->|"Admin local / Saúde"| App
  Painel -->|"Atualização SHA-256"| Feed
  Desk -->|"Auto-update"| Feed
```

### Mapa de Portas e Protocolos

| Serviço | Porta padrão | Exposição | Função |
| --- | --- | --- | --- |
| **Axon App** | `3000/TCP` | Interna (`127.0.0.1` ou rede Docker) | API REST (`/api/*`), WebSocket de chat/presença, uploads `tus` e frontend SPA/PWA |
| **Caddy / Proxy Reverso** | `80/TCP`, `443/TCP` | Pública (HTTPS) | Terminação TLS automática, cabeçalhos de segurança e roteamento HTTP/WSS |
| **LiveKit SFU (sinalização)** | `7880/TCP` | Via Proxy HTTPS/WSS (`wss://lk.exemplo.com`) | Sinalização WebRTC de salas de voz, vídeo e compartilhamento de tela |
| **LiveKit SFU (mídia)** | `7881/TCP` + faixa UDP (`50000–60000/UDP`) | Pública (ou relay via TURN/Cloudflare) | Fluxo de áudio/vídeo WebRTC de baixa latência |
| **Caddy Local (Portátil)** | `8090/TCP` | **Exclusivamente `127.0.0.1`** | Acesso local ao app web/API via Caddy no Axon Servidor Portátil |
| **Painel do Dono v2 (Portátil)** | `8095/TCP` | **Exclusivamente `127.0.0.1`** | Console local de administração, backups, diagnósticos e atualizações 1-clique |

---

## 3. Guia de Uso (Voz/Vídeo 4K, Watch Party, Modo Estudo, PiP e 1-F5 PWA)

### Voz, Vídeo e Transmissão de Tela até 4K / 120 fps
- **Controle granular por transmissão:** escolha resolução (`720p`, `1080p`, `1440p/2K`, `4K`), taxa de quadros (`30`, `60`, `120 fps`), codec e bitrate máximo respeitando os limites configurados pelo administrador da instância.
- **Qualidade de áudio:** supressão de ruído **RNNoise** local via WebAssembly, ajuste de volume individual por participante, detecção de fala, e captura nativa de áudio do sistema no Windows Desktop.
- **Inspetor de conexão ao vivo:** visualize latência (RTT), perda de pacotes, bitrate e codec diretamente na barra de chamada.

### Watch Party Colaborativo Multi-Link
- Qualquer participante autorizado na sala de voz pode abrir o **Watch Party** e adicionar múltiplos links (YouTube e streams compatíveis) em uma **fila colaborativa sincronizada**.
- Cada item da fila exibe **quem adicionou o vídeo**, com controles sincronizados de play/pause, busca de tempo (seek), próximo item e volume independente da voz dos amigos.

### Modo Estudo em Grupo
- Ative o **Modo Estudo** para alternar o canal para uma interface limpa de foco coletivo com cronômetro Pomodoro compartilhado, objetivos de sessão e rádio ambiente opcional, sem sair da chamada.

### Câmera Exclusiva Picture-in-Picture (PiP)
- Fixe o vídeo de um participante em modo **Picture-in-Picture exclusivo**, mantendo a câmera visível e flutuante enquanto você navega por canais de texto, responde mensagens ou consulta outros espaços.

### Auto-Update PWA em 1 F5 (Sem Derrubar Chamadas)
- O Service Worker opera em modo **prompt** com navegação HTML *network-first* e bloqueio cooperativo via **Web Locks** (`voiceSessionLock`).
- Quando uma nova versão é publicada no servidor:
  - Se você estiver ocioso, um único **F5** (ou clique no aviso discreto) carrega a versão nova imediatamente.
  - Se você estiver em **chamada de voz/DM, Watch Party, gravação ou transferência ativa de arquivo**, o Axon segura a recarga automática até o fim da atividade e oferece um botão opcional para atualizar quando quiser.

### Monitor Discreto de Recursos (CPU, RAM e GPU — Sistema vs. Axon)
- **No App Windows Desktop:** fica ativo por padrão na barra superior exibindo em tempo real o uso total da máquina separado da parcela isolada do próprio Axon (`Sistema / Axon`), além de popover com VRAM, histórico em sparkline, divisão por módulo (`ui`, `gpu`, `main`, `utility`, `other`) e dicas contextuais.
- **No Navegador (Web PWA):** navegadores bloqueiam leitura global de hardware do sistema operacional por segurança; por isso o indicador é opcional (desligado por padrão) e mostra **FPS + Memória JS (Heap)** em pílula flutuante no canto inferior direito quando ativado em **⚙️ Configurações › Aparência › Monitor discreto de recursos**.

---

## 4. Instalação do Axon Servidor Portátil (Windows, Linux e macOS)

O **Axon Servidor Portátil** empacota o servidor completo (Axon App + SQLite + LiveKit + Painel do Dono v2) sem exigir configuração manual de Docker ou Linux.

### Requisitos Recomendados

| Recurso | Mínimo (até 10 pessoas em voz / 720p) | Recomendado (grupos ativos / 1080p–4K) |
| --- | --- | --- |
| **Sistema** | Windows 10/11 64 bits (WSL2), Linux x64 (Docker) ou macOS (Docker Desktop / OrbStack) | Windows 11 64 bits ou Linux 64 bits |
| **RAM livre** | 4 GB | 8 GB ou mais |
| **Disco livre** | 4 GB | 10 GB+ (SSD recomendado para SQLite e mídia) |
| **Upload de internet** | 10 Mbps | 35–100+ Mbps (para transmissões 1080p60/4K multiusuário) |

### Passo a Passo no Windows (`Axon Servidor.exe`)

1. Baixe **[`Axon-Servidor-1.8.9.zip`](https://github.com/skarL007/axon/releases/download/v1.8.9/Axon-Servidor-1.8.9.zip)** (ou acesse [`releases/latest`](https://github.com/skarL007/axon/releases/latest)).
2. Clique com o botão direito no `.zip` → **Extrair tudo…** para uma pasta própria (ex.: `C:\Users\Voce\Axon-Servidor` ou em outro disco `D:\Axon-Servidor`).
3. Abra **`Axon Servidor.exe`** (ícone oficial do Axon). Na primeira execução, o **Assistente Guiado de 3 Passos** é exibido:
   - **Passo 1 — Identidade & Privacidade:** defina o nome do servidor (ex.: `meu-servidor`) e escolha se novas contas entram **somente por convite** (padrão recomendado) ou cadastro aberto.
   - **Passo 2 — Acesso & Rede:** escolha entre:
     - *Link público automático* (Cloudflare Quick Tunnel — sem abrir portas no roteador);
     - *Domínio fixo* (Cloudflare Tunnel com token próprio, ex.: `https://axon.exemplo.com`);
     - *Somente rede local* (LAN/localhost).
   - **Passo 3 — Hardware, Qualidade & Pré-voo:** selecione o disco de instalação, escolha o perfil de qualidade de transmissão recomendado para sua banda e acompanhe a checagem automática de WSL2/disco/rede.
4. Ao concluir, o servidor inicia em segundo plano, o ícone do Axon permanece na **bandeja do sistema** (menu rápido: *Abrir Painel do Dono*, *Abrir Axon*, *Reiniciar*, *Atualizar*, *Desligar*), o arquivo **`ACESSOS.txt`** (permissão `600`) guarda o endereço e as credenciais iniciais do administrador (`admin`), e o **Painel do Dono v2** abre em `http://127.0.0.1:8095`.

### Linux e macOS

```bash
unzip Axon-Servidor-1.8.9.zip -d axon-servidor
cd axon-servidor
# Linux (ou macOS via Terminal; no macOS também há duplo clique em "Axon Servidor.command")
bash axon.sh
```

Comandos úteis de linha de comando:
- **Windows:** `Axon.ps1 -Atualizar` · `Desligar Axon.cmd` · `Zerar Axon.cmd`
- **Linux / macOS:** `./axon.sh iniciar` · `./axon.sh parar` · `./axon.sh atualizar` · `./axon.sh status`

---

## 5. Painel do Dono v2 (`http://127.0.0.1:8095`)

O **Painel do Dono v2** roda exclusivamente em `127.0.0.1:8095` (inacessível pela internet), com CSP SHA-256 estrita e zero dependências externas em Python. Ele organiza toda a operação do servidor portátil em **5 abas**:

1. **Visão Geral**
   - Status em tempo real dos containers (`axon`, `livekit`, túnel), tempo de atividade, versão instalada e link público atual com botão de cópia em 1 clique.
   - **Sparklines ao vivo de CPU e RAM** + **Detector de chamadas ativas** (avisa antes de reiniciar ou atualizar enquanto alguém estiver em chamada).
2. **Pessoas & Convites**
   - Lista de usuários cadastrados, criação/revogação de links de convite com limite de uso e expiração.
   - **QR Code SVG 100% offline** para amigos entrarem direto pelo celular sem digitar URLs longas.
3. **Rede, Voz & Qualidade**
   - Alternância segura entre modo local, Cloudflare Quick Tunnel e domínio fixo.
   - **Calculadora de Banda de Upload ao Vivo:** informe sua velocidade de upload (Mbps) e número de espectadores para receber o preset ideal de resolução/FPS/bitrate.

| Qualidade de Transmissão | Bitrate médio por stream | Upload sugerido (3 espectadores) | Upload sugerido (6 espectadores) |
| --- | --- | --- | --- |
| **720p · 30 fps** | 2,5 Mbps | ~8 Mbps | ~16 Mbps |
| **1080p · 60 fps** | 6,0 Mbps | ~18 Mbps | ~36 Mbps |
| **1440p (2K) · 60 fps** | 10,0 Mbps | ~30 Mbps | ~60 Mbps |
| **4K · 60 fps** | 18,0 Mbps | ~54 Mbps | ~108 Mbps |

4. **Backups & Atualizações**
   - **Backups SQLite em 1 clique** (WAL-safe com verificação `PRAGMA integrity_check`) e restauração segura.
   - Verificação e aplicação de **atualizações em 1 clique** direto do GitHub Releases (`skarL007/axon`) com conferência SHA-256 e rollback automático.
5. **Diagnóstico & Serviços**
   - Visualização ao vivo dos logs dos containers (com redação automática de tokens/segredos), exportação de pacote de diagnóstico seguro e controles de reinício individual de serviços.

---

## 6. Painel Admin Integrado no App (`⚙️ › Administração › Instância`)

Além do Painel do Dono v2 (exclusivo do Servidor Portátil local), **toda instância Axon** — seja Portátil ou VPS em nuvem — traz um **Painel Admin completo embutido dentro do próprio aplicativo** para qualquer conta com permissão `Administrador`.

### Como Acessar
- **Atalho 1-clique na barra lateral (Desktop e Web):** contas com permissão `Administrador` (`user.isAdmin === true`) veem um ícone de **escudo** fixado na barra lateral esquerda que abre diretamente a administração da instância (com indicador visual quando há atualização disponível).
- **Via Configurações (Web ou Desktop):** clique no ícone de engrenagem **⚙️ Configurações** (canto inferior esquerdo, ao lado do seu nome) → na barra lateral esquerda, role até **Administração** → clique em **Instância**.
- **No Celular (PWA):** toque na aba **Você** (barra inferior) → toque no ícone **⚙️** → selecione **Instância**.

### As 8 Seções Administrativas Integradas

| Aba | O que você configura |
| --- | --- |
| **1. Geral** | Nome da instância, visibilidade/descoberta de espaços (*Somente por convite*, *Local* ou *Diretório global*), chave de busca de GIFs (Klipy) e exibição de cartões da página Axon |
| **2. Cadastro** | Ativar/desativar cadastro público e cadastro federado; criar, acompanhar e arquivar **Links de convite** (`+ Criar link`) |
| **3. Federação** | Aprovar ou rejeitar pedidos de pareamento (*peering*) de outras instâncias Axon (aprovação manual por padrão: `autoAcceptPeering = 0`), consultar status de conexões |
| **4. Streaming** | Definir limites globais de resolução, FPS e bitrate para transmissão de tela e câmera (protegendo a banda da instância) |
| **5. Armazenamento** | Configurar limite máximo de tamanho de upload (`tus`), cota de anexos e política de retenção |
| **6. Usuários** | Listar todas as contas da instância, filtrar por papel/origem, promover ou remover administradores, gerenciar emblemas, redefinir senhas e remover contas |
| **7. Atualizações** | Exibe a versão e commit em execução, consulta automaticamente a última release em `github.com/skarL007/axon` (quando `BACKSPACE_UPDATE_CHECK=true`) e mostra comandos de atualização |
| **8. Diga oi (Telemetria)** | Controle 100% opt-in (desligado por padrão) com pré-visualização exata do payload JSON antes de qualquer envio |

*(Quando o Desktop está conectado a um Servidor Portátil local, aparece também a aba extra **Servidor** para status rápido da instância local.)*

### Diferença entre os Dois Painéis

| Aspecto | Painel Admin Integrado (`⚙️ › Instância`) | Painel do Dono v2 (`127.0.0.1:8095`) |
| --- | --- | --- |
| **Disponível em** | VPS Linux, Docker Compose **e** Servidor Portátil | Exclusivo do **Axon Servidor Portátil** |
| **Onde abre** | Dentro do próprio Axon (PC e celular, via HTTPS) | Somente na máquina hospedeira (`127.0.0.1`) |
| **Foco principal** | Usuários, convites, cadastro, limites de streaming, federação, armazenamento e status de versão | Infraestrutura do host: túneis/domínio, CPU/RAM, LiveKit, backups SQLite em 1 clique, logs e auto-update do servidor |

---

## 7. Implantação em Produção (VPS / Linux e Docker Compose)

Para rodar o Axon 24/7 em uma VPS Linux (Ubuntu/Debian com Docker Engine e Compose v2):

### 1. Preparação e Configuração

```bash
git clone https://github.com/skarL007/axon.git
cd axon
cp .env.example .env
chmod 600 .env
```

Edite `.env` com valores fortes gerados aleatoriamente (`openssl rand -hex 32`):
- `DOMAIN=axon.exemplo.com`
- `JWT_SECRET=<64-hex-aleatorio>`
- `LIVEKIT_API_KEY` e `LIVEKIT_API_SECRET` (alinhados com `livekit.yaml`, também `chmod 600`)
- `BACKSPACE_UPDATE_CHECK=true` (ativa verificação de releases no Painel Admin)

### 2. Modos de Subida

```bash
# Modo padrão com Caddy automático (portas 80/443 + LiveKit)
COMPOSE_PROFILES=voice docker compose up -d --build

# Atrás de proxy reverso existente (Nginx / Traefik / Caddy externo)
docker compose -f docker-compose.yml -f docker-compose.proxy.yml up -d --build

# Com Cloudflare Tunnel (sem expor portas 80/443 diretamente)
docker compose -f docker-compose.yml -f docker-compose.cloudflare.yml up -d --build
```

### 3. Backups WAL-Safe e Rollback

Nunca copie um arquivo SQLite ativo apenas com `cp` sob escrita intensa. Use `.backup` ou `VACUUM INTO` com checagem de integridade:

```bash
sqlite3 ./data/backspace.db ".backup '/var/backups/axon/axon-$(date +%Y%m%d-%H%M%S).db'"
sqlite3 /var/backups/axon/axon-*.db "PRAGMA integrity_check;"
```

Antes de atualizar a imagem em produção, mantenha a tag anterior salva (`docker tag axon:latest axon:rollback`) para rollback instantâneo caso `GET /api/health` não responda `HTTP 200`.

---

## 8. App Desktop Windows (Instalador vs. Portátil e Electron Fuses)

O **Axon Desktop** (Windows 10/11 x64) é distribuído em dois formatos oficiais no GitHub Releases:

| Formato | Arquivo | Quando escolher | Como atualiza |
| --- | --- | --- | --- |
| **Instalador (NSIS)** | `Axon-1.8.9-win-x64.exe` | Uso diário no seu PC (atalhos no Menu Iniciar, protocolo `axon://`, inicialização automática opcional) | Automático via `latest.yml` no GitHub Releases |
| **Portátil** | `Axon-1.8.9-win-x64-portable.exe` | Sem instalação, pendrive ou PC compartilhado | Automático integrado via `latest-portable.yml` (versões `1.8.0` ou anteriores podem migrar uma única vez com `Atualizar-Axon-Portatil.zip`) |

### Segurança Embutida no Desktop
- **Electron Fuses travados no build:** `RunAsNode=off`, `EnableNodeCliInspectArguments=off` e `OnlyLoadAppFromAsar=on` impedem injeção de código e execução como Node arbitrário.
- **IPC fail-closed:** todos os canais sensíveis validam `senderFrame === topFrame` da janela principal; `set-instance-url` e `recovery-action` aceitam exclusivamente suas páginas locais empacotadas.
- **Proteção contra keylogging:** atalhos globais de voz (`uIOhook`) aceitam no máximo 6 ações de voz permitidas e validam tipos/faixas antes de iniciar.
- **Navegação e permissões isoladas:** `will-navigate` e `will-redirect` aplicam política estrita de origem; permissões de microfone/câmera só são concedidas à origem conectada.

---

## 9. Atualizações Automáticas via GitHub Releases & `SHA256SUMS.txt`

Todo o fluxo de entrega do Axon (`v1.8.3+`) usa o **GitHub Releases** de `skarL007/axon` como fonte única de verdade:

1. **Consulta do manifesto:** o atualizador lê `latest-server.json` (Servidor Portátil) ou `latest.yml` / `latest-portable.yml` (Desktop) apenas sob `https://github.com/skarL007/axon/releases/` (rejeitando domínios fora da allowlist, portas diferentes de 443, `userinfo` e traversal `..` / `%2e%2e`).
2. **Download seguro por hop:** redirecionamentos (`302`) são validados **salto por salto** contra `github.com/skarL007/axon/releases/`, `objects.githubusercontent.com` e `release-assets.githubusercontent.com`.
3. **Verificação criptográfica:** o hash **SHA-256** (servidor) ou **SHA-512** (desktop) do arquivo baixado é conferido antes de qualquer substituição.
4. **Aplicação inteligente (Servidor Portátil):**
   - Se o commit do backend não mudou (`compatibleServerCommits`), aplica somente o **Web Delta (~9 MB)** em segundos.
   - Se o backend mudou, faz backup WAL-safe do SQLite, carrega a nova imagem, valida `/api/health` e executa **rollback automático** em caso de falha.
5. **Verificação manual (`SHA256SUMS.txt`):** qualquer usuário pode auditar os binários baixados comparando `Get-FileHash` (PowerShell) ou `sha256sum -c` (Linux/macOS) com `SHA256SUMS.txt` da release.

---

## 10. Segurança & Hardening (10 Domínios), FAQ e Licença AGPL-3.0

### Resumo dos 10 Domínios Endurecidos (`v1.8.9`)

1. **Autenticação & RBAC:** bloqueio de escrita em `homeUserId`, prova S2S `attachProof` em cadastro federado, limpeza atômica de cargos ao remover membros, checagem estrita de `VIEW_CHANNEL`, overrides de categoria e chamadas DM federadas.
2. **Federação & Peering:** `autoAcceptPeering = 0` por padrão, handshake mútuo com HMAC-SHA256, sem reset DoS de peers ativos, sync de perfis escopado a relacionamentos vivos e resposta `401` uniforme.
3. **Anti-SSRF & DNS Rebinding:** `pinnedHttpFetch()` resolve o DNS uma vez, bloqueia IPs privados/link-local/metadata, fixa o IP validado mantendo `Host` e TLS SNI, e mantém `AbortSignal` ativo durante toda a leitura do corpo contra ataques tarpit.
4. **Proteção contra DoS (HTTP, WebSocket & Mídia):** `415` imediato em corpos inesperados, token-bucket de frames WS pré-parse + corte de backpressure em 4 MiB, validação estrita de `tus uploadId` (32 hex), semáforo em `sharp`/`ffmpeg` e isolamento de SVG/XML como `attachment`.
5. **Segurança Web (XSS & Sessões):** sanitização estrita `http:`/`https:` em todos os embeds e ações externas, allowlist HTTPS cross-origin de iframes (`youtube-nocookie`, `vimeo`, `spotify`) com `sandbox` e `no-referrer`, e limpeza total de JWT local, JWTs federados (`backspace_instances*`), rascunhos, fila pendente e IndexedDB no logout/exclusão.
6. **Electron Desktop:** Fuses ativados, IPC fail-closed por frame/origem, limite estrito de keybinds, bloqueio de redirecionamentos não autorizados e resolução absoluta de binários no `System32`.
7. **Painel do Dono v2 & Scripts Shell:** parser `.env` não executável (sem `source`), segredos sem exposição em `argv`, `chmod 600` obrigatório, proteção contra quebra de linha Unicode (`U+0085`/`U+2028`/`U+2029`) e redação limitada contra ReDoS.
8. **Instalador Windows & Migrador:** checagem de reparse-points/junctions e dono SID, ACL restritiva, verificação dupla de SHA-256 antes e após cópia, sem `Unblock-File -Recurse`.
9. **Containers & Runtime:** `no-new-privileges:true`, `cap_drop: [ALL]`, `pids_limit: 256`, execução non-root (`uid 1000`), `chown -h` seguro contra symlinks no `docker-entrypoint.sh`.
10. **Cadeia de Suprimentos & Privacidade:** GitHub Secret Scanning, Push Protection, Dependabot, branch protection em `main`, zero telemetria por padrão e distribuição 100% verificável via `SHA256SUMS.txt`.

### Solução de Problemas (FAQ Rápido)

- **Não consigo criar conta na instância:** por padrão, o Axon inicia em modo **Somente por convite**. Peça um link de convite ao administrador (em `⚙️ › Administração › Instância › Cadastro` ou no Painel do Dono v2 → `Pessoas & Convites`).
- **O botão "Baixar" no app abre links do GitHub Releases:** quando a instância não hospeda instaladores locais em `/desktop/`, o Axon oferece links diretos 1-clique da versão atual direto do GitHub Releases (`github.com/skarL007/axon/releases`).
- **Erro de áudio/vídeo em chamada atrás de firewall restrito:** verifique se as portas WebRTC (`7880/TCP` via WSS, `7881/TCP` e faixa UDP configurada no `livekit.yaml`) estão liberadas ou utilize LiveKit Cloud / Cloudflare Tunnel.
- **No Windows, o WSL2 não está instalado:** o `Axon Servidor.exe` detecta automaticamente a ausência do WSL2 e orienta a ativação em 1 passo (requer elevação administrativa e reinicialização única do Windows).
- **Onde encontro minhas credenciais iniciais do Servidor Portátil?** Na pasta onde o servidor foi extraído, dentro do arquivo `ACESSOS.txt` (criado com permissão restrita ao seu usuário).

### Licença & Atribuição

O Axon é software livre licenciado sob a **GNU Affero General Public License v3.0 (`AGPL-3.0-only`)** — consulte [`LICENSE`](../LICENSE) e [`NOTICE`](../NOTICE). Derivado do Backspace (Copyright © 2026 Jannis Braun, `AGPL-3.0-only`), substancialmente modificado e estendido pelo projeto Axon em 2026.
