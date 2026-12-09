import React, { useMemo } from 'react';

/**
 * Pure TypeScript, zero-dependency, 100% offline ISO/IEC 18004 QR Code encoder
 * (Byte mode, Error Correction Level M, Versions 1–10 — up to 213 UTF-8 bytes).
 *
 * Emits a crisp single-path SVG with proper quiet zone so strict CSP rules
 * never require external QR APIs or canvas data URLs.
 */

interface VersionSpec {
  version: number;
  size: number;
  maxBytes: number;
  ecPerBlock: number;
  blocks: ReadonlyArray<readonly [count: number, dataCodewords: number]>;
  alignment: readonly number[];
  remainderBits: number;
  versionInfo?: number;
}

// ISO/IEC 18004 Table 9 (EC Level M) + Table E.1 (alignment centers) + Annex D (version info)
const VERSION_SPECS: readonly VersionSpec[] = [
  { version: 1,  size: 21, maxBytes: 14,  ecPerBlock: 10, blocks: [[1, 16]],            alignment: [],           remainderBits: 0 },
  { version: 2,  size: 25, maxBytes: 26,  ecPerBlock: 16, blocks: [[1, 28]],            alignment: [6, 18],      remainderBits: 7 },
  { version: 3,  size: 29, maxBytes: 42,  ecPerBlock: 26, blocks: [[1, 44]],            alignment: [6, 22],      remainderBits: 7 },
  { version: 4,  size: 33, maxBytes: 62,  ecPerBlock: 18, blocks: [[2, 32]],            alignment: [6, 26],      remainderBits: 7 },
  { version: 5,  size: 37, maxBytes: 84,  ecPerBlock: 24, blocks: [[2, 43]],            alignment: [6, 30],      remainderBits: 7 },
  { version: 6,  size: 41, maxBytes: 106, ecPerBlock: 16, blocks: [[4, 27]],            alignment: [6, 34],      remainderBits: 7 },
  { version: 7,  size: 45, maxBytes: 122, ecPerBlock: 18, blocks: [[4, 31]],            alignment: [6, 22, 38],  remainderBits: 0, versionInfo: 0x07c94 },
  { version: 8,  size: 49, maxBytes: 152, ecPerBlock: 22, blocks: [[2, 38], [2, 39]],   alignment: [6, 24, 42],  remainderBits: 0, versionInfo: 0x085bc },
  { version: 9,  size: 53, maxBytes: 180, ecPerBlock: 22, blocks: [[3, 36], [2, 37]],   alignment: [6, 26, 46],  remainderBits: 0, versionInfo: 0x09a99 },
  { version: 10, size: 57, maxBytes: 213, ecPerBlock: 26, blocks: [[4, 43], [1, 44]],   alignment: [6, 28, 50],  remainderBits: 0, versionInfo: 0x0a4d3 },
];

// ISO/IEC 18004 Annex C precomputed 15-bit Format Information for EC Level M (00) + mask 0..7
const FORMAT_INFO_M: readonly number[] = [
  0x5412, // mask 0
  0x5125, // mask 1
  0x5e7c, // mask 2
  0x5b4b, // mask 3
  0x45f9, // mask 4
  0x40ce, // mask 5
  0x4f97, // mask 6
  0x4aa0, // mask 7
];

// GF(256) lookup tables for primitive polynomial 0x11D
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255]!;
  }
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a]! + GF_LOG[b]!]!;
}

function rsGeneratorPoly(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const factor = GF_EXP[i]!;
    for (let j = 0; j < poly.length; j++) {
      next[j] = (next[j] ?? 0) ^ poly[j]!;
      next[j + 1] = (next[j + 1] ?? 0) ^ gfMul(poly[j]!, factor);
    }
    poly = next;
  }
  return poly;
}

function rsComputeEc(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = rsGeneratorPoly(ecCount);
  const rem = new Uint8Array(ecCount);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i]! ^ rem[0]!;
    rem.copyWithin(0, 1);
    rem[ecCount - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecCount; j++) {
        rem[j] = (rem[j] ?? 0) ^ gfMul(gen[j + 1]!, factor);
      }
    }
  }
  return rem;
}

function utf8Bytes(text: string): Uint8Array {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(text);
  }
  const out: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) out.push(code);
    else if (code < 0x800) out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    else out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
  }
  return new Uint8Array(out);
}

function selectSpec(byteLen: number): VersionSpec {
  for (const spec of VERSION_SPECS) {
    if (byteLen <= spec.maxBytes) return spec;
  }
  return VERSION_SPECS[VERSION_SPECS.length - 1]!;
}

