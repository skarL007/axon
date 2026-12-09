# Axon

**Self-hosted voice, video, watch parties, and chat — built for private groups and communities you own.**

Axon is a modern, open-source communication platform (Web PWA, Windows & macOS Desktop, and a turnkey **Portable Server** with a built-in Owner Admin Panel) licensed under **GNU AGPL-3.0-only**.

---

## Highlights

- **Voice & Video up to 4K** — Powered by LiveKit WebRTC with configurable bitrate/resolution presets (720p, 1080p, 1440p/2K, 4K), spatial/low-latency audio, and automatic NAT traversal (or optional LiveKit Cloud fallback).
- **Collaborative Multi-Link Watch Party** — Watch YouTube and compatible media streams together in sync with a shared collaborative playlist queue.
- **Group Study Mode** — Dedicated focus/study room layout alongside voice and chat.
- **Exclusive Picture-in-Picture Camera** — Keep a pinned video feed floating cleanly while chatting or switching channels.
- **1-F5 PWA Auto-Update** — Network-first HTML navigation + prompt-mode service worker guarantees instant updates on refresh without ever dropping active voice calls, Watch Parties, recordings, or uploads.
- **Axon Portable Server (`Axon-Servidor-<ver>.zip`)** — Host your own private Axon instance in minutes on Windows 10/11 (WSL2), Linux, or macOS with zero monthly fees:
  - **Guided 3-Step Creation Wizard & System Tray (`Axon Servidor.exe`)** — Identity & invite-only privacy by default, access mode (automatic Cloudflare Quick Tunnel, fixed Cloudflare Tunnel domain, or local-only), hardware-recommended stream quality, disk selector, and automated preflight check.
  - **Owner Admin Panel v2** — Local-only (`127.0.0.1:8095`) 5-tab console with strict SHA-256 CSP and zero external Python dependencies: Overview (live CPU/RAM sparklines & active call detector), People & Invites (with offline SVG QR Code), Network/Voice/Quality (with live Upload Bandwidth Calculator), 1-Click Verified SQLite Backups & Atomic Auto-Updates (SHA-256 + rollback), and Diagnostics & Live Logs.
  - **Hardened Containers** — `no-new-privileges:true`, `cap_drop: [ALL]`, `pids_limit: 256`, and non-root `user: 1000:1000` execution.
  - **Lightweight Legacy Migration Updater (`Migrar-Axon-Servidor.zip`)** — Upgrades older portable installations (~190 KB) while preserving 100% of accounts, messages, media, and `axon.conf`.

---

## Downloads (GitHub Releases)

Grab the latest builds directly from **[GitHub Releases](https://github.com/skarL007/axon/releases/latest)**:

| Package | Platform | Description |
| --- | --- | --- |
| **`Axon-Servidor-<ver>.zip`** | Windows 10/11 (x64), Linux (x64), macOS | Turnkey self-hosted portable server (`Axon Servidor.exe`, `axon.sh`, `.command`, Owner Admin Panel v2) |
| **`Migrar-Axon-Servidor.zip`** | Windows 10/11 (x64) | Lightweight migration updater for older portable server installs (preserves all data) |
| **`Axon-<ver>-win-x64.exe`** | Windows 10/11 (x64) | Desktop installer with auto-updates |
| **`Axon-<ver>-win-x64-portable.exe`** | Windows 10/11 (x64) | Standalone portable desktop client |
| **`Axon-<ver>-mac-<arch>.dmg` / `.zip`** | macOS (Apple Silicon & Intel) | Native macOS desktop client |

---

<a id="installation"></a>
## Quick Start

### Option 1 — Portable Server (Easiest, Windows / Linux / macOS)

1. Download **`Axon-Servidor-<ver>.zip`** from [GitHub Releases](https://github.com/skarL007/axon/releases/latest) and extract all files.
2. **Windows:** Double-click **`Axon Servidor.exe`** and follow the 3-step setup wizard.
   **Linux:** Run `bash axon.sh` (requires Docker Engine).
   **macOS:** Double-click **`Axon Servidor.command`** or run `bash axon.sh` (requires Docker Desktop or OrbStack).
3. Your private server starts automatically, creates your admin credentials + first invite link in `ACESSOS.txt`, and opens the local **Owner Admin Panel** (`http://127.0.0.1:8095`).

### Option 2 — Self-Host with Docker Compose (VPS / Linux Server)

```bash
git clone https://github.com/skarL007/axon.git
cd axon
cp .env.example .env
# Edit .env (set JWT_SECRET, DOMAIN, LIVEKIT_API_KEY, LIVEKIT_API_SECRET, etc.)
docker compose up -d --build
```

For production deployments with HTTPS reverse proxy or Cloudflare Tunnel, see `docker-compose.proxy.yml` and `docker-compose.cloudflare.yml`.

### Option 3 — Local Development

Requirements: **Node.js 24+**, **pnpm 10+**.

```bash
pnpm install
pnpm dev
```

Run tests and typechecks:

```bash
pnpm test
pnpm --filter @backspace/web exec tsc --noEmit
pnpm --filter @backspace/server exec tsc --noEmit
```

---

## Início Rápido (Português)

Quer criar o seu próprio servidor privado do **Axon** em casa, sem mensalidade?

1. Baixe o **`Axon-Servidor-<ver>.zip`** em **[GitHub Releases](https://github.com/skarL007/axon/releases/latest)** e clique com o botão direito → **Extrair tudo…**.
2. Abra o **`Axon Servidor.exe`** (Windows), **`Axon Servidor.command`** (macOS) ou rode `bash axon.sh` (Linux).
3. Siga o assistente guiado de 3 passos (nome do servidor, privacidade por convite, acesso via link público automático ou domínio fixo e pré-voo automático).
4. Ao finalizar, o **Painel Admin v2** abre automaticamente com o link para os amigos, **QR Code offline**, convites, calculadora de upload, backups SQLite em 1 clique e atualizações automáticas com rollback!

Já tem uma instalação antiga do Axon Servidor no Windows? Baixe o **`Migrar-Axon-Servidor.zip`** (~190 KB) na página de Releases para atualizar mantendo 100% das contas, mensagens e configurações.

---

## Releases & Packaging

See [`docs/RELEASE-GITHUB.md`](docs/RELEASE-GITHUB.md) for the complete guide to building the Portable Server, generating `latest-server.json`, and publishing a GitHub Release with `SHA256SUMS.txt`.

## Security

Please report security vulnerabilities privately via [GitHub Security Advisories](https://github.com/skarL007/axon/security/advisories/new). See [`SECURITY.md`](SECURITY.md) for details.

## License & Attribution

Axon is free software licensed under the **GNU Affero General Public License v3.0 (`AGPL-3.0-only`)** — see [`LICENSE`](LICENSE).

Derived from **Backspace** (Copyright © 2026 Jannis Braun, licensed under `AGPL-3.0-only`), substantially modified by Axon in 2026. All third-party notices and license attributions are documented in [`NOTICE`](NOTICE).
