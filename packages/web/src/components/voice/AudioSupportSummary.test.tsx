import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { AudioSupportSummary } from './ScreenShareSetup';
import { screenShareAudioSupport } from '../../utils/screenShareAudioSupport';

vi.mock('../../audio/AudioManager', () => ({
  AudioManager: { getInstance: () => ({}) },
}));


describe('AudioSupportSummary on an 8-channel output', () => {
  it('a browser: the tab carries sound, the whole screen only on a stereo output, the window only in the app', () => {
    const support = screenShareAudioSupport({
      desktop: false, browserCapturesAudio: true, nativeHelper: false, outputChannels: 8, loopbackRefused: false,
    });
    render(<AudioSupportSummary support={support} />);
    const rows = screen.getAllByRole('listitem').map((li) => li.textContent);
    expect(rows).toEqual([
      'Tabwith sound',
      'Whole screenonly with a stereo output (yours has 8 channels)',
      'Windowonly in the desktop app',
    ]);
  });
});
