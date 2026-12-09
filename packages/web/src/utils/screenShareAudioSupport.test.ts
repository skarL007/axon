import { describe, expect, it } from 'vitest';
import { screenShareAudioSupport, type ScreenShareAudioFacts } from './screenShareAudioSupport';

const base: ScreenShareAudioFacts = {
  desktop: false,
  browserCapturesAudio: true,
  nativeHelper: false,
  outputChannels: 2,
  loopbackRefused: false,
};

describe('screenShareAudioSupport', () => {
  it('a Chromium-family browser on a stereo output: tab and screen with sound, window only in the app', () => {
    expect(screenShareAudioSupport(base)).toEqual({ tab: 'yes', screen: 'yes', window: 'desktopOnly', noneAtAll: false, surroundChannels: null });
  });

  it('a surround output limits the screen to stereo and keeps the tab', () => {
    const support = screenShareAudioSupport({ ...base, outputChannels: 8 });
    expect(support).toMatchObject({ tab: 'yes', screen: 'stereoOnly', surroundChannels: 8 });
  });

  it('a loopback that failed at run time counts like a surround output', () => {
    expect(screenShareAudioSupport({ ...base, loopbackRefused: true })).toMatchObject({ screen: 'stereoOnly', surroundChannels: null });
  });

  it('a browser that captures no display audio says so, by capability', () => {
    expect(screenShareAudioSupport({ ...base, browserCapturesAudio: false })).toEqual({
      tab: 'no', screen: 'no', window: 'desktopOnly', noneAtAll: true, surroundChannels: null,
    });
  });

  it('the desktop app with the native helper carries screen and window on 6 or 8 channels', () => {
    for (const outputChannels of [2, 6, 8]) {
      expect(screenShareAudioSupport({ ...base, desktop: true, nativeHelper: true, outputChannels }))
        .toEqual({ tab: null, screen: 'yes', window: 'yes', noneAtAll: false, surroundChannels: null });
    }
  });

  it('a desktop build without the helper is stereo-only on a surround output', () => {
    expect(screenShareAudioSupport({ ...base, desktop: true, outputChannels: 6 }))
      .toMatchObject({ screen: 'stereoOnly', window: 'stereoOnly', surroundChannels: 6 });
  });
});
