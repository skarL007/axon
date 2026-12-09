// afterAllArtifactBuild hook for electron-builder.
//
// electron-builder writes update info (latest.yml) for the NSIS installer and
// for nothing else, so the portable build has no feed entry of its own. The
// portable build updates itself from `latest-portable.yml`
// (src/portableUpdate.ts): the portable file's name, size and sha512, which it
// checks before it lets the downloaded file anywhere near the running one.
// This hook writes that file beside the artifacts, using the writer in
// portableUpdate.ts so the format has exactly one definition.
//
// It runs once, after every target has been built, and only writes. Nothing is
// uploaded: publishing the portable file together with `latest-portable.yml`
// (copy both into data/desktop/ on the server, as for the installer) is the
// owner's release step. See docs/systems/desktop.md.
//
// The compiled module is read from dist/, which `tsc` produces before
// electron-builder runs in every build script of this package.

const fs = require('fs');
const path = require('path');

const PORTABLE_FILE_RE = /^Axon-\d+\.\d+\.\d+-win-(x64|arm64)-portable\.exe$/;

module.exports = async function afterAllArtifactBuild(context) {
  const { buildPortableFeedYml, portableFeedName, hashFile, parsePortableFeed } = require('../dist/portableUpdate');

  const written = [];
  for (const artifact of context.artifactPaths) {
    const fileName = path.basename(artifact);
    const match = PORTABLE_FILE_RE.exec(fileName);
    if (!match) continue;
    const arch = match[1];
    const version = /^Axon-(\d+\.\d+\.\d+)-/.exec(fileName)[1];

    const { sha512, size } = await hashFile(artifact);
    const yml = buildPortableFeedYml({ version, fileName, sha512, size }, new Date().toISOString());
    // Fail the build here rather than ship a feed the app would refuse to read.
    if (!parsePortableFeed(yml, arch)) {
      throw new Error(`portableFeed: the feed generated for ${fileName} does not parse back`);
    }
    const feedPath = path.join(context.outDir, portableFeedName(arch));
    fs.writeFileSync(feedPath, yml);
    console.log(`  • portable feed  file=${path.relative(process.cwd(), feedPath)}  sha512=${sha512.slice(0, 12)}…  size=${size}`);
    written.push(feedPath);
  }
  return written;
};
