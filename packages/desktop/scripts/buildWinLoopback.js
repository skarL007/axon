// Compiles native/win-loopback/SystemAudioLoopback.cs into
// resources/win/system-audio-loopback.exe, the helper main.ts spawns for screen
// share audio on Windows (see src/systemAudioLoopback.ts).
//
// The compiler is the C# 5 csc.exe that ships with the .NET Framework 4.x on
// every supported Windows (and on the windows-2022 runners), so the build needs
// no SDK and the app needs no native Node module. The output is AnyCPU, so the
// one binary serves the x64 and the arm64 installer alike.
//
// On a host without that compiler (macOS, Linux) the step is skipped with a
// warning: a Windows build packed there simply has no helper, and the app falls
// back to Chromium's loopback, as builds before the helper did.

const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const source = path.join(root, 'native', 'win-loopback', 'SystemAudioLoopback.cs');
const outDir = path.join(root, 'resources', 'win');
const output = path.join(outDir, 'system-audio-loopback.exe');

function findCompiler() {
  const windir = process.env.WINDIR || process.env.SystemRoot || 'C:\\Windows';
  const candidates = [
    path.join(windir, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
    path.join(windir, 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe'),
  ];
  return candidates.find((candidate) => fs.existsSync(candidate)) || null;
}

function upToDate() {
  if (!fs.existsSync(output)) return false;
  return fs.statSync(output).mtimeMs >= fs.statSync(source).mtimeMs;
}

function main() {
  if (process.platform !== 'win32') {
    console.warn('[buildWinLoopback] Not on Windows: skipping the system-audio helper. Windows builds packed here fall back to Chromium loopback.');
    return;
  }
  if (upToDate()) {
    console.log('[buildWinLoopback] system-audio-loopback.exe is up to date');
    return;
  }
  const csc = findCompiler();
  if (!csc) {
    throw new Error('[buildWinLoopback] csc.exe from the .NET Framework 4.x was not found under %WINDIR%\\Microsoft.NET');
  }
  fs.mkdirSync(outDir, { recursive: true });
  execFileSync(csc, [
    '/nologo',
    '/optimize+',
    '/target:exe',
    '/platform:anycpu',
    `/out:${output}`,
    source,
  ], { stdio: 'inherit' });
  console.log(`[buildWinLoopback] Built ${path.relative(root, output)}`);
}

main();
