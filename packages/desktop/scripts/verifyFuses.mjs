// Verifies that every packaged Electron binary in packages/desktop/dist-electron
// has the required Electron Security Fuses flipped:
//   - RunAsNode: DISABLE
//   - EnableNodeCliInspectArguments: DISABLE
//   - OnlyLoadAppFromAsar: ENABLE
//
// Usage:
//   node packages/desktop/scripts/verifyFuses.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getCurrentFuseWire, FuseState, FuseV1Options, FuseVersion } from '@electron/fuses';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.resolve(__dirname, '..', 'dist-electron');

const CANDIDATE_BINARIES = [
  'win-unpacked/Axon.exe',
  'win-arm64-unpacked/Axon.exe',
  'linux-unpacked/Axon',
  'linux-arm64-unpacked/Axon',
  'mac-arm64/Axon.app',
  'mac/Axon.app',
];

async function main() {
  if (!fs.existsSync(distDir)) {
    throw new Error(`Missing dist-electron directory: ${distDir}`);
  }

  const found = CANDIDATE_BINARIES
    .map((rel) => path.join(distDir, rel))
    .filter((full) => fs.existsSync(full));

  if (found.length === 0) {
    throw new Error(`No unpacked Electron binaries found under ${distDir}`);
  }

  for (const binPath of found) {
    const wire = await getCurrentFuseWire(binPath);
    if (!wire || wire.version !== FuseVersion.V1) {
      throw new Error(`Unexpected fuse wire version in ${binPath}: ${JSON.stringify(wire)}`);
    }
    const checks = [
      ['RunAsNode', FuseV1Options.RunAsNode, FuseState.DISABLE],
      ['EnableNodeCliInspectArguments', FuseV1Options.EnableNodeCliInspectArguments, FuseState.DISABLE],
      ['OnlyLoadAppFromAsar', FuseV1Options.OnlyLoadAppFromAsar, FuseState.ENABLE],
    ];
    for (const [name, opt, expected] of checks) {
      const actual = wire[opt];
      if (actual !== expected) {
        throw new Error(
          `Fuse mismatch in ${path.relative(distDir, binPath)}: ${name}=${actual} (expected ${expected})`,
        );
      }
    }
    console.log(`[verifyFuses] OK ${path.relative(distDir, binPath)} (RunAsNode=off, Inspect=off, OnlyAsar=on)`);
  }
}

main().catch((err) => {
  console.error('[verifyFuses] FAIL:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