function buildCodewords(bytes: Uint8Array, spec: VersionSpec): Uint8Array {
  const totalDataCw = spec.blocks.reduce((acc, [cnt, cw]) => acc + cnt * cw, 0);
  const payload = bytes.length > spec.maxBytes ? bytes.subarray(0, spec.maxBytes) : bytes;
  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };

  // Byte mode indicator (0100) + character count (8 bits for V1–9, 16 bits for V10)
  pushBits(0b0100, 4);
  pushBits(payload.length, spec.version >= 10 ? 16 : 8);
  for (let i = 0; i < payload.length; i++) {
    pushBits(payload[i]!, 8);
  }

  // Terminator (up to 4 zero bits)
  const totalBits = totalDataCw * 8;
  const termLen = Math.min(4, totalBits - bits.length);
  pushBits(0, termLen);

  // Align to byte boundary
  while (bits.length % 8 !== 0) bits.push(0);

  // Pad codewords alternating 0xEC and 0x11
  const dataCw = new Uint8Array(totalDataCw);
  let byteIdx = 0;
  for (let i = 0; i < bits.length; i += 8) {
    let b = 0;
    for (let k = 0; k < 8; k++) b = (b << 1) | bits[i + k]!;
    dataCw[byteIdx++] = b;
  }
  let padToggle = 0;
  while (byteIdx < totalDataCw) {
    dataCw[byteIdx++] = padToggle === 0 ? 0xec : 0x11;
    padToggle ^= 1;
  }

  // Split into RS blocks and compute EC bytes
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let offset = 0;
  for (const [count, cwLen] of spec.blocks) {
    for (let b = 0; b < count; b++) {
      const slice = dataCw.subarray(offset, offset + cwLen);
      offset += cwLen;
      dataBlocks.push(slice);
      ecBlocks.push(rsComputeEc(slice, spec.ecPerBlock));
    }
  }

  // Interleave data codewords, then EC codewords
  const maxBlockLen = Math.max(...dataBlocks.map((b) => b.length));
  const totalOut = totalDataCw + dataBlocks.length * spec.ecPerBlock;
  const result = new Uint8Array(totalOut);
  let pos = 0;
  for (let i = 0; i < maxBlockLen; i++) {
    for (const blk of dataBlocks) {
      if (i < blk.length) result[pos++] = blk[i]!;
    }
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (const ec of ecBlocks) {
      result[pos++] = ec[i]!;
    }
  }
  return result;
}

function maskCondition(maskId: number, r: number, c: number): boolean {
  switch (maskId) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    default: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
  }
}

function placeFormatInfo(grid: Uint8Array, size: number, maskId: number): void {
  const fmt = FORMAT_INFO_M[maskId]!;
  // Bits 14..0 (MSB first): bit i is (fmt >>> (14 - i)) & 1
  const bit = (i: number) => (fmt >>> (14 - i)) & 1;

  // Top-left horizontal & vertical strips
  const tlCols = [0, 1, 2, 3, 4, 5, 7, 8];
  for (let i = 0; i < 8; i++) grid[8 * size + tlCols[i]!] = bit(i);
  const tlRows = [7, 5, 4, 3, 2, 1, 0];
  for (let i = 0; i < 7; i++) grid[tlRows[i]! * size + 8] = bit(8 + i);

  // Split copy: bottom-left vertical (bits 0..6) & top-right horizontal (bits 7..14)
  for (let i = 0; i < 7; i++) grid[(size - 1 - i) * size + 8] = bit(i);
  for (let i = 0; i < 8; i++) grid[8 * size + (size - 8 + i)] = bit(7 + i);
}

function computePenalty(grid: Uint8Array, size: number): number {
  let penalty = 0;
  let darkCount = 0;

  // Rule 1 & Rule 3 along rows and columns
  const checkLine = (getCell: (i: number) => number) => {
    let runColor = -1;
    let runLen = 0;
    let history = 0;
    for (let i = 0; i < size; i++) {
      const v = getCell(i);
      if (v === runColor) {
        runLen++;
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5);
        runColor = v;
        runLen = 1;
      }
      history = ((history << 1) | v) & 0x7ff;
      if (i >= 10 && (history === 0b10111010000 || history === 0b00001011101)) {
        penalty += 40;
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5);
  };

  for (let r = 0; r < size; r++) {
    checkLine((c) => grid[r * size + c]!);
    for (let c = 0; c < size; c++) {
      const v = grid[r * size + c]!;
      darkCount += v;
      if (r < size - 1 && c < size - 1) {
        if (
          v === grid[r * size + c + 1] &&
          v === grid[(r + 1) * size + c] &&
          v === grid[(r + 1) * size + c + 1]
        ) {
          penalty += 3;
        }
      }
    }
  }
  for (let c = 0; c < size; c++) {
    checkLine((r) => grid[r * size + c]!);
  }

  // Rule 4: dark ratio balance
  const total = size * size;
  const pct = (darkCount * 100) / total;
  const steps = Math.floor(Math.abs(pct - 50) / 5);
  penalty += steps * 10;

  return penalty;
}

export interface QrMatrix {
  version: number;
  size: number;
  modules: Uint8Array; // row-major 0 | 1
}

/**
 * Encodes `text` into a standard QR matrix (Version 1–10, EC Level M, Byte mode).
 */
