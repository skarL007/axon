/**
 * Byte-exact builders for the four soundboard containers, used by the tests of
 * the duration probe, the soundboard routes and the play handler. Every
 * builder states its duration the way a real encoder would (WAV data size,
 * MP3 frame count, Ogg granule position, WebM Duration / block timestamps),
 * with silent or zero payloads, so a test controls the length exactly.
 */

/** 16-bit mono PCM WAV of `seconds` at `sampleRate`. */
export function buildWav(seconds: number, sampleRate = 8_000, audioFormat = 1): Buffer {
  const dataLength = Math.round(seconds * sampleRate) * 2;
  const buf = Buffer.alloc(44 + dataLength);
  buf.write('RIFF', 0, 'latin1');
  buf.writeUInt32LE(36 + dataLength, 4);
  buf.write('WAVE', 8, 'latin1');
  buf.write('fmt ', 12, 'latin1');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(audioFormat, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'latin1');
  buf.writeUInt32LE(dataLength, 40);
  return buf;
}

/** MPEG-1 Layer III, 128 kbps, 44.1 kHz: 417-byte frames of 1152 samples. */
export function buildMp3(frames: number, withId3 = false): Buffer {
  const frameLength = 417;
  const parts: Buffer[] = [];
  if (withId3) {
    const tagBody = Buffer.alloc(20);
    const header = Buffer.from([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, tagBody.length]);
    parts.push(header, tagBody);
  }
  for (let i = 0; i < frames; i++) {
    const frame = Buffer.alloc(frameLength);
    frame[0] = 0xff;
    frame[1] = 0xfb;
    frame[2] = 0x90;
    frame[3] = 0x64;
    parts.push(frame);
  }
  return Buffer.concat(parts);
}

/** Duration in ms of `buildMp3(frames)`. */
export function mp3DurationMs(frames: number): number {
  return Math.round((frames * 1152 * 1000) / 44_100);
}

function oggPage(headerType: number, granule: bigint, serial: number, sequence: number, body: Buffer): Buffer {
  const segments: number[] = [];
  let remaining = body.length;
  while (remaining >= 255) {
    segments.push(255);
    remaining -= 255;
  }
  segments.push(remaining);
  const header = Buffer.alloc(27 + segments.length);
  header.write('OggS', 0, 'latin1');
  header[4] = 0;
  header[5] = headerType;
  header.writeBigInt64LE(granule, 6);
  header.writeUInt32LE(serial, 14);
  header.writeUInt32LE(sequence, 18);
  header.writeUInt32LE(0, 22);
  header[26] = segments.length;
  segments.forEach((s, i) => { header[27 + i] = s; });
  return Buffer.concat([header, body]);
}

/** Ogg Opus whose last page ends `seconds` after the 312-sample pre-skip. */
export function buildOggOpus(seconds: number): Buffer {
  const preSkip = 312;
  const head = Buffer.alloc(19);
  head.write('OpusHead', 0, 'latin1');
  head[8] = 1;
  head[9] = 1;
  head.writeUInt16LE(preSkip, 10);
  head.writeUInt32LE(48_000, 12);
  const tags = Buffer.from('OpusTags\0\0\0\0\0\0\0\0', 'latin1');
  const audio = Buffer.alloc(100);
  return Buffer.concat([
    oggPage(0x02, 0n, 7, 0, head),
    oggPage(0x00, 0n, 7, 1, tags),
    oggPage(0x00, BigInt(preSkip + Math.round(seconds * 24_000)), 7, 2, audio),
    oggPage(0x04, BigInt(preSkip + Math.round(seconds * 48_000)), 7, 3, audio),
  ]);
}

/** Ogg Vorbis at 44.1 kHz whose last granule is `seconds` of samples. */
export function buildOggVorbis(seconds: number): Buffer {
  const ident = Buffer.alloc(30);
  ident[0] = 0x01;
  ident.write('vorbis', 1, 'latin1');
  ident.writeUInt32LE(0, 7);
  ident[11] = 1;
  ident.writeUInt32LE(44_100, 12);
  return Buffer.concat([
    oggPage(0x02, 0n, 9, 0, ident),
    oggPage(0x04, BigInt(Math.round(seconds * 44_100)), 9, 1, Buffer.alloc(64)),
  ]);
}

/** Ogg whose first stream is Theora video. */
export function buildOggTheora(): Buffer {
  const ident = Buffer.alloc(42);
  ident[0] = 0x80;
  ident.write('theora', 1, 'latin1');
  return Buffer.concat([
    oggPage(0x02, 0n, 3, 0, ident),
    oggPage(0x04, 100n, 3, 1, Buffer.alloc(64)),
  ]);
}

function ebmlSize(length: number): Buffer {
  if (length < 0x7f) return Buffer.from([0x80 | length]);
  const out = Buffer.alloc(4);
  out.writeUInt32BE(0x10000000 | length, 0);
  return out;
}

const UNKNOWN_SIZE = Buffer.from([0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]);

function el(id: number[], payload: Buffer, unknownSize = false): Buffer {
  return Buffer.concat([Buffer.from(id), unknownSize ? UNKNOWN_SIZE : ebmlSize(payload.length), payload]);
}

function uint(value: number, bytes: number): Buffer {
  const out = Buffer.alloc(bytes);
  out.writeUIntBE(value, 0, bytes);
  return out;
}

function simpleBlock(relativeMs: number): Buffer {
  const payload = Buffer.alloc(8);
  const head = Buffer.alloc(4);
  head[0] = 0x81; // track 1
  head.writeInt16BE(relativeMs, 1);
  head[3] = 0x80; // keyframe
  return el([0xa3], Buffer.concat([head, payload]));
}

/**
 * WebM shaped like MediaRecorder output: unknown-size Segment and Clusters,
 * 1 ms ticks. `clusters` lists each cluster's timecode and its blocks'
 * relative timestamps; `durationMs` adds an Info Duration element.
 */
export function buildWebm(opts: {
  clusters: { timecode: number; blocks: number[] }[];
  durationMs?: number;
  trackTypes?: number[];
}): Buffer {
  const header = el([0x1a, 0x45, 0xdf, 0xa3], el([0x42, 0x82], Buffer.from('webm', 'latin1')));
  const infoChildren = [el([0x2a, 0xd7, 0xb1], uint(1_000_000, 3))];
  if (opts.durationMs !== undefined) {
    const d = Buffer.alloc(8);
    d.writeDoubleBE(opts.durationMs, 0);
    infoChildren.push(el([0x44, 0x89], d));
  }
  const info = el([0x15, 0x49, 0xa9, 0x66], Buffer.concat(infoChildren));
  const trackEntries = (opts.trackTypes ?? [2]).map((type, i) =>
    el([0xae], Buffer.concat([el([0xd7], uint(i + 1, 1)), el([0x83], uint(type, 1))])));
  const tracks = el([0x16, 0x54, 0xae, 0x6b], Buffer.concat(trackEntries));
  const clusters = opts.clusters.map((c) =>
    el([0x1f, 0x43, 0xb6, 0x75], Buffer.concat([el([0xe7], uint(c.timecode, 4)), ...c.blocks.map(simpleBlock)]), true));
  const segment = el([0x18, 0x53, 0x80, 0x67], Buffer.concat([info, tracks, ...clusters]), true);
  return Buffer.concat([header, segment]);
}
