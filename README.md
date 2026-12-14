<p align="center">
  <img src="assets/social-preview.png" alt="Axon — Group chat that lives on your own hardware" width="680" />
</p>

<p align="center">
  <a href="https://github.com/skarL007/axon/releases/latest"><img src="https://img.shields.io/badge/version-v1.8.11-0284C7?style=for-the-badge" alt="Version v1.8.11" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-GNU%20AGPL--3.0-7C3AED?style=for-the-badge" alt="License GNU AGPL-3.0" /></a>
  <img src="https://img.shields.io/badge/platforms-Windows%20%C2%B7%20Linux%20%C2%B7%20macOS%20%C2%B7%20Web%20PWA-1E293B?style=for-the-badge" alt="Platforms" />
  <a href="SECURITY.md"><img src="https://img.shields.io/badge/security-Hardened%20%C2%B7%20Zero%20Telemetry-059669?style=for-the-badge" alt="Hardened Zero Telemetry" /></a>
</p>

<p align="center">
  <a href="#quick-start">Quick Start</a> &nbsp;·&nbsp;
  <a href="#início-rápido-português">Início Rápido PT-BR</a> &nbsp;·&nbsp;
  <a href="#downloads-v1811">Downloads</a> &nbsp;·&nbsp;
  <a href="#architecture">Architecture</a> &nbsp;·&nbsp;
  <a href="#security--hardening">Security</a> &nbsp;·&nbsp;
  <a href="docs/Axon-Guia-Completo-v1.8.9.pdf">Guia Completo PDF</a>
</p>

---

**Axon** is an open-source, self-hosted communication platform for private groups and communities you own — delivering **voice & video up to 4K**, **collaborative multi-link Watch Parties**, **Group Study Mode**, **installable Web PWA**, **hardened Desktop apps**, and a turnkey **1-Click Portable Server** with a built-in **Owner Admin Panel v2**. Licensed under **GNU AGPL-3.0-only** with zero mandatory telemetry.

---

## Highlights & Capabilities

