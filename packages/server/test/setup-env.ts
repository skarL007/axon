// Vitest setup: pins the environment config.ts sees at module-load time.
//
// NODE_ENV=test is what makes config.ts skip the checkout's `.env`, so the
// suite reads the same environment on a developer machine as in CI (which has
// no `.env`). Vitest sets NODE_ENV itself unless the shell already exported
// one, which is exactly the case this guards against; the two-instance harness
// sets the same value on every child it spawns.
//
// JWT_SECRET is the one key config.ts requires with no default. Without it,
// every test that transitively imports a server module aborts during import.
// `??=` keeps a value the shell exported deliberately.
//
// Data paths. config.ts defaults DB_PATH, UPLOAD_DIR and the backup and
// desktop-release folders to the checkout's `data/`, which on a developer
// machine is a live instance's database. Any test that reaches the real
// `getDb()` (an unmocked import, a lazy worker) would open that database, run
// pending migrations on it and write a pre-migration snapshot into
// `data/backups/`. Every test file therefore gets its own scratch directory
// under the OS temp dir, and these keys are overwritten unconditionally: a
// value inherited from the shell may well point at the live data, which is the
// one thing a test run must never touch. Tests that need a specific folder
// (and the two-instance harness, which passes DB_PATH per child) still set
// their own afterwards. `initDatabase` refuses the repo default under
// NODE_ENV=test as a second line of defence.

import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET ??= 'test-only-jwt-secret-not-for-production-use!!';

// Respect AXON_TEST_TMPDIR so Windows runs can place scratch SQLite/upload
// directories on a non-system drive (e.g. E:) instead of C:\Users\...\Temp.
const baseTmpDir = process.env.AXON_TEST_TMPDIR?.trim()
  ? resolve(process.env.AXON_TEST_TMPDIR.trim())
  : tmpdir();
mkdirSync(baseTmpDir, { recursive: true });

const scratch = mkdtempSync(join(baseTmpDir, 'backspace-test-data-'));
process.env.DB_PATH = join(scratch, 'backspace.db');
process.env.UPLOAD_DIR = join(scratch, 'uploads');
process.env.BACKUP_DIR = join(scratch, 'backups');
process.env.DESKTOP_RELEASE_DIR = join(scratch, 'desktop');

process.once('exit', () => {
  try {
    rmSync(scratch, { recursive: true, force: true });
  } catch {
    // A database still open on Windows keeps its file locked; the OS temp
    // cleaner reclaims the folder later. Never fail a run over scratch space.
  }
});
