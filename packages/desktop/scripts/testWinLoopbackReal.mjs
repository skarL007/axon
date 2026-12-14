// Real end-to-end Windows WASAPI verification for SystemAudioLoopback.cs.
//
// Compiles TestToneHelper.cs into a temporary executable, starts a real Windows
// Core Audio session playing a quiet 440 Hz stereo float32 sine wave at 0.80
// session volume, captures it with the compiled system-audio-loopback.exe
// (--include-pid <tonePid>), and verifies:
//   1. Process Loopback opens in include-pid mode and streams non-silent float32 PCM.
//   2. Sending `gain 0.2500` and `gain 0.1450` lowers the target Windows session's
//      real ISimpleAudioVolume proportionally (~0.20 and ~0.116).
//   3. Captured PCM RMS stays compensated (viewers hear un-ducked audio even while
//      the sharer's local Windows session is attenuated!).
//   4. Sending `gain 1.0000` restores ISimpleAudioVolume cleanly back to 0.80.
//   5. Sending `stop` while attenuated (gain 0.2000) immediately restores
//      ISimpleAudioVolume back to 0.80 before exiting.
//
// Usage (on Windows):
//   node packages/desktop/scripts/testWinLoopbackReal.mjs

import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopRoot = path.resolve(__dirname, '..');
const loopbackExe = path.join(desktopRoot, 'resources', 'win', 'system-audio-loopback.exe');
const toneCs = path.join(desktopRoot, 'native', 'win-loopback', 'TestToneHelper.cs');

if (process.platform !== 'win32') {
  console.log('[testWinLoopbackReal] Skipped: requires Windows (win32) for real WASAPI Core Audio.');
  process.exit(0);
}

