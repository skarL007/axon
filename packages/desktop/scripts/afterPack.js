// afterPack hook for electron-builder
//
// Three jobs run here, in this order (electron-builder allows only ONE
// afterPack hook, so all three live in this file):
//
//   1. Native module cleanup — removes host-compiled uiohook-napi artifacts so
//      cross-platform builds use the correct prebuilt binaries from the
//      `prebuilds/` directory.
//   2. Electron security fuses — flips RunAsNode/EnableNodeCliInspectArguments/
//      OnlyLoadAppFromAsar on the packaged Electron binary. This runs via
//      `@electron/fuses` directly, not electron-builder's `electronFuses:`
//      config key. electron-builder 26 supports that key, but it flips the
//      fuses after this hook returns, which is after macSign.js has sealed
//      the bundle below. See docs/systems/desktop-security.md.
//   3. On macOS, ad-hoc sign the bundle (see macSign.js).
//
// Order matters, and it is load-bearing in both directions:
//   - Signing seals the bundle's contents, so it must run after every file
//     mutation — both the cleanup's deletions (job 1) and the fuse flip's
//     rewrite of the Electron binary (job 2). Flipping fuses after signing
//     would invalidate the signature and leave a "damaged" bundle.
//   - Because signing now happens *after* the flip, `@electron/fuses`'
//     `resetAdHocDarwinSignature` option is deliberately NOT used: macSign.js
//     re-seals the whole bundle (including the nested Mach-O files under
//     Contents/Resources), which is a strictly stronger seal than the fuse
//     library's darwin-only ad-hoc reset of the single Electron binary.
//
// afterPack is also the only hook available for the signing step —
// electron-builder skips the `afterSign` hook entirely when no signing
// occurred, which is exactly the case this build is in.
//
// Why job 1 is needed:
//   `electron-rebuild` (postinstall) compiles uiohook-napi for the BUILD
//   machine (e.g. macOS arm64), placing the binary in `build/Release/`.
//   `node-gyp-build` checks `build/Release/` BEFORE `prebuilds/{platform}/`,
//   so Windows/Linux packages would load the macOS binary and crash.

const fs = require('fs');
const path = require('path');

const { signMacAppIfUnsigned } = require('./macSign');

const ARCH_BY_ENUM = {
  0: 'ia32',
  1: 'x64',
  2: 'armv7l',
  3: 'arm64',
  4: 'universal',
};

const MACHO_CPU_TYPE_X86_64 = 0x01000007;
const MACHO_CPU_TYPE_ARM64 = 0x0100000c;

/**
 * Normalizes electron-builder's numeric `Arch` enum (or string arch) to a
 * standard Node arch name (`x64`, `arm64`, `universal`, etc.).
 *
 * @param {number | string | undefined} arch
 * @returns {string | null}
 */
function archToString(arch) {
  if (typeof arch === 'string' && arch.trim() !== '') return arch.trim();
  if (typeof arch === 'number' && Object.prototype.hasOwnProperty.call(ARCH_BY_ENUM, arch)) {
    return ARCH_BY_ENUM[arch];
  }
  return null;
}

/**
 * Inspects a Mach-O (64-bit thin or universal fat) binary header and returns
 * the set of supported Node architectures (`arm64`, `x64`), or `null` if the
 * file is not a recognized Mach-O binary.
 *
 * @param {string} filePath
 * @returns {Set<string> | null}
 */
function detectMachOArches(filePath) {
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const header = Buffer.alloc(512);
    const bytesRead = fs.readSync(fd, header, 0, header.length, 0);
    if (bytesRead < 8) return null;

    const magicBE = header.readUInt32BE(0);
    const magicLE = header.readUInt32LE(0);

    // Thin 64-bit Mach-O
    if (magicLE === 0xfeedfacf || magicBE === 0xfeedfacf) {
      const cpuType = magicLE === 0xfeedfacf ? header.readUInt32LE(4) : header.readUInt32BE(4);
      const arches = new Set();
      if (cpuType === MACHO_CPU_TYPE_ARM64) arches.add('arm64');
      if (cpuType === MACHO_CPU_TYPE_X86_64) arches.add('x64');
      return arches;
    }

    // Universal (fat) Mach-O (big-endian header: 0xCAFEBABE, 20-byte fat_arch entries)
    if (magicBE === 0xcafebabe) {
      const count = header.readUInt32BE(4);
      if (count === 0 || count > 16) return null;
      const arches = new Set();
      for (let i = 0; i < count; i++) {
        const offset = 8 + i * 20;
        if (offset + 4 > bytesRead) break;
        const cpuType = header.readUInt32BE(offset);
        if (cpuType === MACHO_CPU_TYPE_ARM64) arches.add('arm64');
        if (cpuType === MACHO_CPU_TYPE_X86_64) arches.add('x64');
      }
      return arches;
    }

    return null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
  }
}

function resolveDefaultHostUiohookDir() {
  try {
    return path.dirname(require.resolve('uiohook-napi/package.json'));
  } catch {
    return null;
  }
}

