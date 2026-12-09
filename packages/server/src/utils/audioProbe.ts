/**
 * Container detection and duration probing for short audio files, in plain
 * TypeScript over the file's bytes.
 *
 * The soundboard needs a hard duration limit enforced by the server. ffprobe
 * gives a duration when it is installed (the Docker image ships it), but the
 * server must not depend on it: a bare-metal instance without ffmpeg would
 * otherwise accept any length. These parsers read only what the four accepted
 * containers already state about time, so no decoder and no new dependency is
 * needed:
 *
 * - WAV: the `data` chunk size divided by the `fmt ` chunk's byte rate.
 * - Ogg (Vorbis or Opus): the last page's granule position over the stream's
 *   sample rate (Opus: 48 kHz, minus the pre-skip).
 * - MP3 (MPEG-1/2/2.5 Layer I/II/III): the sum of every frame's samples, frame
 *   by frame, so VBR files and lying Xing headers are measured, not read.
 * - WebM (Matroska): the larger of the Segment Info `Duration` and the last
 *   block's timestamp (MediaRecorder output has no `Duration`), which is within
 *   one frame of the true length.
 *
 * The container is decided from the bytes, never from the file name or the
 * uploader's mimetype, and the caller stores the file under the extension of
 * the detected container. Anything else (FLAC, AAC, an Ogg or WebM carrying
 * video) is reported as unsupported.
 */

export type AudioContainer = 'mp3' | 'ogg' | 'wav' | 'webm';

export interface AudioProbeResult {
  container: AudioContainer;
  /** Canonical mimetype of the container. */
  mimetype: string;
  /** Canonical file extension, with the dot. */
  extension: string;
  /** False when the container holds something the soundboard does not accept (video, an unknown codec). */
  supported: boolean;
  /** Duration in milliseconds, or null when the bytes do not state it. */
  durationMs: number | null;
}

const CONTAINER_INFO: Record<AudioContainer, { mimetype: string; extension: string }> = {
  mp3: { mimetype: 'audio/mpeg', extension: '.mp3' },
  ogg: { mimetype: 'audio/ogg', extension: '.ogg' },
  wav: { mimetype: 'audio/wav', extension: '.wav' },
  webm: { mimetype: 'audio/webm', extension: '.webm' },
};

function result(container: AudioContainer, supported: boolean, durationMs: number | null): AudioProbeResult {
  const ms = durationMs !== null && Number.isFinite(durationMs) && durationMs >= 0 ? Math.round(durationMs) : null;
  return { container, ...CONTAINER_INFO[container], supported, durationMs: ms };
}

function ascii(buf: Buffer, start: number, length: number): string {
  if (start < 0 || start + length > buf.length) return '';
  return buf.toString('latin1', start, start + length);
}

// ─── WAV ─────────────────────────────────────────────────────────────────────

function probeWav(buf: Buffer): AudioProbeResult {
  let pos = 12;
  let byteRate = 0;
  let audioFormat = 0;
  let dataSize: number | null = null;

  while (pos + 8 <= buf.length) {
    const id = ascii(buf, pos, 4);
    const size = buf.readUInt32LE(pos + 4);
    const dataStart = pos + 8;

    if (id === 'fmt ' && dataStart + 12 <= buf.length) {
      audioFormat = buf.readUInt16LE(dataStart);
      byteRate = buf.readUInt32LE(dataStart + 8);
    } else if (id === 'data') {
      const available = buf.length - dataStart;
      // Streaming writers leave 0 or 0xFFFFFFFF; a truncated file states more
      // than it holds. Either way the bytes present are what plays.
      dataSize = size === 0 || size === 0xffffffff || size > available ? available : size;
      break;
    }

    // Chunks are word-aligned: an odd size carries one pad byte.
    pos = dataStart + size + (size % 2);
  }

  // 1 = PCM, 3 = IEEE float, 6/7 = A-law/µ-law, 0xFFFE = extensible: all have
  // a constant byte rate. Compressed formats (ADPCM, MP3-in-WAV) still state a
  // byte rate, but browsers do not decode them, so they are refused.
  const supported = audioFormat === 1 || audioFormat === 3 || audioFormat === 6 || audioFormat === 7 || audioFormat === 0xfffe;
  if (dataSize === null || byteRate === 0) return result('wav', supported, null);
  return result('wav', supported, (dataSize / byteRate) * 1000);
}

// ─── Ogg ─────────────────────────────────────────────────────────────────────