function findCsc() {
  const windir = process.env.WINDIR || process.env.SystemRoot || 'C:\\Windows';
  const candidates = [
    path.join(windir, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
    path.join(windir, 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe'),
  ];
  const found = candidates.find((c) => fs.existsSync(c));
  if (!found) throw new Error('csc.exe not found under %WINDIR%\\Microsoft.NET');
  return found;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function computeFloat32Rms(buffers) {
  const joined = Buffer.concat(buffers);
  const sampleCount = Math.floor(joined.length / 4);
  if (sampleCount === 0) return { rms: 0, peak: 0, samples: 0 };
  let sumSq = 0;
  let peak = 0;
  for (let i = 0; i < sampleCount; i++) {
    const s = joined.readFloatLE(i * 4);
    const a = Math.abs(s);
    if (a > peak) peak = a;
    sumSq += s * s;
  }
  return { rms: Math.sqrt(sumSq / sampleCount), peak, samples: sampleCount };
}

function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERTION FAILED: ${msg}`);
}

async function main() {
  // Ensure system-audio-loopback.exe is freshly built.
  execFileSync(process.execPath, [path.join(__dirname, 'buildWinLoopback.js')], { stdio: 'inherit' });
  assert(fs.existsSync(loopbackExe), `Missing ${loopbackExe}`);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'axon-win-loopback-test-'));
  const toneExe = path.join(tmpDir, 'test-tone-helper.exe');
  const csc = findCsc();
  execFileSync(csc, ['/nologo', '/optimize+', '/target:exe', '/platform:anycpu', `/out:${toneExe}`, toneCs], {
    stdio: 'inherit',
  });

  const INITIAL_VOL = 0.80;
  const AMPLITUDE = 0.04;

  const tone = spawn(toneExe, [String(INITIAL_VOL), String(AMPLITUDE)], {
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });

  let toneBuf = '';
  const toneWaiters = [];
  tone.stdout.setEncoding('utf8');
  tone.stdout.on('data', (chunk) => {
    toneBuf += chunk;
    let idx;
    while ((idx = toneBuf.indexOf('\n')) >= 0) {
      const line = toneBuf.slice(0, idx).trim();
      toneBuf = toneBuf.slice(idx + 1);
      if (!line) continue;
      if (toneWaiters.length > 0) toneWaiters.shift()(line);
    }
  });
  tone.stderr.setEncoding('utf8');
  tone.stderr.on('data', (d) => process.stderr.write(`[tone stderr] ${d}`));

  const waitToneLine = (timeoutMs = 5000) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timeout waiting for tone helper line')), timeoutMs);
      toneWaiters.push((line) => {
        clearTimeout(timer);
        resolve(line);
      });
    });

  const queryToneVol = async () => {
    tone.stdin.write('vol\n');
    const line = await waitToneLine();
    const m = /vol=([0-9.]+)\s+mute=(\d+)/.exec(line);
    if (!m) throw new Error(`Unexpected vol response: ${line}`);
    return { vol: Number(m[1]), mute: m[2] === '1' };
  };

  let loopback = null;
  try {
    const readyTone = await waitToneLine();
    console.log(`[tone] ${readyTone}`);
    const pidMatch = /pid=(\d+)/.exec(readyTone);
    assert(pidMatch, `No pid in tone ready line: ${readyTone}`);
    const tonePid = Number(pidMatch[1]);

    // Give Windows audio engine a moment to register the session in IAudioSessionEnumerator.
    await sleep(250);

    loopback = spawn(loopbackExe, ['--include-pid', String(tonePid), '--exclude-pid', '999999'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });

    let recording = false;
    let recordedChunks = [];
    loopback.stdout.on('data', (chunk) => {
      if (recording) recordedChunks.push(chunk);
    });

    const readyLoopback = await new Promise((resolve, reject) => {
      let errBuf = '';
      const timer = setTimeout(() => reject(new Error('Timeout waiting for system-audio-loopback ready')), 5000);
      loopback.stderr.setEncoding('utf8');
      loopback.stderr.on('data', (chunk) => {
        errBuf += chunk;
        let idx;
        while ((idx = errBuf.indexOf('\n')) >= 0) {
          const line = errBuf.slice(0, idx).trim();
          errBuf = errBuf.slice(idx + 1);
          if (!line) continue;
          console.log(`[loopback] ${line}`);
          if (line.startsWith('ready')) {
            clearTimeout(timer);
            resolve(line);
          }
        }
      });
      loopback.on('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`loopback exited early with code ${code}`));
      });
    });

    assert(readyLoopback.includes('mode=include-pid'), `Expected mode=include-pid, got: ${readyLoopback}`);

    const measurePhase = async (label, settleMs, captureMs) => {
      await sleep(settleMs);
      recordedChunks = [];
      recording = true;
      await sleep(captureMs);
      recording = false;
      const pcm = computeFloat32Rms(recordedChunks);
      const { vol, mute } = await queryToneVol();
      console.log(
        `[phase ${label}] sessionVol=${vol.toFixed(4)} mute=${mute} pcmRms=${pcm.rms.toFixed(5)} peak=${pcm.peak.toFixed(5)} samples=${pcm.samples}`,
      );
      return { vol, mute, pcm };
    };

    // Phase A: Baseline (gain 1.0)
    const phaseA = await measurePhase('A:baseline(1.0)', 300, 350);
    assert(Math.abs(phaseA.vol - INITIAL_VOL) < 0.02, `Baseline sessionVol ${phaseA.vol} != ${INITIAL_VOL}`);
    assert(phaseA.pcm.rms > 0.0005, `Baseline PCM RMS too low (${phaseA.pcm.rms}) — expected live 440Hz tone`);

    // Phase B: Duck to 0.25
    loopback.stdin.write('gain 0.2500\n');
    const phaseB = await measurePhase('B:duck(0.25)', 500, 350);
    const expectedVolB = INITIAL_VOL * 0.25;
    assert(
      Math.abs(phaseB.vol - expectedVolB) < 0.03,
      `Phase B sessionVol=${phaseB.vol.toFixed(4)} expected ~${expectedVolB.toFixed(4)}`,
    );
    const ratioB = phaseB.pcm.rms / phaseA.pcm.rms;
    console.log(`[check] Phase B PCM RMS ratio vs baseline = ${ratioB.toFixed(3)} (ideal ~1.000)`);
    assert(
      ratioB >= 0.70 && ratioB <= 1.35,
      `Phase B PCM compensation out of range: ratio=${ratioB.toFixed(3)} (baseline=${phaseA.pcm.rms.toFixed(5)}, ducked=${phaseB.pcm.rms.toFixed(5)})`,
    );

    // Phase C: Strong duck to 0.1450 (60% attenuation strength -> -16.8 dB)
    loopback.stdin.write('gain 0.1450\n');
    const phaseC = await measurePhase('C:duck(0.145)', 500, 350);
    const expectedVolC = INITIAL_VOL * 0.145;
    assert(
      Math.abs(phaseC.vol - expectedVolC) < 0.03,
      `Phase C sessionVol=${phaseC.vol.toFixed(4)} expected ~${expectedVolC.toFixed(4)}`,
    );
    const ratioC = phaseC.pcm.rms / phaseA.pcm.rms;
    console.log(`[check] Phase C PCM RMS ratio vs baseline = ${ratioC.toFixed(3)} (ideal ~1.000)`);
    assert(
      ratioC >= 0.70 && ratioC <= 1.35,
      `Phase C PCM compensation out of range: ratio=${ratioC.toFixed(3)} (baseline=${phaseA.pcm.rms.toFixed(5)}, ducked=${phaseC.pcm.rms.toFixed(5)})`,
    );

    // Phase C2: Local mute (gain 0.0 -> clamped to minSessionScale 0.01 = -40 dB locally, still compensated 100x for viewers!)
    loopback.stdin.write('gain 0.0000\n');
    const phaseC2 = await measurePhase('C2:localMute(0.0)', 500, 350);
    const expectedVolC2 = INITIAL_VOL * 0.01;
    assert(
      Math.abs(phaseC2.vol - expectedVolC2) < 0.015,
      `Phase C2 local mute sessionVol=${phaseC2.vol.toFixed(4)} expected ~${expectedVolC2.toFixed(4)}`,
    );
    const ratioC2 = phaseC2.pcm.rms / phaseA.pcm.rms;
    console.log(`[check] Phase C2 local-mute PCM RMS ratio vs baseline = ${ratioC2.toFixed(3)} (ideal ~1.000)`);
    assert(
      ratioC2 >= 0.70 && ratioC2 <= 1.35,
      `Phase C2 local-mute PCM compensation out of range: ratio=${ratioC2.toFixed(3)}`,
    );

    // Phase D: Restore to 1.0 (wall-clock ~220ms tau recovery)
    loopback.stdin.write('gain 1.0000\n');
    const phaseD = await measurePhase('D:restore(1.0)', 1100, 300);
    assert(
      Math.abs(phaseD.vol - INITIAL_VOL) < 0.02,
      `Phase D sessionVol=${phaseD.vol.toFixed(4)} did not restore to ${INITIAL_VOL}`,
    );

    // Phase E: Duck to 0.20, then immediately stop — verify volume restores on clean exit!
    loopback.stdin.write('gain 0.2000\n');
    await sleep(450);
    const midE = await queryToneVol();
    console.log(`[phase E:pre-stop] sessionVol=${midE.vol.toFixed(4)}`);
    assert(midE.vol < 0.30, `Expected sessionVol < 0.30 before stop, got ${midE.vol}`);

    const exitPromise = new Promise((resolve) => loopback.once('exit', (code) => resolve(code)));
    loopback.stdin.write('stop\n');
    loopback.stdin.end();
    const exitCode = await exitPromise;
    await sleep(150);
    const postStop = await queryToneVol();
    console.log(`[phase E:post-stop] exitCode=${exitCode} sessionVol=${postStop.vol.toFixed(4)}`);
    assert(exitCode === 0, `Expected loopback exit code 0, got ${exitCode}`);
    assert(
      Math.abs(postStop.vol - INITIAL_VOL) < 0.02,
      `Post-stop sessionVol=${postStop.vol.toFixed(4)} did not restore to ${INITIAL_VOL}`,
    );

    // Phase F: Abrupt stdin EOF without "stop" (simulates parent crash) + exclude-pid (full-screen mode).
    loopback = spawn(loopbackExe, ['--exclude-pid', '999999'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const readyExclude = await new Promise((resolve, reject) => {
      let errBuf = '';
      const timer = setTimeout(() => reject(new Error('Timeout waiting for exclude-pid ready')), 5000);
      loopback.stderr.setEncoding('utf8');
      loopback.stderr.on('data', (chunk) => {
        errBuf += chunk;
        let idx;
        while ((idx = errBuf.indexOf('\n')) >= 0) {
          const line = errBuf.slice(0, idx).trim();
          errBuf = errBuf.slice(idx + 1);
          if (!line) continue;
          console.log(`[loopback-exclude] ${line}`);
          if (line.startsWith('ready')) {
            clearTimeout(timer);
            resolve(line);
          }
        }
      });
      loopback.on('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`loopback-exclude exited early with code ${code}`));
      });
    });
    assert(readyExclude.includes('mode=exclude-pid'), `Expected mode=exclude-pid, got: ${readyExclude}`);
    loopback.stdout.on('data', () => {});
    loopback.stdin.write('gain 0.3000\n');
    await sleep(450);
    const midF = await queryToneVol();
    console.log(`[phase F:exclude-pid duck(0.30)] sessionVol=${midF.vol.toFixed(4)}`);
    assert(
      Math.abs(midF.vol - INITIAL_VOL * 0.30) < 0.04,
      `Phase F exclude-pid sessionVol=${midF.vol.toFixed(4)} expected ~${(INITIAL_VOL * 0.30).toFixed(4)}`,
    );
    // Close stdin abruptly (EOF, no "stop" command) to simulate parent termination.
    const exitExcludePromise = new Promise((resolve) => loopback.once('exit', (code) => resolve(code)));
    loopback.stdin.end();
    const exitExcludeCode = await exitExcludePromise;
    await sleep(150);
    const postEof = await queryToneVol();
    console.log(`[phase F:post-eof] exitCode=${exitExcludeCode} sessionVol=${postEof.vol.toFixed(4)}`);
    assert(exitExcludeCode === 0, `Expected exclude-pid exit code 0 on EOF, got ${exitExcludeCode}`);
    assert(
      Math.abs(postEof.vol - INITIAL_VOL) < 0.02,
      `Post-EOF sessionVol=${postEof.vol.toFixed(4)} did not restore to ${INITIAL_VOL}`,
    );

    console.log('\n[testWinLoopbackReal] PASS — Real Windows WASAPI ISimpleAudioVolume + Process Loopback PCM compensation (include-pid, local mute, exclude-pid, stop & EOF recovery) verified end-to-end!');
  } finally {
    if (loopback && loopback.exitCode === null) {
      try {
        loopback.stdin.write('stop\n');
        loopback.stdin.end();
      } catch {}
    }
    try {
      tone.stdin.write('stop\n');
      tone.stdin.end();
    } catch {}
    await sleep(150);
    if (tone.exitCode === null) tone.kill();
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  }
}

main().catch((err) => {
  console.error('\n[testWinLoopbackReal] FAIL:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
