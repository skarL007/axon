import {
  SOUNDBOARD_FILE_EXTENSIONS,
  SOUNDBOARD_MAX_FILE_BYTES,
  SOUNDBOARD_MAX_DURATION_MS,
  SOUNDBOARD_DURATION_TOLERANCE_MS,
  SOUNDBOARD_NAME_MAX_LENGTH,
  SOUNDBOARD_MAX_SOUNDS,
  normalizeSoundboardName,
  type SoundboardSound,
} from '@backspace/shared';

/**
 * Client-side checks of a file picked for the soundboard, run before the
 * upload so the common mistakes are explained at once. The server repeats
 * every check on the bytes it stored and is the one that decides; these only
 * save a round trip.
 */
export type SoundFileProblem =
  | { kind: 'wrongType' }
  | { kind: 'tooLarge'; maxKb: number }
  | { kind: 'undecodable' }
  | { kind: 'tooLong'; seconds: number; maxSeconds: number };

const AUDIO_MIME_PREFIXES = ['audio/mpeg', 'audio/mp3', 'audio/ogg', 'audio/opus', 'audio/wav', 'audio/x-wav', 'audio/wave', 'audio/webm', 'video/webm', 'application/ogg'];

function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot === -1 ? '' : name.slice(dot).toLowerCase();
}

/** Type and size, from what the browser says about the file. */
export function checkSoundFileBasics(file: { name: string; size: number; type: string }): SoundFileProblem | null {
  const ext = extensionOf(file.name);
  const extOk = (SOUNDBOARD_FILE_EXTENSIONS as readonly string[]).includes(ext);
  const typeOk = AUDIO_MIME_PREFIXES.some((prefix) => file.type.toLowerCase().startsWith(prefix));
  if (!extOk && !typeOk) return { kind: 'wrongType' };
  if (file.size > SOUNDBOARD_MAX_FILE_BYTES) return { kind: 'tooLarge', maxKb: SOUNDBOARD_MAX_FILE_BYTES / 1024 };
  return null;
}

/** Duration as the browser decoded it, against the same limit and slack the server applies. */
export function checkSoundDuration(durationSeconds: number): SoundFileProblem | null {
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) return { kind: 'undecodable' };
  if (durationSeconds * 1000 > SOUNDBOARD_MAX_DURATION_MS + SOUNDBOARD_DURATION_TOLERANCE_MS) {
    return { kind: 'tooLong', seconds: Math.round(durationSeconds * 10) / 10, maxSeconds: SOUNDBOARD_MAX_DURATION_MS / 1000 };
  }
  return null;
}

/** A starting name from the file name: no extension, separators as spaces, trimmed to the limit. */
export function defaultSoundName(fileName: string): string {
  const dot = fileName.lastIndexOf('.');
  const base = dot > 0 ? fileName.slice(0, dot) : fileName;
  return normalizeSoundboardName(base.replace(/[_-]+/g, ' ')).slice(0, SOUNDBOARD_NAME_MAX_LENGTH).trim();
}

/** Whether another sound fits in a space that holds `count`. */
export function hasSoundboardRoom(count: number): boolean {
  return count < SOUNDBOARD_MAX_SOUNDS;
}

/** Above this many sounds the popover offers a search field. */
export const SOUNDBOARD_SEARCH_THRESHOLD = 12;

/**
 * Sounds whose name or emoji contains the query, case-insensitively, in their
 * stored order. An empty query keeps every sound.
 */
export function filterSounds(sounds: readonly SoundboardSound[], query: string): SoundboardSound[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...sounds];
  return sounds.filter((s) => s.name.toLowerCase().includes(q) || (s.emoji !== null && s.emoji.includes(q)));
}
