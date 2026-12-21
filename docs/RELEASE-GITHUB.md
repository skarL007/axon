# Publishing a GitHub Release for Axon

This guide describes how to build, verify, and publish an official Axon release (Web/Server, Desktop, Portable Server, and Legacy Migration Updater) to **GitHub Releases** (`https://github.com/skarL007/axon/releases`).

---

## 1. Bump Version & Verify Tests

Keep all workspace `package.json` manifests in lockstep:

```bash
node scripts/bump-version.mjs 1.8.3
```

Run core verifications:

```bash
node scripts/check-i18n.mjs
pnpm --filter @backspace/web exec tsc --noEmit
pnpm --filter @backspace/server exec tsc --noEmit
pnpm --filter @backspace/server test
bash server-portable/teste/teste-axon-update.sh
python3 -m unittest -v server-portable/teste/teste_painel.py
```

---

## 2. Build the Portable Server Image & Feed Artifacts (Linux / WSL2 with Docker)

```bash
VERSION=1.8.3
COMMIT="$(git rev-parse --short=8 HEAD)"
OUT_DIR="./release-assets"
BUILD_DIR="./build-portatil"
mkdir -p "$OUT_DIR" "$BUILD_DIR/codigo-fonte" "$BUILD_DIR/tmp"

# 2.1 Build container image tagged as axon:portatil
DOCKER_BUILDKIT=1 docker build \
  --build-arg BACKSPACE_COMMIT="$COMMIT" \
  -t axon:portatil \
  .

# 2.2 Generate clean AGPL-3.0 source tarball (strictly excluding .git, data, .env, node_modules)
git archive --format=tar.gz --prefix="axon-${VERSION}/" HEAD \
  -o "$BUILD_DIR/codigo-fonte/axon-portatil-codigo-fonte-${VERSION}.tar.gz"
cp "$BUILD_DIR/codigo-fonte/axon-portatil-codigo-fonte-${VERSION}.tar.gz" \
   "$BUILD_DIR/codigo-fonte/axon-portatil-codigo-fonte.tar.gz"

# 2.3 Build WSL rootfs, Docker image bundle, app-update tarball, and scripts tarball
AXON_VERSAO="$VERSION" \
INCLUIR_KOMODO=nao \
AXON_BUILD_TMP="$BUILD_DIR/tmp" \
  bash server-portable/construir.sh "$BUILD_DIR"

# 2.4 Extract web-only delta tarball from axon:portatil (optional fast update for matching server commits)
cid="$(docker create axon:portatil)"
docker cp "$cid:/app/packages/web/dist" "$BUILD_DIR/tmp/dist"
docker rm "$cid" >/dev/null
tar -C "$BUILD_DIR/tmp" --numeric-owner --owner=0 --group=0 -czf \
  "$OUT_DIR/axon-web-${VERSION}-${COMMIT}.tar.gz" dist
rm -rf "$BUILD_DIR/tmp/dist"
```

---

## 3. Compile `Axon Servidor.exe`, Assemble `Axon-Servidor.zip`, `Axon-Servidor-Setup.exe` & `Migrar-Axon-Servidor.zip`

On Windows (PowerShell, .NET Framework 4 `csc.exe`, NSIS `makensis.exe`, and Python 3):

```powershell
# Compile Axon Servidor.exe (strict C# 5, /warnaserror) and build Axon-Servidor.zip
powershell -NoProfile -ExecutionPolicy Bypass -File server-portable\instalador\montar.ps1 `
  -Imagens .\build-portatil\imagens `
  -Fonte .\build-portatil\codigo-fonte\axon-portatil-codigo-fonte.tar.gz `
  -Saida .\build-portatil\saida

# Copy versioned portable server archive & standalone launcher
Copy-Item .\build-portatil\saida\Axon-Servidor.zip ".\release-assets\Axon-Servidor-$VERSION.zip"
Copy-Item ".\build-portatil\saida\Axon-Servidor\Axon Servidor.exe" .\release-assets\Axon-Servidor.exe

# Build 1-click Windows Setup installer (.exe) via NSIS
makensis /DVERSION=$VERSION `
  /DPAYLOAD_DIR=..\..\build-portatil\saida\Axon-Servidor `
  /DICON_FILE=..\..\assets\brand\axon.ico `
  /DOUT_FILE=..\..\release-assets\Axon-Servidor-$VERSION-Setup.exe `
  server-portable\instalador\axon-servidor-setup.nsi

# Build lightweight legacy migration updater (~212 KB)
python server-portable\migracao\montar-migracao.py `
  --require-exe `
  --exe ".\build-portatil\saida\Axon-Servidor\Axon Servidor.exe" `
  --out .\release-assets\Migrar-Axon-Servidor.zip
```