function probeOgg(buf: Buffer): AudioProbeResult {
  let pos = 0;
  let serial: number | null = null;
  let codec: 'vorbis' | 'opus' | 'other' | null = null;
  let sampleRate = 0;
  let preSkip = 0;
  let lastGranule: bigint | null = null;

  while (pos + 27 <= buf.length) {
    if (ascii(buf, pos, 4) !== 'OggS') {
      const next = buf.indexOf('OggS', pos + 1, 'latin1');
      if (next === -1) break;
      pos = next;
      continue;
    }
    const headerType = buf.readUInt8(pos + 5);
    const granule = buf.readBigInt64LE(pos + 6);
    const pageSerial = buf.readUInt32LE(pos + 14);
    const segmentCount = buf.readUInt8(pos + 26);
    const tableEnd = pos + 27 + segmentCount;
    if (tableEnd > buf.length) break;
    let bodyLength = 0;
    for (let i = pos + 27; i < tableEnd; i++) bodyLength += buf.readUInt8(i);
    const bodyStart = tableEnd;

    const isBos = (headerType & 0x02) !== 0;
    if (serial === null && isBos) {
      serial = pageSerial;
      if (ascii(buf, bodyStart, 7) === '\x01vorbis' && bodyStart + 16 <= buf.length) {
        codec = 'vorbis';
        sampleRate = buf.readUInt32LE(bodyStart + 12);
      } else if (ascii(buf, bodyStart, 8) === 'OpusHead' && bodyStart + 12 <= buf.length) {
        codec = 'opus';
        sampleRate = 48_000;
        preSkip = buf.readUInt16LE(bodyStart + 10);
      } else {
        codec = 'other';
      }
    } else if (isBos && serial !== pageSerial) {
      // A second logical stream (e.g. a video track multiplexed in) makes
      // this something other than a single audio stream.
      codec = 'other';
    }

    if (serial !== null && pageSerial === serial && granule >= 0n) {
      if (lastGranule === null || granule > lastGranule) lastGranule = granule;
    }

    pos = bodyStart + bodyLength;
  }

  const supported = codec === 'vorbis' || codec === 'opus';
  if (!supported || lastGranule === null || sampleRate === 0) return result('ogg', supported, null);
  const samples = Number(lastGranule) - preSkip;
  return result('ogg', true, (Math.max(0, samples) / sampleRate) * 1000);
}

// ─── MP3 ─────────────────────────────────────────────────────────────────────

