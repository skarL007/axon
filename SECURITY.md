# Security Policy

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities.

Report vulnerabilities privately through a **GitHub Security Advisory** on this repository:
[https://github.com/skarL007/axon/security/advisories/new](https://github.com/skarL007/axon/security/advisories/new)

Please include:
- A clear description of the vulnerability and its impact.
- Step-by-step reproduction instructions or a minimal proof of concept.
- Affected version/commit and deployment mode (Docker Compose, Portable Server, Web PWA, or Desktop client).

We will acknowledge your report, investigate, coordinate remediation, and credit you upon disclosure if desired.

## Security Architecture Highlights

- **Hardened Portable Server Containers:** Application, reverse proxy, LiveKit, and tunnel containers run with `no-new-privileges:true`, `cap_drop: [ALL]` (with only `NET_BIND_SERVICE` where required for Caddy), `pids_limit: 256`, and non-root execution (`user: 1000:1000`) for the Axon backend.
- **Local-Only Owner Admin Panel:** Binds exclusively to `127.0.0.1`, enforces constant-time token checks (`hmac.compare_digest`), CSRF/Origin validation, brute-force lockout, strict SHA-256 Content-Security-Policy (no `'unsafe-inline'`), and automatic secret redaction in logs and diagnostics.
- **Verified Atomic Updates:** Portable server auto-updates require HTTPS on official GitHub Releases hosts (`github.com`, `*.githubusercontent.com`), validate redirect targets against the allowlist, enforce strict byte limits and exact SHA-256 checksums, create integrity-checked SQLite backups (`PRAGMA integrity_check`), and automatically roll back image, scripts, and database on healthcheck failure.
- **Build & Bundle Invariants:** Automated checks enforce prompt-mode service worker updates (no unconditional `skipWaiting()`), strict cache exclusion of sensitive paths, and manifest integrity across releases.

## Supported Versions

Security fixes are provided for the latest **Axon `1.x`** release. Always upgrade to the latest release published on [GitHub Releases](https://github.com/skarL007/axon/releases/latest).
