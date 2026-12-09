import { execFile } from 'child_process';
import path from 'path';
import fs from 'fs';
import { resolveWindowsSystemBinary } from './ipcSender';

// ─── Local Activity type (structural match with @backspace/shared Activity) ─

interface ActivityTimestamps {
  start?: number;
  end?: number;
}

interface Activity {
  type: string;
  name: string;
  details?: string;
  state?: string;
  timestamps?: ActivityTimestamps;
}

// ─── Game dictionary types ──────────────────────────────────────────────────

interface GameEntry {
  id: string;
  name: string;
  processes: string[];
  type?: string;
}

const VALID_TYPES = new Set(['playing', 'listening', 'watching', 'streaming']);
const POLL_INTERVAL_MS = 15_000;

// ─── Module state ───────────────────────────────────────────────────────────

let processMap: Map<string, GameEntry> = new Map();
let gameEntries: GameEntry[] = [];
let currentGameId: string | null = null;
let currentActivity: Activity | null = null;
let intervalId: NodeJS.Timeout | null = null;
let isPolling = false;
let hasErrored = false;
let onChangeCallback: ((activity: Activity | null) => void) | null = null;

// ─── Dictionary loading ────────────────────────────────────────────────────

/**
 * Parse and validate a game entry from the dictionary.
 * Returns a valid GameEntry or null if the entry is malformed.
 */
function parseGameEntry(entry: unknown): GameEntry | null {
  if (!entry || typeof entry !== 'object') return null;
  const e = entry as Record<string, unknown>;

  if (typeof e.id !== 'string' || !e.id || typeof e.name !== 'string' || !e.name ||
      !Array.isArray(e.processes) || e.processes.length === 0 ||
      !e.processes.every((p: unknown) => typeof p === 'string')) {
    return null;
  }

  const type = typeof e.type === 'string' && VALID_TYPES.has(e.type) ? e.type : 'playing';

  return {
    id: e.id,
    name: e.name,
    processes: e.processes as string[],
    type,
  };
}

/**
 * Load a game dictionary from a file path.
 * Supports both formats:
 *   - Bare array (legacy, version 0): [{ id, name, processes }, ...]
 *   - Versioned object: { version: number, games: [...] }
 *
 * On success, populates `gameEntries` and `processMap` and returns the version.
 * On failure, returns { success: false, version: 0 } without modifying state.
 */
function loadDictionary(filePath: string): { success: boolean; version: number } {
  let raw: string;
  try {
    raw = fs.readFileSync(filePath, 'utf-8');
  } catch {
    console.warn('[ActivityDetector] Dictionary not found at', filePath);
    return { success: false, version: 0 };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    console.warn('[ActivityDetector] Dictionary contains malformed JSON at', filePath);
    return { success: false, version: 0 };
  }

  // Determine format: bare array (version 0) vs versioned object
  let version = 0;
  let entries: unknown[];

  if (Array.isArray(parsed)) {
    // Legacy bare-array format
    version = 0;
    entries = parsed;
  } else if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const obj = parsed as Record<string, unknown>;
    if (typeof obj.version === 'number' && Array.isArray(obj.games)) {
      version = obj.version;
      entries = obj.games;
    } else {
      console.warn('[ActivityDetector] Dictionary has unknown structure at', filePath);
      return { success: false, version: 0 };
    }
  } else {
    console.warn('[ActivityDetector] Dictionary root must be an array or versioned object at', filePath);
    return { success: false, version: 0 };
  }

  const newEntries: GameEntry[] = [];
  const newMap = new Map<string, GameEntry>();

  for (const entry of entries) {
    const gameEntry = parseGameEntry(entry);
    if (!gameEntry) {
      const e = entry as Record<string, unknown> | null;
      console.warn('[ActivityDetector] Skipping invalid entry:', e?.id ?? JSON.stringify(entry));
      continue;
    }

    newEntries.push(gameEntry);

    for (const proc of gameEntry.processes) {
      const key = proc.toLowerCase();
      if (!newMap.has(key)) {
        newMap.set(key, gameEntry);
      }
    }
  }

  if (newMap.size === 0) {
    console.warn('[ActivityDetector] No valid entries in dictionary at', filePath);
    return { success: false, version: 0 };
  }

  // Commit to module state
  gameEntries = newEntries;
  processMap = newMap;

  console.log(`[ActivityDetector] Loaded ${newEntries.length} games (${newMap.size} process names) v${version} from ${filePath}`);
  return { success: true, version };
}

