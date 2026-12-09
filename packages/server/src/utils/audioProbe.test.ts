import { describe, it, expect } from 'vitest';
import { detectAudioContainer, probeAudio, resolveDurationMs, parseMp3FrameHeader } from './audioProbe.js';
import { buildWav, buildMp3, mp3DurationMs, buildOggOpus, buildOggVorbis, buildOggTheora, buildWebm } from './audioFixtures.js';

describe('detectAudioContainer', () => {
  it('names each accepted container from its signature', () => {
    expect(detectAudioContainer(buildWav(1))).toBe('wav');
    expect(detectAudioContainer(buildMp3(10))).toBe('mp3');
    expect(detectAudioContainer(buildMp3(10, true))).toBe('mp3');
    expect(detectAudioContainer(buildOggOpus(1))).toBe('ogg');
    expect(detectAudioContainer(buildWebm({ clusters: [{ timecode: 0, blocks: [0] }] }))).toBe('webm');
  });

  it('refuses bytes that are none of them, whatever the file was called', () => {
    expect(detectAudioContainer(Buffer.from('%PDF-1.7 not audio at all'))).toBeNull();
    expect(detectAudioContainer(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBeNull();
    expect(detectAudioContainer(Buffer.from('fLaC\0\0\0\x22', 'latin1'))).toBeNull();
    expect(probeAudio(Buffer.alloc(0))).toBeNull();
  });
});

describe('probeAudio durations', () => {
  it('WAV: data size over byte rate', () => {
    expect(probeAudio(buildWav(2.5))).toMatchObject({ container: 'wav', mimetype: 'audio/wav', extension: '.wav', supported: true, durationMs: 2500 });
    expect(probeAudio(buildWav(6))?.durationMs).toBe(6000);
  });

  it('WAV: a compressed format code is unsupported', () => {
    expect(probeAudio(buildWav(1, 8000, 2))?.supported).toBe(false);
  });

  it('WAV: a streaming header (data size 0) uses the bytes present', () => {
    const buf = buildWav(1.5);
    buf.writeUInt32LE(0, 40);
    expect(probeAudio(buf)?.durationMs).toBe(1500);
  });

  it('MP3: sums every frame, with or without an ID3v2 tag', () => {
    expect(probeAudio(buildMp3(100))).toMatchObject({ container: 'mp3', extension: '.mp3', supported: true, durationMs: mp3DurationMs(100) });
    expect(probeAudio(buildMp3(250, true))?.durationMs).toBe(mp3DurationMs(250));
  });

  it('MP3: frame header parsing rejects reserved fields', () => {
    const frame = buildMp3(1);
    expect(parseMp3FrameHeader(frame, 0)).toEqual({ length: 417, samples: 1152, sampleRate: 44_100 });
    const badRate = Buffer.from(frame);
    badRate[2] = 0x9c; // sample-rate index 3 (reserved)
    expect(parseMp3FrameHeader(badRate, 0)).toBeNull();
  });

  it('Ogg Opus: last granule minus pre-skip at 48 kHz', () => {
    expect(probeAudio(buildOggOpus(3))).toMatchObject({ container: 'ogg', mimetype: 'audio/ogg', supported: true, durationMs: 3000 });
  });

  it('Ogg Vorbis: last granule at the identification header sample rate', () => {
    expect(probeAudio(buildOggVorbis(4.2))?.durationMs).toBe(4200);
  });

  it('Ogg Theora (video) is unsupported', () => {
    expect(probeAudio(buildOggTheora())).toMatchObject({ container: 'ogg', supported: false, durationMs: null });
  });

  it('WebM without a Duration element (MediaRecorder): the last block timestamp', () => {
    const buf = buildWebm({ clusters: [{ timecode: 0, blocks: [0, 20, 40] }, { timecode: 3000, blocks: [0, 500] }] });
    expect(probeAudio(buf)).toMatchObject({ container: 'webm', mimetype: 'audio/webm', supported: true, durationMs: 3500 });
  });

  it('WebM: the larger of Info Duration and the last block', () => {
    const buf = buildWebm({ durationMs: 4200, clusters: [{ timecode: 0, blocks: [0, 1000] }] });
    expect(probeAudio(buf)?.durationMs).toBe(4200);
    const understated = buildWebm({ durationMs: 1000, clusters: [{ timecode: 6000, blocks: [0] }] });
    expect(probeAudio(understated)?.durationMs).toBe(6000);
  });

  it('WebM with a video track is unsupported', () => {
    const buf = buildWebm({ trackTypes: [1, 2], clusters: [{ timecode: 0, blocks: [0] }] });
    expect(probeAudio(buf)?.supported).toBe(false);
  });
});

describe('resolveDurationMs', () => {
  it('takes the longer of the byte probe and ffprobe', () => {
    expect(resolveDurationMs(3000, 4.5)).toBe(4500);
    expect(resolveDurationMs(6000, 2)).toBe(6000);
  });

  it('uses whichever one is known', () => {
    expect(resolveDurationMs(null, 2.25)).toBe(2250);
    expect(resolveDurationMs(1800, null)).toBe(1800);
    expect(resolveDurationMs(1800, undefined)).toBe(1800);
  });

  it('is null when neither knows', () => {
    expect(resolveDurationMs(null, null)).toBeNull();
    expect(resolveDurationMs(0, Number.NaN)).toBeNull();
  });
});
