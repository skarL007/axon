# Contributing to Axon

Thanks for considering a contribution! Axon is free and open source software
licensed under the [GNU AGPL-3.0](LICENSE) (based on Backspace — see
[`NOTICE`](NOTICE) for upstream attribution). Contributions of all sizes are
welcome: bug reports, fixes, features, documentation, and design.

## Before you start

- **Read the architecture docs.** The `docs/` directory documents the platform's
  subsystems (database, API, WebSocket protocol, federation, permissions, voice,
  watch party, and deployment). Read the relevant docs before changing a
  subsystem, and update them in the same pull request if your change is
  structural.
- **Open an issue first for anything non-trivial.** It saves time and avoids
  building something that conflicts with planned direction. Small fixes can go
  straight to a pull request.
- **One logical change per pull request.** Keep diffs focused and reviewable.
- **You own your diff.** Run and test everything you submit, and read the full
  diff yourself before opening a pull request.

## Design before code

Before writing code for changes that other contributors will have to live with,
open a **Design proposal** issue using the [design proposal template](.github/ISSUE_TEMPLATE/design_proposal.yml):

- Setting a repo-wide convention or changing core module boundaries
- Adding a runtime or framework-level dependency
- Changing the database schema, REST/WebSocket/federation protocol, or desktop preload bridge
- Altering build, packaging, security, or update-feed invariants

Keep the proposal short (a few paragraphs covering the problem, proposed
approach, alternatives considered, and reversibility). For decisions that
should outlive the pull request, a maintainer will request an Architecture
Decision Record under [`docs/decisions/`](docs/decisions/README.md) before
implementation begins.

## Development setup

Requirements: **Node.js 24 (LTS)** and **pnpm 10**. Run `nvm use` (reads
`.nvmrc`); Corepack activates the pinned pnpm from the `packageManager` field
automatically, so don't install pnpm globally.

```bash
pnpm install          # install all workspace dependencies
cp .env.example .env  # then set JWT_SECRET (openssl rand -hex 32)
pnpm dev              # API server on :3005, Vite dev server on :5173
```

You can run the two halves separately with `pnpm dev:server` and `pnpm dev:web`.

Working on the **desktop** app additionally needs a C++ toolchain (`make`, `g++`,
`python3`) to build the native `uiohook-napi` module. On Debian/Ubuntu:
`sudo apt install build-essential python3`. Without it `pnpm install` skips
that rebuild; the server and web client are unaffected.

Voice and video are optional and require a LiveKit server; see the README for
configuration. Text, watch party, federation, uploads, and everything else run
fully without it.

## Coding standards

- **TypeScript strict mode**, no `any`. Keep the codebase compiling cleanly
  under strict settings.
- **Match the surrounding code.** Follow existing patterns, naming, and module
  boundaries.
- **Federation-aware.** Never assume a single global user ID. Resolve the
  correct federated identity for the relevant instance when comparing IDs,
  checking permissions, or talking to remote servers.
- **Minimal dependencies.** Prefer the existing stack and ensure any new
  dependency is license-compatible with `AGPL-3.0-only`.
- **Complete implementations only.** Handle error and edge cases and add tests
  covering new behavior and bug fixes.

## Before you open a pull request

- `pnpm build` succeeds (shared types, server, and web all build).
- `pnpm typecheck` succeeds.
- `pnpm test` passes for the packages you touched.
- `pnpm lint` exits 0 (if you fixed a suppressed rule, run `pnpm lint:prune`
  and commit the updated `eslint-suppressions.json`).
- Packaging, installation, or UI changes were tested manually on the target
  platform.

## Reporting bugs and requesting features

Use [GitHub Issues](https://github.com/skarL007/axon/issues). For bugs, include
reproduction steps, expected vs. actual behavior, and your environment
(deployment method, browser/desktop, and whether federation or voice is
involved). For security issues, please do **not** open a public issue — see
[`SECURITY.md`](SECURITY.md).

## License

By contributing to Axon, you agree that your contributions will be licensed
under the [GNU AGPL-3.0](LICENSE).