export function encodeQrMatrix(text: string): QrMatrix {
  const bytes = utf8Bytes(text || 'https://axon.local');
  const spec = selectSpec(bytes.length);
  const size = spec.size;
  const codewords = buildCodewords(bytes, spec);

  const base = new Uint8Array(size * size);
  const isFunction = new Uint8Array(size * size);

  const setFn = (r: number, c: number, dark: boolean) => {
    if (r < 0 || r >= size || c < 0 || c >= size) return;
    base[r * size + c] = dark ? 1 : 0;
    isFunction[r * size + c] = 1;
  };

  // 1. Finder patterns + 1-module white separators
  const drawFinder = (top: number, left: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = top + dr;
        const c = left + dc;
        if (r < 0 || r >= size || c < 0 || c >= size) continue;
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const onBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const inCore = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        setFn(r, c, inOuter && (onBorder || inCore));
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // 2. Timing patterns
  for (let i = 8; i < size - 8; i++) {
    setFn(6, i, i % 2 === 0);
    setFn(i, 6, i % 2 === 0);
  }

  // 3. Alignment patterns (V2–V10)
  for (const cr of spec.alignment) {
    for (const cc of spec.alignment) {
      if (isFunction[cr * size + cc]) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dist = Math.max(Math.abs(dr), Math.abs(dc));
          setFn(cr + dr, cc + dc, dist === 0 || dist === 2);
        }
      }
    }
  }

  // 4. Reserve format information strips + fixed dark module
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      isFunction[8 * size + i] = 1;
      isFunction[i * size + 8] = 1;
    }
  }
  for (let i = 0; i < 8; i++) {
    isFunction[8 * size + (size - 1 - i)] = 1;
    isFunction[(size - 1 - i) * size + 8] = 1;
  }
  setFn(4 * spec.version + 9, 8, true);

  // 5. Version information blocks (V7–V10)
  if (spec.versionInfo !== undefined) {
    for (let i = 0; i < 18; i++) {
      const dark = ((spec.versionInfo >>> i) & 1) === 1;
      const a = Math.floor(i / 3);
      const b = size - 11 + (i % 3);
      setFn(a, b, dark);
      setFn(b, a, dark);
    }
  }

  // 6. Place data + EC bits in standard upward/downward 2-column zigzag
  const totalBits = codewords.length * 8 + spec.remainderBits;
  let bitIdx = 0;
  let upward = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5; // skip vertical timing strip
    for (let step = 0; step < size; step++) {
      const r = upward ? size - 1 - step : step;
      for (let colOff = 0; colOff < 2; colOff++) {
        const c = right - colOff;
        if (isFunction[r * size + c]) continue;
        let dark = 0;
        if (bitIdx < codewords.length * 8) {
          dark = (codewords[bitIdx >> 3]! >>> (7 - (bitIdx & 7))) & 1;
        }
        if (bitIdx < totalBits) bitIdx++;
        base[r * size + c] = dark;
      }
    }
    upward = !upward;
  }

  // 7. Evaluate all 8 masks and select the lowest-penalty pattern
  let bestMask = 0;
  let bestPenalty = Infinity;
  let bestGrid = new Uint8Array(size * size);

  for (let m = 0; m < 8; m++) {
    const candidate = new Uint8Array(base);
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        const idx = r * size + c;
        if (!isFunction[idx] && maskCondition(m, r, c)) {
          candidate[idx] = (candidate[idx] ?? 0) ^ 1;
        }
      }
    }
    placeFormatInfo(candidate, size, m);
    const p = computePenalty(candidate, size);
    if (p < bestPenalty) {
      bestPenalty = p;
      bestMask = m;
      bestGrid = candidate;
    }
  }

  void bestMask;
  return { version: spec.version, size, modules: bestGrid };
}

export interface OfflineQrCodeProps {
  /** URL or text payload to encode offline into SVG. */
  value: string;
  /** Rendered pixel width/height (default 148). */
  size?: number;
  /** Quiet zone modules around the code (ISO recommends 4; default 3). */
  quietZone?: number;
  /** Foreground dark module color. */
  fgColor?: string;
  /** Background quiet-zone color. */
  bgColor?: string;
  /** Accessible label describing what scanning the QR code opens. */
  ariaLabel?: string;
  className?: string;
}

export function OfflineQrCode({
  value,
  size = 148,
  quietZone = 3,
  fgColor = '#0A0F1A',
  bgColor = '#FFFFFF',
  ariaLabel,
  className,
}: OfflineQrCodeProps) {
  const { matrix, pathData, viewSize } = useMemo(() => {
    const mat = encodeQrMatrix(value);
    const parts: string[] = [];
    for (let r = 0; r < mat.size; r++) {
      for (let c = 0; c < mat.size; c++) {
        if (mat.modules[r * mat.size + c]) {
          parts.push(`M${c + quietZone},${r + quietZone}h1v1h-1z`);
        }
      }
    }
    return {
      matrix: mat,
      pathData: parts.join(''),
      viewSize: mat.size + quietZone * 2,
    };
  }, [value, quietZone]);

  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${viewSize} ${viewSize}`}
      role="img"
      aria-label={ariaLabel ?? `QR Code: ${value}`}
      data-testid="offline-qr-code"
      data-qr-version={matrix.version}
      data-qr-size={matrix.size}
      shapeRendering="crispEdges"
      className={className}
    >
      <rect width={viewSize} height={viewSize} fill={bgColor} />
      <path d={pathData} fill={fgColor} />
    </svg>
  );
}