const BITRATES_KBPS: Record<string, readonly number[]> = {
  '1-1': [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448],
  '1-2': [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
  '1-3': [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  '2-1': [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256],
  '2-2': [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
  '2-3': [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
};

const SAMPLE_RATES: Record<number, readonly number[]> = {
  3: [44_100, 48_000, 32_000], // MPEG-1
  2: [22_050, 24_000, 16_000], // MPEG-2
  0: [11_025, 12_000, 8_000],  // MPEG-2.5
};

interface Mp3Frame {
  length: number;
  samples: number;
  sampleRate: number;
}

/** Parse the 4-byte MPEG audio frame header at `pos`; null when it is not one. */
export function parseMp3FrameHeader(buf: Buffer, pos: number): Mp3Frame | null {
  if (pos + 4 > buf.length) return null;
  const b1 = buf.readUInt8(pos + 1);
  const b2 = buf.readUInt8(pos + 2);
  if (buf.readUInt8(pos) !== 0xff || (b1 & 0xe0) !== 0xe0) return null;
  const versionBits = (b1 >> 3) & 0x03;
  const layerBits = (b1 >> 1) & 0x03;
  if (versionBits === 1 || layerBits === 0) return null;
  const bitrateIndex = b2 >> 4;
  const sampleRateIndex = (b2 >> 2) & 0x03;
  if (bitrateIndex === 0 || bitrateIndex === 15 || sampleRateIndex === 3) return null;
  const padding = (b2 >> 1) & 0x01;

  const layer = 4 - layerBits; // 1, 2 or 3
  const isMpeg1 = versionBits === 3;
  const bitrateKbps = BITRATES_KBPS[`${isMpeg1 ? 1 : 2}-${layer}`]?.[bitrateIndex];
  const sampleRate = SAMPLE_RATES[versionBits]?.[sampleRateIndex];
  if (bitrateKbps === undefined || sampleRate === undefined) return null;
  const bitrate = bitrateKbps * 1000;

  let samples: number;
  let length: number;
  if (layer === 1) {
    samples = 384;
    length = (Math.floor((12 * bitrate) / sampleRate) + padding) * 4;
  } else {
    samples = layer === 3 && !isMpeg1 ? 576 : 1152;
    length = Math.floor(((samples / 8) * bitrate) / sampleRate) + padding;
  }
  if (length < 4) return null;
  return { length, samples, sampleRate };
}

function id3v2Size(buf: Buffer): number {
  if (ascii(buf, 0, 3) !== 'ID3' || buf.length < 10) return 0;
  const size = ((buf.readUInt8(6) & 0x7f) << 21) | ((buf.readUInt8(7) & 0x7f) << 14) | ((buf.readUInt8(8) & 0x7f) << 7) | (buf.readUInt8(9) & 0x7f);
  const hasFooter = (buf.readUInt8(5) & 0x10) !== 0;
  return 10 + size + (hasFooter ? 10 : 0);
}

/** Whether the buffer starts like an MP3: an ID3v2 tag, or two consecutive frame headers. */
function looksLikeMp3(buf: Buffer): boolean {
  if (ascii(buf, 0, 3) === 'ID3') return true;
  const first = parseMp3FrameHeader(buf, 0);
  if (!first) return false;
  return first.length >= buf.length || parseMp3FrameHeader(buf, first.length) !== null;
}

function probeMp3(buf: Buffer): AudioProbeResult {
  let pos = id3v2Size(buf);
  let seconds = 0;
  let frames = 0;
  // Junk between frames is skipped one byte at a time; a file that never
  // produces a frame within this window is not MP3 audio.
  const RESYNC_LIMIT = 64 * 1024;
  let resyncBytes = 0;

  while (pos + 4 <= buf.length) {
    const frame = parseMp3FrameHeader(buf, pos);
    if (frame) {
      // A frame is accepted when the next header follows it or the file ends
      // inside it (the last frame of a slightly truncated file still plays).
      const nextPos = pos + frame.length;
      const confirmed = nextPos >= buf.length - 4
        || parseMp3FrameHeader(buf, nextPos) !== null
        || ascii(buf, nextPos, 3) === 'TAG';
      if (confirmed) {
        seconds += frame.samples / frame.sampleRate;
        frames++;
        pos = nextPos;
        continue;
      }
    }
    if (ascii(buf, pos, 3) === 'TAG' && buf.length - pos <= 128) break;
    pos++;
    resyncBytes++;
    if (frames === 0 && resyncBytes > RESYNC_LIMIT) break;
  }

  if (frames === 0) return result('mp3', false, null);
  return result('mp3', true, seconds * 1000);
}

// ─── WebM (Matroska / EBML) ─────────────────────────────────────────────────

const EBML_HEADER = 0x1a45dfa3;
const ID_SEGMENT = 0x18538067;
const ID_INFO = 0x1549a966;
const ID_TIMECODE_SCALE = 0x2ad7b1;
const ID_DURATION = 0x4489;
const ID_TRACKS = 0x1654ae6b;
const ID_TRACK_ENTRY = 0xae;
const ID_TRACK_TYPE = 0x83;
const ID_CLUSTER = 0x1f43b675;
const ID_CLUSTER_TIMECODE = 0xe7;
const ID_BLOCK_GROUP = 0xa0;
const ID_BLOCK = 0xa1;
const ID_SIMPLE_BLOCK = 0xa3;

/** Master elements whose children are walked in place rather than skipped. */
const DESCEND = new Set([ID_SEGMENT, ID_INFO, ID_TRACKS, ID_TRACK_ENTRY, ID_CLUSTER, ID_BLOCK_GROUP]);

interface Vint {
  value: number;
  length: number;
  /** All value bits set: the element runs to the end of its parent. */
  unknown: boolean;
}

function readVint(buf: Buffer, pos: number, keepMarker: boolean, maxLength: number): Vint | null {
  if (pos >= buf.length) return null;
  const first = buf.readUInt8(pos);
  let length = 1;
  let mask = 0x80;
  while (length <= maxLength && (first & mask) === 0) {
    mask >>= 1;
    length++;
  }
  if (length > maxLength || pos + length > buf.length) return null;
  let value = keepMarker ? first : first & (mask - 1);
  let allOnes = (first & (mask - 1)) === mask - 1;
  for (let i = 1; i < length; i++) {
    const byte = buf.readUInt8(pos + i);
    value = value * 256 + byte;
    if (byte !== 0xff) allOnes = false;
  }
  return { value, length, unknown: !keepMarker && allOnes };
}

function readUint(buf: Buffer, start: number, size: number): number {
  let value = 0;
  for (let i = 0; i < size; i++) value = value * 256 + buf.readUInt8(start + i);
  return value;
}

function probeWebm(buf: Buffer): AudioProbeResult {
  let pos = 0;
  let timecodeScale = 1_000_000; // ns per tick (Matroska default)
  let infoDuration: number | null = null;
  let clusterTimecode = 0;
  let lastBlockTicks: number | null = null;
  let hasAudio = false;
  let hasOther = false;

  while (pos < buf.length) {
    const id = readVint(buf, pos, true, 4);
    if (!id) break;
    const size = readVint(buf, pos + id.length, false, 8);
    if (!size) break;
    const dataStart = pos + id.length + size.length;

    if (DESCEND.has(id.value)) {
      pos = dataStart;
      continue;
    }
    if (size.unknown) break;
    const dataEnd = dataStart + size.value;
    if (dataEnd > buf.length) break;

    switch (id.value) {
      case EBML_HEADER:
        break;
      case ID_TIMECODE_SCALE:
        if (size.value > 0 && size.value <= 8) timecodeScale = readUint(buf, dataStart, size.value);
        break;
      case ID_DURATION:
        if (size.value === 4) infoDuration = buf.readFloatBE(dataStart);
        else if (size.value === 8) infoDuration = buf.readDoubleBE(dataStart);
        break;
      case ID_TRACK_TYPE: {
        const type = readUint(buf, dataStart, Math.min(size.value, 8));
        if (type === 2) hasAudio = true;
        else hasOther = true;
        break;
      }
      case ID_CLUSTER_TIMECODE:
        if (size.value <= 8) clusterTimecode = readUint(buf, dataStart, size.value);
        break;
      case ID_SIMPLE_BLOCK:
      case ID_BLOCK: {
        const track = readVint(buf, dataStart, false, 8);
        if (track && dataStart + track.length + 2 <= dataEnd) {
          const relative = buf.readInt16BE(dataStart + track.length);
          const ticks = clusterTimecode + relative;
          if (lastBlockTicks === null || ticks > lastBlockTicks) lastBlockTicks = ticks;
        }
        break;
      }
      default:
        break;
    }
    pos = dataEnd;
  }

  const supported = hasAudio && !hasOther;
  const msPerTick = timecodeScale / 1_000_000;
  const candidates: number[] = [];
  if (infoDuration !== null && Number.isFinite(infoDuration) && infoDuration > 0) candidates.push(infoDuration * msPerTick);
  if (lastBlockTicks !== null) candidates.push(lastBlockTicks * msPerTick);
  return result('webm', supported, candidates.length > 0 ? Math.max(...candidates) : null);
}

// ─── Entry points ───────────────────────────────────────────────────────────

/** The container the bytes are in, judged from their signature; null for anything else. */
export function detectAudioContainer(buf: Buffer): AudioContainer | null {
  if (ascii(buf, 0, 4) === 'RIFF' && ascii(buf, 8, 4) === 'WAVE') return 'wav';
  if (ascii(buf, 0, 4) === 'OggS') return 'ogg';
  if (buf.length >= 4 && buf.readUInt32BE(0) === EBML_HEADER) return 'webm';
  if (looksLikeMp3(buf)) return 'mp3';
  return null;
}

/** Detect the container and read the duration it states. Null when the bytes are none of the four containers. */
export function probeAudio(buf: Buffer): AudioProbeResult | null {
  switch (detectAudioContainer(buf)) {
    case 'wav': return probeWav(buf);
    case 'ogg': return probeOgg(buf);
    case 'webm': return probeWebm(buf);
    case 'mp3': return probeMp3(buf);
    default: return null;
  }
}

/**
 * The duration the soundboard enforces: the longer of what the bytes state and
 * what ffprobe measured at upload (seconds, or null without ffprobe). Taking
 * the longer one means neither a header that understates nor a probe that
 * failed lets a long file through. Null when neither knows.
 */
export function resolveDurationMs(probedMs: number | null, ffprobeSeconds: number | null | undefined): number | null {
  const candidates: number[] = [];
  if (probedMs !== null && Number.isFinite(probedMs) && probedMs > 0) candidates.push(probedMs);
  if (typeof ffprobeSeconds === 'number' && Number.isFinite(ffprobeSeconds) && ffprobeSeconds > 0) {
    candidates.push(ffprobeSeconds * 1000);
  }
  return candidates.length > 0 ? Math.round(Math.max(...candidates)) : null;
}
