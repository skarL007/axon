# Changelog

All notable changes to **Axon** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Security
- Deep security audit hardening across server, federation, desktop Electron shell, Windows WASAPI helper, Portable Server scripts/panel, Cloudflare Workers, and GitHub Actions CI/release workflows.
- Added automated `security.yml` (`pnpm audit --audit-level=high` and `osv-scanner-action`), `.github/dependabot.yml`, and pruned stale OSV-Scanner waivers.
- Hardened `scripts/check-build-invariants.mjs` (cryptographic SHA-256 / SHA-512 feed verification, `sw-rollover.js` guard checks, `mascot/live25d/` precache blocklist) and `scripts/check-precache-size.mjs` (aggregate 5 MiB precache budget).

### Governance & Documentation
- Expanded `NOTICE` with complete third-party attributions (Figtree, Fraunces, MediaPipe camera-effects, patched `uiohook-napi`/`libuiohook` per LGPL/GPL § 5(a), and Portable Server redistributed components).
- Added `CODE_OF_CONDUCT.md` (Contributor Covenant v2.1), `CHANGELOG.md`, and `CONTRIBUTING.md` design-before-code guidance.
- Aligned version manifests across all workspace and `scripts/*` packages to `1.8.14`.

## [1.8.14] - 2026-12-19

### Changed
- Refreshed Axon identity and interface with interactive 3D Axo mascot.
- Updated desktop and server release assets for v1.8.14.

## [1.8.13] - 2026-12-19

### Added
- Guided first-access onboarding experience.

### Changed
- Improved mobile and iPad responsive layout, touch targets, safe areas, and accessibility across Server Owner Panel, Friends/Explore headers, and voice/Watch Party controls.
- Reduced background work in the Owner Panel.

## [1.8.12] - 2026-12-13

### Fixed
- Fixed Fastify 5 empty-body `DELETE` handling.
- Fixed Windows WASAPI loopback quit/stop race condition.
- Improved portal browser-limit UX guidance.
- Expanded full CI test coverage and security dependency updates.

## [1.8.11] - 2026-12-13

### Added
- Multiplatform GitHub Actions CI and desktop release automation (Windows x64/ARM64, macOS ARM64/x64, Linux x64/ARM64) with SLSA build provenance attestations.
- Real Windows WASAPI loopback verification tests and browser screen-share guidance.

### Security
- Upgraded Fastify to 5.x and updated transitive security dependencies.

## [1.8.10] - 2026-12-13

### Added
- Unified stream volume controls and perceptual audio ducking.
- Browser tab and Windows native local audio attenuation for screen sharing.

## [1.8.9] - 2026-12-11

### Added
- Integrated Server Owner Panel supporting both VPS and Portable Server deployments.
- All-in-one Windows Setup installer (`Axon-Servidor-Setup.exe`) via NSIS.
- Unified splash loading animation.
- Rewrote the 10-page illustrated Portuguese usage guide (`docs/Axon-Guia-Completo-v1.8.9.pdf`).

## [1.8.8] - 2026-12-11

### Added
- Shipped 10 languages across the web app and launcher with a persistent guest language selector.
- Opt-in guest join flow via space invite links without requiring an account (custom or random nickname).
- Per-process Windows screen/window audio isolation and browser anti-echo mode.
- Directional Owner Server Panel shortcut in Instance Settings.

### Security
- General security hardening across server and client flows.

## [1.8.7] - 2026-12-11

### Added
- Discreet CPU/RAM/GPU resource monitor in the desktop and browser sidebar with unified percentage calibration.
- Neural emblem home icon and 1-click admin shortcut.

## [1.8.6] - 2026-12-10

### Fixed
- Refined mascot 3D normals, eyelid/belly rendering, seamless launcher loading, and cohesive obsidian desktop chrome.
- Locked `AxonLoadingScreen` halo and progress bar to `requestAnimationFrame` without CSS lag.

## [1.8.5] - 2026-12-10

### Fixed
- Mascot head rendering polish, seamless launcher loading, and refined edge-to-edge desktop window layout.

## [1.8.4] - 2026-12-10

### Added
- 3-act Axo loading ceremony and native edge-to-edge desktop launcher window.

### Fixed
- Fixed service worker update reload button behavior.
- Exempted static assets from server rate limiting.

## [1.8.3] - 2026-12-09

### Added
- Initial public open-source release of **Axon** under GNU AGPL-3.0-only (independent community fork derived from Backspace).
- Self-hosted text, voice, video (up to 4K via LiveKit WebRTC), collaborative multi-link Watch Party, group Study Mode, federation, hardened Electron Desktop client, and 1-click Portable Server with Owner Admin Panel v2.
- Added complete guide documentation (`docs/GUIA-COMPLETO.md`) and GitHub Releases publishing workflow (`docs/RELEASE-GITHUB.md`).

[Unreleased]: https://github.com/skarL007/axon/compare/v1.8.14...HEAD
[1.8.14]: https://github.com/skarL007/axon/compare/v1.8.13...v1.8.14
[1.8.13]: https://github.com/skarL007/axon/compare/v1.8.12...v1.8.13
[1.8.12]: https://github.com/skarL007/axon/compare/v1.8.11...v1.8.12
[1.8.11]: https://github.com/skarL007/axon/compare/v1.8.10...v1.8.11
[1.8.10]: https://github.com/skarL007/axon/compare/v1.8.9...v1.8.10
[1.8.9]: https://github.com/skarL007/axon/compare/v1.8.8...v1.8.9
[1.8.8]: https://github.com/skarL007/axon/compare/v1.8.7...v1.8.8
[1.8.7]: https://github.com/skarL007/axon/compare/v1.8.3...v1.8.7
[1.8.6]: https://github.com/skarL007/axon/releases/tag/v1.8.7
[1.8.5]: https://github.com/skarL007/axon/releases/tag/v1.8.7
[1.8.4]: https://github.com/skarL007/axon/releases/tag/v1.8.7
[1.8.3]: https://github.com/skarL007/axon/releases/tag/v1.8.3