// ─── Platform-specific process listing ──────────────────────────────────────

export function getProcessCommand(
  platform: NodeJS.Platform = process.platform,
  systemRoot?: string,
): { executable: string; args: string[] } | null {
  if (platform === 'win32') {
    const tasklist = resolveWindowsSystemBinary('tasklist.exe', systemRoot);
    if (!tasklist) return null;
    return { executable: tasklist, args: ['/fo', 'csv', '/nh'] };
  }
  if (platform === 'darwin') {
    return { executable: 'ps', args: ['-c', '-A', '-o', 'comm'] };
  }
  // Linux and other Unix
  return { executable: 'ps', args: ['-A', '-o', 'comm'] };
}

function parseProcessList(stdout: string): Set<string> {
  const names = new Set<string>();

  if (process.platform === 'win32') {
    // Windows tasklist CSV: "ImageName","PID","SessionName","Session#","MemUsage"
    for (const line of stdout.split('\n')) {
      const match = line.match(/^"([^"]+)"/);
      if (match && match[1]) {
        names.add(match[1].toLowerCase());
      }
    }
  } else {
    // macOS/Linux: one process name per line, first line may be header
    const lines = stdout.split('\n');
    for (let i = 0; i < lines.length; i++) {
      const name = lines[i]?.trim();
      if (!name) continue;
      // Skip header line (COMM or COMMAND)
      if (i === 0 && (name === 'COMM' || name === 'COMMAND')) continue;
      names.add(name.toLowerCase());
    }
  }

  return names;
}

// ─── Poll logic ─────────────────────────────────────────────────────────────

function poll(): void {
  if (isPolling) return; // Previous poll still in-flight
  isPolling = true;

  const cmd = getProcessCommand();
  if (!cmd) {
    isPolling = false;
    if (!hasErrored) {
      console.warn('[ActivityDetector] Could not resolve System32 tasklist.exe — stopping detection');
      hasErrored = true;
      stopActivityDetection();
    }
    return;
  }
  const { executable, args } = cmd;

  execFile(executable, args, { maxBuffer: 1024 * 1024 }, (error, stdout) => {
    isPolling = false;

    if (error) {
      if (!hasErrored) {
        console.warn('[ActivityDetector] execFile failed:', error.message, '— stopping detection');
        hasErrored = true;
        stopActivityDetection();
      }
      return;
    }

    const runningProcesses = parseProcessList(stdout);

    // Find first matching game (dictionary order = priority)
    let matchedEntry: GameEntry | null = null;
    for (const entry of gameEntries) {
      for (const proc of entry.processes) {
        if (runningProcesses.has(proc.toLowerCase())) {
          matchedEntry = entry;
          break;
        }
      }
      if (matchedEntry) break;
    }

    if (matchedEntry) {
      if (matchedEntry.id !== currentGameId) {
        // New game detected (or game changed)
        currentGameId = matchedEntry.id;
        currentActivity = {
          type: matchedEntry.type ?? 'playing',
          name: matchedEntry.name,
          timestamps: { start: Date.now() },
        };
        onChangeCallback?.(currentActivity);
      }
      // Same game still running — no change, skip IPC
    } else {
      if (currentGameId !== null) {
        // Game exited
        currentGameId = null;
        currentActivity = null;
        onChangeCallback?.(null);
      }
      // No game was running before either — skip
    }
  });
}

// ─── Public API ─────────────────────────────────────────────────────────────

export function startActivityDetection(
  onActivityChange: (activity: Activity | null) => void,
): void {
  if (intervalId) return; // Already running

  // Load strictly from the bundled local game dictionary (no remote phone-home).
  const seedPath = path.join(__dirname, '..', 'resources', 'games.json');
  const seedResult = loadDictionary(seedPath);
  if (!seedResult.success) {
    console.warn('[ActivityDetector] No valid dictionary found — detection disabled');
    return;
  }

  onChangeCallback = onActivityChange;
  hasErrored = false;

  // Run first poll immediately
  poll();

  // Then poll every 15 seconds
  intervalId = setInterval(poll, POLL_INTERVAL_MS);
}

export function stopActivityDetection(): void {
  if (intervalId) {
    clearInterval(intervalId);
    intervalId = null;
  }
  onChangeCallback = null;
}

export function getCurrentActivity(): Activity | null {
  return currentActivity;
}