Copy feed tarballs from `$BUILD_DIR/atualizacao-feed/` and `$BUILD_DIR/codigo-fonte/` into `$OUT_DIR/`:

```bash
cp "$BUILD_DIR/atualizacao-feed/axon-server-app-${VERSION}-${COMMIT}.tar.gz" "$OUT_DIR/"
cp "$BUILD_DIR/atualizacao-feed/axon-server-scripts-${VERSION}.tar.gz" "$OUT_DIR/"
cp "$BUILD_DIR/codigo-fonte/axon-portatil-codigo-fonte-${VERSION}.tar.gz" "$OUT_DIR/"
```

---

## 4. Generate `latest-server.json` & `SHA256SUMS.txt`

```bash
node server-portable/gerar-feed-servidor.mjs \
  --version "$VERSION" \
  --commit "$COMMIT" \
  --base-url "https://github.com/skarL007/axon/releases/latest/download" \
  --download-page "https://github.com/skarL007/axon/releases/latest" \
  --full-package "$OUT_DIR/Axon-Servidor-${VERSION}.zip" \
  --app-update "$OUT_DIR/axon-server-app-${VERSION}-${COMMIT}.tar.gz" \
  --scripts "$OUT_DIR/axon-server-scripts-${VERSION}.tar.gz" \
  --source "$OUT_DIR/axon-portatil-codigo-fonte-${VERSION}.tar.gz" \
  --web-delta "$OUT_DIR/axon-web-${VERSION}-${COMMIT}.tar.gz" \
  --migration-package "$OUT_DIR/Migrar-Axon-Servidor.zip" \
  --changelog "Owner Admin Panel v2 with 5 views, offline QR Code, 1-click SQLite backups, and diagnostics" \
  --changelog "Guided 3-step setup wizard, Windows System Tray, hardened containers, and legacy migration updater" \
  --out "$OUT_DIR/latest-server.json"

# Validate the generated feed against all files on disk
node scripts/check-build-invariants.mjs --desktop-dir "$OUT_DIR" --allow-missing-version-json

# Generate unified checksum manifest
(cd "$OUT_DIR" && sha256sum * > SHA256SUMS.txt)
```

---

## 5. Tag & Publish via GitHub CLI (`gh`)

Pushing tag `v${VERSION}` immediately triggers `.github/workflows/release.yml`, which also calls `gh release create` if the release does not yet exist. To avoid a race between manual publishing and the tag-triggered workflow, create (or update) the release idempotently:

```bash
git tag -a "v${VERSION}" -m "Axon v${VERSION}"
git push origin main "v${VERSION}"

# Create the release if `.github/workflows/release.yml` has not created it yet,
# then upload Portable Server assets with --clobber so neither side races or fails.
if ! gh release view "v${VERSION}" >/dev/null 2>&1; then
  gh release create "v${VERSION}" \
    --title "Axon v${VERSION}" \
    --generate-notes
fi

gh release upload "v${VERSION}" \
  "$OUT_DIR/Axon-Servidor-${VERSION}.zip" \
  "$OUT_DIR/Axon-Servidor-${VERSION}-Setup.exe" \
  "$OUT_DIR/Axon-Servidor.exe" \
  "$OUT_DIR/Migrar-Axon-Servidor.zip" \
  "$OUT_DIR/axon-server-app-${VERSION}-${COMMIT}.tar.gz" \
  "$OUT_DIR/axon-server-scripts-${VERSION}.tar.gz" \
  "$OUT_DIR/axon-web-${VERSION}-${COMMIT}.tar.gz" \
  "$OUT_DIR/axon-portatil-codigo-fonte-${VERSION}.tar.gz" \
  "$OUT_DIR/latest-server.json" \
  "$OUT_DIR/SHA256SUMS.txt" \
  --clobber
```

> **Automated Multiplatform Desktop Builds (`.github/workflows/release.yml`):** Pushing tag `v<VERSION>` automatically triggers GitHub Actions to build and attest Desktop packages for **Windows (x64 & ARM64 NSIS + Portable)**, **macOS (ARM64 & x64 DMG, ad-hoc signed after Electron Security Fuses)**, and **Linux (x64 & ARM64 AppImage + deb)**, upload them in atomic manifest order (`latest-portable*.yml` before `latest.yml`), generate SLSA build provenance attestations (`actions/attest-build-provenance`), and regenerate the unified `SHA256SUMS.txt` covering all release assets. If you upload Portable Server assets after `release.yml` finishes, re-run the `SHA256SUMS.txt` rebuild (or trigger `workflow_dispatch` on `release.yml`) so the final checksum manifest covers every uploaded asset.

---

## 6. Post-Publish Verification

Verify the published feed resolves cleanly over HTTPS:

```bash
curl -fsSL https://github.com/skarL007/axon/releases/latest/download/latest-server.json | jq .
```
