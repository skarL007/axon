/**
 * Parse a single HTTP `Range: bytes=...` header per RFC 9110 §14.1.2.
 * Returns inclusive `{ start, end }` bounds clamped to `fileSize - 1`, or
 * `null` when the header is malformed, multi-range, unsatisfiable, or the
 * target file is empty.
 */
export function parseByteRange(
  rangeHeader: string,
  fileSize: number,
): { start: number; end: number } | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
  if (!match || fileSize <= 0) return null;
  const [, rawStart, rawEnd] = match;
  if (!rawStart && !rawEnd) return null;

  let start: number;
  let end: number;
  if (!rawStart) {
    // Suffix-byte-range-spec (`bytes=-N`): last N bytes of the file.
    const suffix = Number(rawEnd);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return null;
    start = Math.max(0, fileSize - suffix);
    end = fileSize - 1;
  } else {
    start = Number(rawStart);
    end = rawEnd ? Number(rawEnd) : fileSize - 1;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) return null;
    if (start >= fileSize || start > end) return null;
    end = Math.min(end, fileSize - 1);
  }
  return { start, end };
}