/**
 * On macOS builds, promotes a locally compiled patched `build/Release/uiohook_napi.node`
 * (containing the `kCGEventTapOptionListenOnly` patch from `patches/uiohook-napi@1.5.5.patch`)
 * into `prebuilds/darwin-<arch>/uiohook-napi.node` BEFORE `build/` is cleaned.
 *
 * Verifies the compiled binary's Mach-O architecture matches `targetArch` so an
 * arm64 host build never corrupts an x64 target bundle (and vice versa).
 *
 * @param {string} uiohookDir Path to `app.asar.unpacked/node_modules/uiohook-napi`.
 * @param {string} platform Target electron-builder platform name.
 * @param {string | null} targetArch Target architecture (`arm64`, `x64`, etc.).
 * @param {{ hostUiohookDir?: string | null; hostPlatform?: string; hostArch?: string }} [options]
 * @returns {{ promoted: boolean; reason: string; source?: string; destination?: string }}
 */
function promotePatchedDarwinAddon(uiohookDir, platform, targetArch, options = {}) {
  if (platform !== 'darwin') {
    return { promoted: false, reason: 'non-darwin' };
  }
  if (!targetArch || (targetArch !== 'arm64' && targetArch !== 'x64')) {
    return { promoted: false, reason: 'unsupported-arch' };
  }

  const hostUiohookDir = options.hostUiohookDir !== undefined
    ? options.hostUiohookDir
    : resolveDefaultHostUiohookDir();

  const candidates = [
    path.join(uiohookDir, 'build', 'Release', 'uiohook_napi.node'),
  ];
  if (hostUiohookDir) {
    const hostAddon = path.join(hostUiohookDir, 'build', 'Release', 'uiohook_napi.node');
    if (!candidates.includes(hostAddon)) candidates.push(hostAddon);
  }

  const source = candidates.find((p) => fs.existsSync(p));
  if (!source) {
    console.warn(`[afterPack] No locally compiled uiohook_napi.node found for darwin-${targetArch}; keeping prebuilt addon`);
    return { promoted: false, reason: 'missing-build' };
  }

  const machoArches = detectMachOArches(source);
  if (machoArches !== null) {
    if (!machoArches.has(targetArch)) {
      console.warn(
        `[afterPack] Skipping promotion of ${source}: Mach-O arch(es) [${[...machoArches].join(', ')}] do not match target darwin-${targetArch}`
      );
      return { promoted: false, reason: 'arch-mismatch' };
    }
  } else {
    const hostPlatform = options.hostPlatform ?? process.platform;
    const hostArch = options.hostArch ?? process.arch;
    if (hostPlatform !== 'darwin' || hostArch !== targetArch) {
      console.warn(
        `[afterPack] Skipping promotion of ${source}: host ${hostPlatform}-${hostArch} does not match target darwin-${targetArch}`
      );
      return { promoted: false, reason: 'arch-mismatch' };
    }
  }

  const destDir = path.join(uiohookDir, 'prebuilds', `darwin-${targetArch}`);
  const destination = path.join(destDir, 'uiohook-napi.node');
  fs.mkdirSync(destDir, { recursive: true });
  fs.copyFileSync(source, destination);
  console.log(`[afterPack] Promoted patched uiohook-napi addon (${source}) -> prebuilds/darwin-${targetArch}/uiohook-napi.node`);
  return { promoted: true, reason: 'promoted', source, destination };
}

/**
 * Promotes patched macOS uiohook-napi addon (when built for the target arch),
 * then strips host-compiled artifacts and foreign-platform prebuilts from the
 * packaged copy of uiohook-napi.
 *
 * @param {string} appDir Resources directory of the packaged app.
 * @param {string} platform electron-builder platform name.
 * @param {string | null} [targetArch] Target architecture name (`arm64`, `x64`, ...).
 * @param {{ hostUiohookDir?: string | null; hostPlatform?: string; hostArch?: string }} [options]
 * @returns {{ promoted: boolean; reason: string; source?: string; destination?: string }}
 */
function cleanNativeModules(appDir, platform, targetArch = null, options = {}) {
  const asarUnpacked = path.join(appDir, 'app.asar.unpacked');
  const uiohookDir = path.join(asarUnpacked, 'node_modules', 'uiohook-napi');

  if (!fs.existsSync(uiohookDir)) {
    console.log(`[afterPack] uiohook-napi not found in ${platform} build — skipping cleanup`);
    return { promoted: false, reason: 'missing-uiohook' };
  }

  // 1. Promote patched darwin build/Release/uiohook_napi.node into prebuilds/ BEFORE cleaning build/
  const promotion = promotePatchedDarwinAddon(uiohookDir, platform, targetArch, options);

  // 2. Remove host-compiled artifacts that shadow prebuilts
  for (const dir of ['build', 'build.bak', 'bin']) {
    const target = path.join(uiohookDir, dir);
    if (fs.existsSync(target)) {
      fs.rmSync(target, { recursive: true, force: true });
      console.log(`[afterPack] Removed ${dir}/ from uiohook-napi (${platform})`);
    }
  }

  // 3. Strip prebuilts for other platforms (saves ~1-2MB per build)
  const prebuildsDir = path.join(uiohookDir, 'prebuilds');
  if (fs.existsSync(prebuildsDir)) {
    for (const entry of fs.readdirSync(prebuildsDir)) {
      const entryPlatform = entry.split('-')[0]; // 'darwin', 'linux', 'win32'
      if (entryPlatform !== platform) {
        fs.rmSync(path.join(prebuildsDir, entry), { recursive: true, force: true });
        console.log(`[afterPack] Stripped prebuilds/${entry} (not needed for ${platform})`);
      }
    }
  }

  console.log(`[afterPack] Native module cleanup done for ${platform}${targetArch ? `-${targetArch}` : ''}`);
  return promotion;
}

