import { describe, it, expect } from 'vitest';
import type { SoundboardSound } from '@backspace/shared';
import { checkSoundFileBasics, checkSoundDuration, defaultSoundName, filterSounds, hasSoundboardRoom } from './soundboardFile';

function sound(id: string, name: string, emoji: string | null = null): SoundboardSound {
  return { id, spaceId: 's', name, emoji, volume: 100, filename: `${id}.ogg`, mimetype: 'audio/ogg', size: 1, durationMs: 1000, createdBy: null, createdAt: 1, updatedAt: 1 };
}

describe('checkSoundFileBasics', () => {
  it('accepts the four containers by extension or type', () => {
    expect(checkSoundFileBasics({ name: 'a.mp3', size: 1000, type: '' })).toBeNull();
    expect(checkSoundFileBasics({ name: 'a.opus', size: 1000, type: '' })).toBeNull();
    expect(checkSoundFileBasics({ name: 'recording', size: 1000, type: 'audio/webm;codecs=opus' })).toBeNull();
    expect(checkSoundFileBasics({ name: 'clip.WAV', size: 1000, type: 'audio/wav' })).toBeNull();
  });

  it('refuses other types and files over 512 KB', () => {
    expect(checkSoundFileBasics({ name: 'a.flac', size: 10, type: 'audio/flac' })).toEqual({ kind: 'wrongType' });
    expect(checkSoundFileBasics({ name: 'a.png', size: 10, type: 'image/png' })).toEqual({ kind: 'wrongType' });
    expect(checkSoundFileBasics({ name: 'a.mp3', size: 512 * 1024 + 1, type: 'audio/mpeg' })).toEqual({ kind: 'tooLarge', maxKb: 512 });
  });
});

describe('checkSoundDuration', () => {
  it('allows five seconds with the encoder slack, refuses more', () => {
    expect(checkSoundDuration(5)).toBeNull();
    expect(checkSoundDuration(5.08)).toBeNull();
    expect(checkSoundDuration(5.2)).toEqual({ kind: 'tooLong', seconds: 5.2, maxSeconds: 5 });
  });

  it('treats a zero or non-finite duration as undecodable', () => {
    expect(checkSoundDuration(0)).toEqual({ kind: 'undecodable' });
    expect(checkSoundDuration(Number.NaN)).toEqual({ kind: 'undecodable' });
  });
});

describe('defaultSoundName', () => {
  it('drops the extension, turns separators into spaces and caps the length', () => {
    expect(defaultSoundName('air_horn-final.mp3')).toBe('air horn final');
    expect(defaultSoundName('.ogg')).toBe('.ogg');
    expect(defaultSoundName(`${'x'.repeat(40)}.wav`)).toHaveLength(32);
  });
});

describe('filterSounds', () => {
  const sounds = [sound('1', 'Air horn', '📯'), sound('2', 'Drum roll', '🥁'), sound('3', 'Sad trombone')];

  it('matches names case-insensitively and emojis, keeping order', () => {
    expect(filterSounds(sounds, 'HORN').map((s) => s.id)).toEqual(['1']);
    expect(filterSounds(sounds, 'r').map((s) => s.id)).toEqual(['1', '2', '3']);
    expect(filterSounds(sounds, '🥁').map((s) => s.id)).toEqual(['2']);
  });

  it('keeps everything for an empty query', () => {
    expect(filterSounds(sounds, '   ')).toHaveLength(3);
  });
});

describe('hasSoundboardRoom', () => {
  it('stops at 48', () => {
    expect(hasSoundboardRoom(47)).toBe(true);
    expect(hasSoundboardRoom(48)).toBe(false);
  });
});
