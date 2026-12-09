/**
 * Whether a browser's system-audio loopback can work with the Windows default output.
 *
 * Chromium records system audio by opening the loopback of the default output
 * for 2 channels, without AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM
 * (media/audio/win/audio_low_latency_input_win.cc). Windows accepts that only
 * when the output itself mixes in stereo. A 5.1 or 7.1 output (a Logitech G933
 * reports 8 channels) gets AUDCLNT_E_UNSUPPORTED_FORMAT (0x88890008), and
 * getDisplayMedia rejects the whole capture, picture included, with
 * NotReadableError. No constraint changes the requested format, and the
 * format-agnostic process loopback is Windows 11 only and never used for
 * plain System Audio. A page can still read the output's channel count: an
 * AudioContext's destination reports it without a user gesture and without
 * starting playback.
 */

interface ChannelProbeContext {
  readonly destination: { readonly maxChannelCount: number };
  close(): Promise<void>;
}

type ChannelProbeContextCtor = new () => ChannelProbeContext;

function isWindowsBrowser(): boolean {
  if (typeof navigator === 'undefined') return false;
  const hinted = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform;
  if (hinted) return hinted === 'Windows';
  return navigator.userAgent.includes('Windows');
}

/**
 * Channel count of the Windows default output as Chromium mixes it, or null
 * off Windows, where loopback has no such constraint, and wherever the count
 * cannot be read.
 */
export function windowsDefaultOutputChannels(): number | null {
  if (typeof window === 'undefined' || !isWindowsBrowser()) return null;
  const Ctor = (window as unknown as { AudioContext?: ChannelProbeContextCtor }).AudioContext;
  if (!Ctor) return null;
  try {
    const ctx = new Ctor();
    const channels = ctx.destination.maxChannelCount;
    void ctx.close().catch(() => undefined);
    return Number.isInteger(channels) && channels > 0 ? channels : null;
  } catch {
    return null;
  }
}

/** Windows refuses Chromium's 2-channel loopback on any output that is not stereo. */
export function outputRefusesLoopback(channels: number): boolean {
  return channels !== 2;
}

/**
 * What a browser share does when the system loopback cannot be recorded (a
 * surround Windows output, or a loopback that failed at run time). The user
 * picks, because both ways cost something:
 *   - 'screen': the picker opens with no preference and asks for no audio, so
 *     a whole screen or a window can be shared, without sound.
 *   - 'tab': the picker opens on the Tab pane and a tab's own audio goes along.
 */
export type RefusedLoopbackChoice = 'screen' | 'tab';

/** Kept as the default so users who never chose keep the behaviour they had. */
export const DEFAULT_REFUSED_LOOPBACK_CHOICE: RefusedLoopbackChoice = 'tab';

/**
 * Whether this browser's getDisplayMedia can return audio at all, read from
 * capability rather than from the user agent. The Screen Capture constraints
 * `suppressLocalAudioPlayback` and `displaySurface` are listed by
 * `getSupportedConstraints()` where the browser implements display audio
 * capture (the Chromium family) and are absent elsewhere. Returns true when
 * the browser cannot be asked, so an unknown answer never disables a working
 * control; only a positive "not listed" does.
 */
export function browserCanCaptureDisplayAudio(): boolean {
  if (typeof navigator === 'undefined') return true;
  const devices = navigator.mediaDevices;
  if (!devices || typeof devices.getSupportedConstraints !== 'function') return true;
  try {
    const supported = devices.getSupportedConstraints() as Record<string, unknown>;
    return supported.suppressLocalAudioPlayback === true;
  } catch {
    return true;
  }
}
