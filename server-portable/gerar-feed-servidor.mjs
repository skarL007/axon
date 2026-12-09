#!/usr/bin/env node
/**
 * Gera e valida `latest-server.json` (feed oficial do Axon Servidor Portatil).
 *
 * Uso:
 *   node gerar-feed-servidor.mjs \
 *     --version 1.8.3 \
 *     --commit a1b2c3d \
 *     --base-url https://github.com/skarL007/axon/releases/latest/download \
 *     --out /caminho/latest-server.json \
 *     [--full-package /caminho/Axon-Servidor-1.8.2.zip] \
 *     [--app-update /caminho/axon-server-app-1.8.2-a1b2c3d.tar.gz] \
 *     [--scripts /caminho/axon-server-scripts-1.8.2.tar.gz] \
 *     [--source /caminho/axon-portatil-codigo-fonte-1.8.2.tar.gz] \
 *     [--web-delta /caminho/axon-web-1.8.2-a1b2c3d.tar.gz] \
 *     [--migration-package /caminho/Migrar-Axon-Servidor.zip] \
 *     [--compatible-commits sha1,sha2] \
 *     [--changelog "Item 1" --changelog "Item 2"]
 */
import { createHash } from 'node:crypto';
import { createReadStream, statSync, writeFileSync, renameSync } from 'node:fs';
import path from 'node:path';

function parseArgs(argv) {
  const opts = { changelog: [], compatibleCommits: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`Falta valor para ${arg}`);
      i += 1;
      return argv[i];
    };
    switch (arg) {
      case '--version': opts.version = next(); break;
      case '--commit': opts.commit = next(); break;
      case '--base-url': opts.baseUrl = next(); break;
      case '--download-page': opts.downloadPageUrl = next(); break;
      case '--out': opts.out = next(); break;
      case '--full-package': opts.fullPackage = next(); break;
      case '--app-update': opts.appUpdate = next(); break;
      case '--scripts': opts.scripts = next(); break;
      case '--source': opts.source = next(); break;
      case '--web-delta': opts.webDelta = next(); break;
      case '--migration-package': opts.migrationPackage = next(); break;
      case '--compatible-commits':
        opts.compatibleCommits.push(...next().split(',').map(s => s.trim()).filter(Boolean));
        break;
      case '--changelog': opts.changelog.push(next()); break;
      default: throw new Error(`Argumento desconhecido: ${arg}`);
    }
  }
  return opts;
}

async function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(filePath);
    stream.on('error', reject);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

async function describeArtifact(filePath, baseUrl) {
  const stat = statSync(filePath);
  if (!stat.isFile() || stat.size <= 0) {
    throw new Error(`Artefato invalido ou vazio: ${filePath}`);
  }
  const filename = path.basename(filePath);
  const sha256 = await sha256File(filePath);
  return {
    filename,
    url: `${baseUrl}/${encodeURIComponent(filename)}`,
    size: stat.size,
    sha256,
  };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts.version || !/^\d+\.\d+\.\d+$/.test(opts.version)) {
    throw new Error('Informe --version no formato x.y.z');
  }
  if (!opts.commit || !/^[a-fA-F0-9]{6,40}$/.test(opts.commit)) {
    throw new Error('Informe --commit (hash git curto ou completo)');
  }
  if (!opts.out) throw new Error('Informe --out <caminho/latest-server.json>');
  if (!opts.fullPackage && !opts.appUpdate) {
    throw new Error('Informe ao menos --full-package ou --app-update');
  }

  const baseUrl = (opts.baseUrl || 'https://github.com/skarL007/axon/releases/latest/download').replace(/\/+$/, '');
  const downloadPageUrl = opts.downloadPageUrl || 'https://github.com/skarL007/axon/releases/latest';

  const feed = {
    schemaVersion: 1,
    version: opts.version,
    commit: opts.commit,
    releasedAt: new Date().toISOString(),
    changelog: opts.changelog,
    downloadPageUrl,
  };

  if (opts.fullPackage) {
    feed.fullPackage = await describeArtifact(opts.fullPackage, baseUrl);
  }
  if (opts.appUpdate) {
    const appArt = await describeArtifact(opts.appUpdate, baseUrl);
    feed.appUpdate = { kind: 'full-image', ...appArt };
    if (opts.scripts) {
      feed.appUpdate.scripts = await describeArtifact(opts.scripts, baseUrl);
    }
    if (opts.source) {
      feed.appUpdate.source = await describeArtifact(opts.source, baseUrl);
    }
  }
  if (opts.webDelta) {
    const deltaArt = await describeArtifact(opts.webDelta, baseUrl);
    feed.webDelta = {
      compatibleServerCommits: opts.compatibleCommits.length > 0 ? opts.compatibleCommits : [opts.commit],
      ...deltaArt,
    };
  }
  if (opts.migrationPackage) {
    feed.migrationPackage = await describeArtifact(opts.migrationPackage, baseUrl);
  }

  const tmp = `${opts.out}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(feed, null, 2)}\n`, 'utf8');
  renameSync(tmp, opts.out);
  console.log(`OK: ${opts.out} (version=${feed.version}, commit=${feed.commit})`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