- **Voice, Video & Screen Sharing up to 4K / 120 fps (with WASAPI Audio Isolation)** — Powered by LiveKit WebRTC SFU with per-stream codec, bitrate, and resolution presets (`720p`, `1080p`, `1440p/2K`, `4K`), RNNoise suppression, Windows per-process WASAPI loopback isolation (excluding Axon's own voice audio from screen/window shares to eliminate voice echo), browser anti-echo mode, live connection telemetry, and NAT traversal (or optional LiveKit Cloud fallback).
- **10 Shipped Languages with Persistent Guest & Launcher Selector** — Complete translations in **English, Português (BR), Español, Français, Deutsch, Italiano, 日本語, 한국어, Русский, and 中文** with a frosted-glass language switcher directly on invite/guest/login pages and the Desktop Launcher picker, synced seamlessly across Web and Desktop.
- **Opt-In Guest Join Without Login** — Admins and Portable Server owners can opt-in per invite link to allow invited guests to enter immediately with a custom nickname or generated random nickname (zero password required; fail-closed by default).
- **Collaborative Multi-Link Watch Party** — Watch YouTube and compatible media links in sync inside any voice channel, with a shared collaborative playlist queue and attribution showing who added each video.
- **Group Study Mode** — Dedicated low-distraction focus/study room layout with synchronized timers, ambient audio controls, and clean presence alongside text and voice.
- **Exclusive Picture-in-Picture (PiP) Camera** — Keep a pinned video feed floating cleanly over chat while browsing channels or switching spaces.
- **Discreet & Intelligent Resource Monitor (CPU / RAM / GPU)** — Live top-bar telemetry pill & obsidian glass popover comparing total machine load against Axon's own isolated share (CPU %, RAM MB & %, Windows WDDM GPU & VRAM %, and per-module process breakdown) with smart optimization tips.
- **1-Click Instance Admin & Owner Server Panel Integration** — Server admins get a dedicated shield shortcut directly in the workspace rail opening **Instance Settings** (in addition to `⚙️ › Administration › Instance`), plus a direct directional button in **Instance Settings** that opens the local **Owner Admin Panel v2** (`http://127.0.0.1:8095`) on Portable Server hosts.
- **Live25D Interactive Axo Mascot & 3-Act Glass Capsule Loading** — High-polish 60fps 2.5D neural axolotl companion (`Live25D v13`), edge-to-edge Desktop Launcher experience (`splash.html`, `860×596` login frame, compact server picker & recovery), and synchronized Variation C boot ceremony.
- **1-F5 PWA Auto-Update** — Network-first HTML navigation combined with a prompt-mode Service Worker and Web Lock guard ensures fresh deploys apply cleanly on a single refresh without ever dropping an active voice call, Watch Party, recording, or file transfer.
- **Opt-In Federation (`autoAcceptPeering = 0`)** — Connect independently hosted Axon instances when desired, with mutual HMAC-SHA256 peering, explicit admin approval by default, and per-remote isolated credentials.
- **Unified Stream Volume & Perceptual Auto-Ducking (Viewers + Sharers)** — On-screen volume slider, mute, and quick attenuation popover across Grid, Stage, Mini-Window, and PiP for both viewers and sharers: browser tab sharing uses `suppressLocalAudioPlayback` for zero-echo local monitoring/ducking (with 1-click guidance to switch to Tab or Axon Desktop when browser sandboxing restricts Window/Full-Screen mixer access), while **Axon Desktop on Windows** modulates `ISimpleAudioVolume` locally with real-time float32 PCM compensation so viewers continue hearing un-ducked full-volume audio.
- **Axon Portable Server (`Axon-Servidor-1.8.11-Setup.exe` / `Axon-Servidor-1.8.11.zip`)** — Host a complete private server in minutes on Windows 10/11 (WSL2), Linux, or macOS with zero monthly fees:
  - **Guided 3-Step Setup Wizard & System Tray (`Axon Servidor.exe`)** — Server name and invite-only privacy by default, access mode (automatic Cloudflare Quick Tunnel, fixed Cloudflare Tunnel domain, or local-only), hardware-matched stream quality presets, disk picker, and preflight checks.
  - **Owner Admin Panel v2 (`http://127.0.0.1:8095`)** — Local-only 5-view console (**Visão Geral**, **Pessoas & Convites**, **Rede, Voz & Qualidade**, **Backups & Atualizações**, **Diagnóstico & Serviços**) with strict SHA-256 CSP, zero third-party Python dependencies, offline SVG QR Code invites, Upload Bandwidth Calculator, live CPU/RAM sparklines, active call detector, 1-click verified SQLite backups, and atomic auto-updates.
- **Hardened Multiplatform Desktop App (Windows, macOS & Linux)** — Built publicly via GitHub Actions (`.github/workflows/release.yml`) with Electron Fuses (`RunAsNode=off`, `EnableNodeCliInspectArguments=off`, `OnlyLoadAppFromAsar=on`), fail-closed IPC origin/frame checks, strict protocol handling (`axon://`), SLSA build provenance attestations, and automatic updates directly via GitHub Releases.

---

## Architecture

```mermaid
flowchart LR
  subgraph Clients["Clients (Web PWA & Desktop)"]
    PWA["Web PWA (1-F5 Auto-Update)"]
    Desktop["Axon Desktop (Electron + Fuses)"]
  end

  subgraph Edge["HTTPS Edge"]
    Proxy["Cloudflare Tunnel / Caddy Reverse Proxy"]
  end

  subgraph Server["Axon Server Host (Portable WSL2 / Docker / VPS)"]
    App["Axon App (Fastify API + WebSocket + SPA)"]
    DB["SQLite WAL + Media Storage"]
    LK["LiveKit WebRTC SFU (Voice / 4K Video)"]
    Panel["Owner Admin Panel v2 (127.0.0.1:8095)"]
  end

  subgraph Releases["GitHub Releases (skarL007/axon)"]
    Feed["latest-server.json · latest.yml · SHA256SUMS.txt"]
  end

  PWA -->|"HTTPS / WSS"| Proxy
  Desktop -->|"HTTPS / WSS"| Proxy
  Proxy -->|"HTTP / WS :3000"| App
  Proxy -->|"WSS / WebRTC :7880"| LK
  App <--> DB
  App <-->|"SFU Tokens & Rooms"| LK
  Panel <-->|"Local Admin & Health"| App
  Panel -->|"1-Click SHA-256 Update"| Feed
  Desktop -->|"Auto-Update Feed"| Feed
```

---

## Downloads (`v1.8.11`)

All official builds are published exclusively on **[GitHub Releases](https://github.com/skarL007/axon/releases/latest)** with unified `SHA256SUMS.txt` checksums and GitHub Build Provenance Attestations:

| Package | Platform | Description |
| --- | --- | --- |
| **[`Axon-Servidor-1.8.11-Setup.exe`](https://github.com/skarL007/axon/releases/latest/download/Axon-Servidor-1.8.11-Setup.exe)** | Windows 10/11 (x64) | Complete 1-click Windows installer for Axon Portable Server (creates desktop shortcuts + Owner Admin Panel v2) |
| **[`Axon-Servidor-1.8.11.zip`](https://github.com/skarL007/axon/releases/latest/download/Axon-Servidor-1.8.11.zip)** | Windows 10/11 (x64), Linux (x64), macOS | Complete turnkey Portable Server archive (`Axon Servidor.exe`, `axon.sh`, `Axon Servidor.command`, Owner Admin Panel v2, `LICENSE`, `NOTICE`) |
| **[`Axon-Servidor.exe`](https://github.com/skarL007/axon/releases/latest/download/Axon-Servidor.exe)** | Windows 10/11 (x64) | Standalone Windows launcher & System Tray controller (`FileVersion 1.8.11.0`) |
| **[`Migrar-Axon-Servidor.zip`](https://github.com/skarL007/axon/releases/latest/download/Migrar-Axon-Servidor.zip)** | Windows 10/11 (x64) | Lightweight legacy migration updater for older Portable Server installs (preserves 100% of accounts, messages, media, and `axon.conf`) |
| **[`Axon-1.8.11-win-x64.exe`](https://github.com/skarL007/axon/releases/latest/download/Axon-1.8.11-win-x64.exe)** | Windows 10/11 (x64) | Desktop NSIS installer with automatic updates via `latest.yml` and native WASAPI loopback/ducking |
| **[`Axon-1.8.11-win-x64-portable.exe`](https://github.com/skarL007/axon/releases/latest/download/Axon-1.8.11-win-x64-portable.exe)** | Windows 10/11 (x64) | Standalone portable Desktop client with self-update via `latest-portable.yml` |
| **[`Axon-1.8.11-mac-arm64.dmg`](https://github.com/skarL007/axon/releases/latest/download/Axon-1.8.11-mac-arm64.dmg)** / **[`x64`](https://github.com/skarL007/axon/releases/latest/download/Axon-1.8.11-mac-x64.dmg)** | macOS 12+ (Apple Silicon & Intel) | Desktop `.dmg` bundles (ad-hoc signed after Electron Security Fuses) |
| **[`Axon-1.8.11-linux-x86_64.AppImage`](https://github.com/skarL007/axon/releases/latest/download/Axon-1.8.11-linux-x86_64.AppImage)** / **[`.deb`](https://github.com/skarL007/axon/releases/latest/download/Axon-1.8.11-linux-amd64.deb)** | Linux (x64 & ARM64) | Desktop AppImage & Debian/Ubuntu packages |
| **[`Atualizar-Axon-Portatil.zip`](https://github.com/skarL007/axon/releases/latest/download/Atualizar-Axon-Portatil.zip)** | Windows 10/11 (x64) | One-off updater helper for legacy portable Desktop builds (`1.8.0` and earlier) |
| **[`SHA256SUMS.txt`](https://github.com/skarL007/axon/releases/latest/download/SHA256SUMS.txt)** | All platforms | Canonical SHA-256 digest manifest covering every release artifact |

### Verifying Checksums, Provenance & SmartScreen / Gatekeeper

Axon is community-funded open source and does not yet pay for a commercial Windows EV Authenticode certificate or Apple Developer ID notarization, so **Windows SmartScreen** or **macOS Gatekeeper** may show an "Unknown publisher" prompt on first launch. Every official artifact is verifiable before execution:

**Windows (PowerShell — SHA-256 + GitHub Attestation):**

```powershell
# Compare any downloaded file against SHA256SUMS.txt
Get-FileHash .\Axon-Servidor-1.8.11-Setup.exe -Algorithm SHA256
Select-String -Path .\SHA256SUMS.txt -Pattern "Axon-Servidor-1.8.11-Setup.exe"

# Optional: verify cryptographic SLSA build provenance for Desktop CI builds
gh attestation verify .\Axon-1.8.11-win-x64.exe --repo skarL007/axon
```

**Linux / macOS:**

```bash
sha256sum -c --ignore-missing SHA256SUMS.txt
gh attestation verify ./Axon-1.8.11-linux-x86_64.AppImage --repo skarL007/axon
```

---

<a id="installation"></a>
## Quick Start

### Option 1 — Axon Portable Server (1-Click, Windows / Linux / macOS)

1. Download **`Axon-Servidor-1.8.11-Setup.exe`** (Windows 1-click installer) or **`Axon-Servidor-1.8.11.zip`** (Windows / Linux / macOS) from **[GitHub Releases](https://github.com/skarL007/axon/releases/latest)**.
2. **Windows:** Double-click **`Axon Servidor.exe`** and complete the guided 3-step setup wizard.
   **Linux:** Run `bash axon.sh` (requires Docker Engine).
   **macOS:** Double-click **`Axon Servidor.command`** or run `bash axon.sh` (requires Docker Desktop or OrbStack).
3. Your private server boots automatically, saves your initial admin credentials and invite link in `ACESSOS.txt` (`chmod 600`), and opens the local **Owner Admin Panel v2** at `http://127.0.0.1:8095`.

### Option 2 — Production Docker Compose (VPS / Linux Server)

```bash
git clone https://github.com/skarL007/axon.git
cd axon
cp .env.example .env
# Edit .env (set JWT_SECRET, DOMAIN, LIVEKIT_API_KEY, LIVEKIT_API_SECRET, BACKSPACE_UPDATE_CHECK=true)
docker compose up -d --build
```

For production deployments behind an existing reverse proxy or Cloudflare Tunnel, use `docker-compose.proxy.yml` or `docker-compose.cloudflare.yml` and see [`docs/GUIA-COMPLETO.md`](docs/GUIA-COMPLETO.md#7-implantação-em-produção-vps--linux-e-docker-compose) and [`docs/systems/deployment.md`](docs/systems/deployment.md).

### Option 3 — Local Development

Requirements: **Node.js 24+** and **pnpm 10+**.

```bash
pnpm install
pnpm dev
```

Verify types, i18n, and unit suites:

```bash
node scripts/check-i18n.mjs
pnpm --filter @backspace/web exec tsc --noEmit
pnpm --filter @backspace/server exec tsc --noEmit
pnpm -r test
```

---

## Início Rápido (Português)

Quer criar seu próprio servidor privado do **Axon** em casa, sem mensalidade e com controle total dos seus dados?

1. Baixe o **`Axon-Servidor-1.8.11-Setup.exe`** (instalador 1-clique Windows) ou **`Axon-Servidor-1.8.11.zip`** em **[GitHub Releases](https://github.com/skarL007/axon/releases/latest)**.
2. Abra **`Axon Servidor.exe`** (Windows), **`Axon Servidor.command`** (macOS) ou rode `bash axon.sh` (Linux).
3. Complete o **assistente guiado de 3 passos** (nome do servidor e privacidade por convite, acesso via link público automático ou domínio fixo, qualidade de stream recomendada e pré-voo automático).
4. Ao finalizar, o **Painel do Dono v2** (`http://127.0.0.1:8095`) abre automaticamente com o link de convite, **QR Code offline**, calculadora de upload, backups SQLite em 1 clique e atualizações automáticas com rollback!

Já usa uma instalação antiga do Axon Servidor no Windows? Baixe o **`Migrar-Axon-Servidor.zip`** (~212 KB) para atualizar mantendo **100%** das contas, mensagens, mídias e configurações.

Para o manual ilustrado completo passo a passo em português, baixe o **[Guia Completo em PDF (`Axon-Guia-Completo-v1.8.9.pdf`)](docs/Axon-Guia-Completo-v1.8.9.pdf)** ou leia online em **[`docs/GUIA-COMPLETO.md`](docs/GUIA-COMPLETO.md)**.

---

## Auto-Updates, Backups & Rollback

Axon distributes signed/checksummed release feeds directly from **GitHub Releases** — no private update server required:

- **Portable Server (`latest-server.json`):**
  - **Web Delta (~9 MB):** When the running server commit matches `compatibleServerCommits`, `axon-update.sh` fetches only the web bundle (`axon-web-<ver>-<commit>.tar.gz`) and swaps it atomically in seconds.
  - **Full App Image + Scripts:** When the backend changes, the updater creates a verified SQLite backup (`PRAGMA integrity_check`), verifies every artifact's SHA-256 digest before applying, restarts the container with a health check, and automatically rolls back to the previous image and database snapshot if health validation fails.
  - **In-App Owner Panel & CLI:** Trigger updates in 1 click inside `http://127.0.0.1:8095` (**Backups & Atualizações**) or via `Axon.ps1 -Atualizar` (Windows) / `./axon.sh atualizar` (Linux/macOS).
- **Desktop App (`latest.yml` & `latest-portable.yml`):**
  - Both NSIS installer and Portable builds query GitHub Releases directly, verify SHA-512 digests and redirect allowlists (`github.com/skarL007/axon/releases/`, `objects.githubusercontent.com`, `release-assets.githubusercontent.com`), and apply updates seamlessly on restart.
- **In-App Admin Panel (`⚙️ › Administração › Instância › Atualizações`):**
  - When `BACKSPACE_UPDATE_CHECK=true`, instance admins see live update status straight from `skarL007/axon` GitHub Releases.

---

## Security & Hardening

Axon `v1.8.11` incorporates a comprehensive **10-domain security audit**, upgraded Fastify 5 & runtime dependencies, and ships hardened out of the box:

| Domain | Protections Implemented |
| --- | --- |
| **Auth & RBAC** | `homeUserId` write-protection (`403`), verified S2S `attachProof` for invite-gated federated registration, atomic role cleanup on kick/leave/ban, strict `VIEW_CHANNEL` & category override enforcement, DM call participant authorization |
| **Federation & SSRF** | `autoAcceptPeering = 0` fail-closed default, mutual HMAC-SHA256 peering, anti-DNS-rebinding IP pinning (`pinnedHttpFetch`) with TLS SNI preservation and mid-body tarpit/gzip error handling, scoped profile sync, post-HMAC rate limiting |
| **WebSocket, Uploads & DoS** | Per-socket token-bucket frame flood protection + 4 MiB backpressure cutoff, strict 32-hex `tus` upload ID validation (anti-path-traversal), HTTP `415` empty-body slowloris guard, concurrency-capped `sharp`/`ffmpeg` workers, SVG/XML attachment isolation |
| **Web Client (XSS & Sessions)** | Strict `https:`/`http:` URL sanitization & allowlisted cross-origin embed iframes (`youtube-nocookie`, `vimeo`, `spotify`) with `sandbox` + `referrerPolicy="no-referrer"`, full wipe of home JWT, federated JWTs (`backspace_instances*`), drafts, pending queue, and IndexedDB handles on logout/deletion |
| **Desktop (Electron)** | Electron Fuses (`RunAsNode=off`, `EnableNodeCliInspectArguments=off`, `OnlyLoadAppFromAsar=on`), fail-closed main-frame IPC guards, keybind schema caps (anti-keylogging), `will-redirect` policy enforcement, absolute `System32` binary resolution |
| **Portable & Containers** | Non-executing `.env` parser (no `source` injection), `chmod 600` secret files, SHA-256 + hop-by-hop redirect allowlist with dot-segment rejection, symlink-safe `chown -h`, `no-new-privileges:true`, `cap_drop: [ALL]`, `pids_limit: 256`, non-root `uid 1000` |
| **Owner Panel v2** | Loopback-only (`127.0.0.1:8095`), SHA-256 CSP, strict control/Unicode-newline sanitizer, bounded ReDoS-safe secret redaction, no password interpolation in `argv` |
| **Repository & Supply Chain** | GitHub Secret Scanning, Push Protection, Dependabot alerts & security updates, branch protection on `main`, verifiable `SHA256SUMS.txt` releases |

To report a vulnerability privately, use [GitHub Security Advisories](https://github.com/skarL007/axon/security/advisories/new) and read [`SECURITY.md`](SECURITY.md).

---

## Documentation & Guides

| Document | Language | Description |
| --- | --- | --- |
| **[`docs/Axon-Guia-Completo-v1.8.9.pdf`](docs/Axon-Guia-Completo-v1.8.9.pdf)** | Português (BR) | 10-page dark-theme beginner-friendly step-by-step guide in Portuguese for any skill level |
| **[`docs/GUIA-COMPLETO.md`](docs/GUIA-COMPLETO.md)** | Português (BR) | Complete 10-chapter browsable Markdown guide (installation, both admin panels, VPS, updates, security & FAQ) |
| **[`docs/RELEASE-GITHUB.md`](docs/RELEASE-GITHUB.md)** | English | Step-by-step guide to building, signing/checksumming, and publishing GitHub Releases |
| **[`docs/comparison.md`](docs/comparison.md)** | English | Honest technical comparison against Discord, Revolt, Spacebar, Matrix/Element, and Mumble |
| **[`docs/systems/`](docs/systems/)** | English | Deep-dive architecture & subsystem specifications (voice, federation, desktop, web security, uploads, database) |

---

## License & Attribution

Axon is free software licensed under the **GNU Affero General Public License v3.0 (`AGPL-3.0-only`)** — see [`LICENSE`](LICENSE).

Derived from **Backspace** (Copyright © 2026 Jannis Braun, licensed under `AGPL-3.0-only`), substantially modified and extended by Axon in 2026. All third-party notices and license attributions are documented in [`NOTICE`](NOTICE).
