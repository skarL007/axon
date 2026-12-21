// Verifies that every packaged Electron binary in packages/desktop/dist-electron
// has the required Electron Security Fuses flipped:
//   - RunAsNode: DISABLE
//   - EnableNodeCliInspectArguments: DISABLE
//   - OnlyLoadAppFromAsar: ENABLE
//
// Usage:
//   node packages/desktop/scripts/verifyFuses.mjs [--expect-count <N>] [--dist-dir <path>]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getCurrentFuseWire, FuseState, FuseV1Options, FuseVersion } from '@electron/fuses';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const defaultDistDir = path.resolve(__dirname, '..', 'dist-electron');

const CANDIDATE_BINARIES = [
  'win-unpacked/Axon.exe',
  'win-arm64-unpacked/Axon.exe',
  'linux-unpacked/Axon',
  'linux-arm64-unpacked/Axon',
  'mac-arm64/Axon.app',
  'mac/Axon.app',
];

function parseCliArgs(argv) {
  let expectCount = null;
  let distDir = defaultDistDir;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--expect-count') {
      const raw = argv[++i];
      if (!raw || !/^\d+$/.test(raw) || Number(raw) < 1) {
        throw new Error(`Invalid --expect-count value: ${raw ?? '(missing)'} (must be a positive integer)`);
      }
      expectCount = Number(raw);
    } else if (arg.startsWith('--expect-count=')) {
      const raw = arg.slice('--expect-count='.length);
      if (!/^\d+$/.test(raw) || Number(raw) < 1) {
        throw new Error(`Invalid --expect-count value: ${raw || '(empty)'} (must be a positive integer)`);
      }
      expectCount = Number(raw);
    } else if (arg === '--dist-dir') {
      const raw = argv[++i];
      if (!raw) throw new Error('Missing value for --dist-dir');
      distDir = path.resolve(raw);
    } else if (arg.startsWith('--dist-dir=')) {
      const raw = arg.slice('--dist-dir='.length);
      if (!raw) throw new Error('Missing value for --dist-dir');
      distDir = path.resolve(raw);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return { expectCount, distDir };
}

async function main() {
  const { expectCount, distDir } = parseCliArgs(process.argv.slice(2));

  if (!fs.existsSync(distDir)) {
    throw new Error(`Missing dist-electron directory: ${distDir}`);
  }

  const found = CANDIDATE_BINARIES
    .map((rel) => ({ rel, full: path.join(distDir, rel) }))
    .filter((item) => fs.existsSync(item.full));

  if (found.length === 0) {
    throw new Error(`No unpacked Electron binaries found under ${distDir}`);
  }

  if (expectCount !== null && found.length !== expectCount) {
    throw new Error(
      `Expected ${expectCount} packaged Electron binary(ies) under ${distDir}, but found ${found.length}: ${found.map((f) => f.rel).join(', ')}`,
    );
  }

  const verified = [];
  for (const { rel, full: binPath } of found) {
    const wire = await getCurrentFuseWire(binPath);
    if (!wire || wire.version !== FuseVersion.V1) {
      throw new Error(`Unexpected fuse wire version in ${rel}: ${JSON.stringify(wire)}`);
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
          `Fuse mismatch in ${rel}: ${name}=${actual} (expected ${expected})`,
        );
      }
    }
    verified.push(rel);
    console.log(`[verifyFuses] OK ${rel} (RunAsNode=off, Inspect=off, OnlyAsar=on)`);
  }

  console.log(`[verifyFuses] Verified ${verified.length} binary(ies): ${verified.join(', ')}`);
}

main().catch((err) => {
  console.error('[verifyFuses] FAIL:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
