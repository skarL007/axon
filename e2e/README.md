# Axon Browser E2E Suite (Layer 2 — Playwright)

Cross-viewport browser E2E suite covering desktop (`1280x800`), mobile portrait (`360x800`, `390x844`), and mobile landscape (`844x390`) with **zero browser downloads on `C:`**.

## Running on the VPS or CircleCI (Recommended — Zero Local Disk Usage)

Run directly inside Microsoft's official Playwright container against the isolated Axon stack:

```bash
docker run --rm \
  --network axon_isolated_net \
  -v /opt/axon-isolated/src:/work:ro \
  -v /tmp/axon-e2e-artifacts:/artifacts \
  -w /work \
  -e E2E_BASE_URL=http://axon:3000 \
  -e E2E_ARTIFACTS_DIR=/artifacts \
  mcr.microsoft.com/playwright:v1.52.0-noble \
  npx --no-install playwright test -c e2e/playwright.config.ts
```

Or against the public HTTPS domain:

```bash
docker run --rm \
  -v /opt/axon-isolated/src:/work:ro \
  -v /tmp/axon-e2e-artifacts:/artifacts \
  -w /work \
  -e E2E_BASE_URL=https://chat.example.com \
  -e E2E_ARTIFACTS_DIR=/artifacts \
  mcr.microsoft.com/playwright:v1.52.0-noble \
  npx --no-install playwright test -c e2e/playwright.config.ts
```

## Optional Local Windows Execution (Zero Browser Download)

`e2e/playwright.config.ts` automatically reuses the pre-installed Chrome / Edge / cached Chromium binary on Windows without downloading browsers:

```powershell
$env:PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD = "1"
$env:E2E_BASE_URL = "http://127.0.0.1:8130"
$env:E2E_ARTIFACTS_DIR = ".\tests\e2e-artifacts"
npx playwright test -c e2e/playwright.config.ts
```

## Environment Variables

- `E2E_BASE_URL` — Target Axon URL (default `http://127.0.0.1:8130`).
- `E2E_ARTIFACTS_DIR` — Output folder for HTML reports, screenshots, and traces (default `tests/e2e-artifacts`).
- `E2E_USER` / `E2E_PASS` — Optional pre-existing QA account for instances with `REGISTRATION_OPEN=false`.
- `E2E_INVITE_TOKEN` — Optional registration invite token for closed instances.
- `PLAYWRIGHT_CHROME_PATH` — Optional explicit browser binary path.