/**
 * Flips Electron security fuses on the packaged binary:
 *   - RunAsNode: disabled — the app never re-execs itself as a plain Node
 *     process (no `process.fork`/`ELECTRON_RUN_AS_NODE` usage in this
 *     codebase), so disabling this closes off a known Electron sandbox-
 *     escape technique with no functional cost.
 *   - EnableNodeCliInspectArguments: disabled — the packaged app should
 *     never honour `--inspect`/`--inspect-brk`, which would otherwise let a
 *     local attacker attach a debugger to a running instance and execute
 *     arbitrary code in the main process.
 *   - OnlyLoadAppFromAsar: enabled — Electron will only load app code from
 *     `app.asar`, not from a sibling `app`/`app.asar.unpacked/<app-code>`
 *     directory an attacker could plant. This is compatible with the
 *     existing `asarUnpack: **\/*.node` config: that setting only unpacks
 *     native `.node` addons (loaded via Node's own `dlopen`, not Electron's
 *     asar-aware app loader), which OnlyLoadAppFromAsar does not restrict.
 *
 * `resetAdHocDarwinSignature` is intentionally NOT set. Flipping fuses does
 * invalidate the ad-hoc signature the prebuilt Electron binary ships with,
 * but the caller runs macSign.js immediately afterwards, and that re-seals
 * the entire bundle rather than just the one binary. Enabling the option
 * here would be a weaker, redundant seal on darwin and a no-op elsewhere.
 *
 * `EnableEmbeddedAsarIntegrityValidation` is intentionally NOT flipped here.
 * See docs/systems/desktop-security.md for why. electron-builder does
 * write the matching `ElectronAsarIntegrity` hash into Info.plist, but the
 * fuse fails closed if the hash does not match at launch, and an ad-hoc
 * signature gives an attacker no obstacle to recomputing it, so the fuse
 * buys little until Developer ID signing is in place.
 *
 * @param {object} context electron-builder afterPack hook context.
 * @param {string} platform electron-builder platform name.
 * @returns {Promise<void>}
 */
async function flipElectronFuses(context, platform) {
  // `@electron/fuses` is ESM-only from v2 on, and this hook is CommonJS
  // (packages/desktop/package.json declares no "type", and electron-builder
  // loads the hook with require()). A dynamic import is the one form that
  // works regardless: `require()` of an ESM module only resolves on Node
  // >=20.19/22.12, and release.yml still builds the desktop app on Node 20.
  const { flipFuses, FuseVersion, FuseV1Options } = await import('@electron/fuses');

  const ext = { darwin: '.app', mas: '.app', win32: '.exe', linux: '' }[platform] ?? '';
  // Mirrors electron-builder's own (newer) PlatformPackager#addElectronFuses
  // path resolution: the Linux packager exposes `executableName`; mac/win
  // use `appInfo.productFilename` ("Backspace").
  const executableName =
    typeof context.packager.executableName === 'string'
      ? context.packager.executableName
      : context.packager.appInfo.productFilename;
  const electronBinaryPath = path.join(context.appOutDir, `${executableName}${ext}`);

  await flipFuses(electronBinaryPath, {
    version: FuseVersion.V1,
    [FuseV1Options.RunAsNode]: false,
    [FuseV1Options.EnableNodeCliInspectArguments]: false,
    [FuseV1Options.OnlyLoadAppFromAsar]: true,
  });

  console.log(
    `[afterPack] Electron fuses flipped for ${platform}: RunAsNode=off, EnableNodeCliInspectArguments=off, OnlyLoadAppFromAsar=on`
  );
}

exports.archToString = archToString;
exports.detectMachOArches = detectMachOArches;
exports.promotePatchedDarwinAddon = promotePatchedDarwinAddon;
exports.cleanNativeModules = cleanNativeModules;

exports.default = async function afterPack(context) {
  const platform = context.electronPlatformName; // 'darwin', 'linux', 'win32'
  const targetArch = archToString(context.arch);
  const isMac = platform === 'darwin';
  const appName = `${context.packager.appInfo.productFilename}.app`;
  const appDir = path.join(
    context.appOutDir,
    // macOS bundles resources inside the .app
    isMac ? `${appName}/Contents/Resources` : 'resources'
  );

  cleanNativeModules(appDir, platform, targetArch);

  await flipElectronFuses(context, platform);

  // Must stay last: signing seals the bundle, and both steps above mutate it.
  if (isMac) {
    signMacAppIfUnsigned(path.join(context.appOutDir, appName));
  }
};
