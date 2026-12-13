/**
 * The desktop app's own Windows system-audio capture, as a MediaStreamTrack.
 *
 * Chromium's loopback (what `audio: 'loopback'` gives a desktop share) is
 * refused by a surround default output: WASAPI rejects its 2-channel request
 * with 0x88890008 and getDisplayMedia fails, picture included (see
 * systemAudioLoopback.ts). Desktop builds that carry the native helper capture
 * the same endpoint with the audio engine's downmix instead and stream the PCM
 * here, where an AudioWorklet plays it into a MediaStreamAudioDestinationNode.
 * The resulting track is published exactly like a loopback track.
 *
 * Stopping the track stops the helper. A track ended by the helper (the device
 * vanished for good) fires `ended`, like a capture track would.
 */
// A file of its own, never a data: URL: worklet modules fall under script-src 'self'.
import workletUrl from '../audio/nativeSystemAudioWorklet.js?url&no-inline';
import { getElectronAPI } from '../platform/platform';

/** How often a track stopped behind our back (a prototype `stop` call) is noticed. */
const ORPHAN_CHECK_MS = 2_000;

/** Active native helper capture id for each live MediaStreamTrack created here. */
const trackCaptureIds = new WeakMap<MediaStreamTrack, number>();

/** Returns the active native capture id backing `track`, or null if none. */
export function getNativeSystemAudioCaptureId(track: MediaStreamTrack | null | undefined): number | null {
  if (!track || track.readyState !== 'live') return null;
  return trackCaptureIds.get(track) ?? null;
}

/** Whether this desktop build can modulate local Windows session volume on a native capture. */
export function nativeSystemAudioLocalGainSupported(): boolean {
  const api = getElectronAPI();
  return nativeSystemAudioSupported() && typeof api?.setNativeSystemAudioLocalGain === 'function';
}

/**
 * Sets the sharer's local Windows audio session scale (0..1) for a live native
 * capture track. Returns true when forwarded to the desktop helper.
 */
export function setNativeSystemAudioLocalGain(
  track: MediaStreamTrack | null | undefined,
  gain: number,
): boolean {
  const id = getNativeSystemAudioCaptureId(track);
  if (id === null || !Number.isFinite(gain)) return false;
  const fn = getElectronAPI()?.setNativeSystemAudioLocalGain;
  if (typeof fn !== 'function') return false;
  fn(id, Math.max(0, Math.min(1, gain)));
  return true;
}

/** Whether this desktop build can capture system audio natively. */
export function nativeSystemAudioSupported(): boolean {
  const api = getElectronAPI();
  return api?.supportsNativeSystemAudio === true
    && typeof api.startNativeSystemAudio === 'function'
    && typeof api.stopNativeSystemAudio === 'function'
    && typeof api.onNativeSystemAudioData === 'function'
    && typeof AudioWorkletNode !== 'undefined';
}

/**
 * Starts the native capture and returns its live audio track. Rejects with a
 * NotReadableError when the helper cannot open the output, so callers can treat
 * it like a loopback that would not start.
 */
export async function captureNativeSystemAudio(options?: { sourceId?: string | null }): Promise<MediaStreamTrack> {
  const api = getElectronAPI();
  if (!api || !nativeSystemAudioSupported() || !api.startNativeSystemAudio || !api.stopNativeSystemAudio || !api.onNativeSystemAudioData) {
    throw new DOMException('Native system audio is not available', 'NotSupportedError');
  }

  const ctx = new AudioContext({ sampleRate: 48_000, latencyHint: 'interactive' });
  let captureId: number | null = null;
  let activeTrack: MediaStreamTrack | null = null;
  let unsubscribeData: (() => void) | null = null;
  let unsubscribeEnded: (() => void) | null = null;
  let orphanTimer: ReturnType<typeof setInterval> | null = null;
  let torn = false;

  const teardown = (): void => {
    if (torn) return;
    torn = true;
    if (activeTrack) {
      trackCaptureIds.delete(activeTrack);
      activeTrack = null;
    }
    if (captureId !== null) {
      api.setNativeSystemAudioLocalGain?.(captureId, 1);
      api.stopNativeSystemAudio?.(captureId);
    }
    unsubscribeData?.();
    unsubscribeEnded?.();
    if (orphanTimer !== null) clearInterval(orphanTimer);
    void ctx.close().catch(() => undefined);
  };

  try {
    await ctx.audioWorklet.addModule(workletUrl);
    const node = new AudioWorkletNode(ctx, 'native-system-audio', {
      numberOfInputs: 0,
      numberOfOutputs: 1,
      outputChannelCount: [2],
    });
    const destination = ctx.createMediaStreamDestination();
    destination.channelCount = 2;
    node.connect(destination);
    if (ctx.state === 'suspended') await ctx.resume();

    unsubscribeData = api.onNativeSystemAudioData((id, pcm) => {
      if (id !== captureId) return;
      // Copied into a buffer of its own: the IPC view may sit at any offset
      // inside a shared one, and the worklet takes ownership by transfer.
      const copy = pcm.slice().buffer;
      node.port.postMessage(copy, [copy]);
    });

    const result = options?.sourceId
      ? await api.startNativeSystemAudio({ sourceId: options.sourceId })
      : await api.startNativeSystemAudio();
    if (!result.ok) {
      throw new DOMException(`Native system audio could not start (${result.reason}${result.detail ? `: ${result.detail}` : ''})`, 'NotReadableError');
    }
    if (result.sampleRate !== ctx.sampleRate) {
      api.stopNativeSystemAudio(result.id);
      throw new DOMException(`Native system audio runs at ${result.sampleRate} Hz, the context at ${ctx.sampleRate} Hz`, 'NotReadableError');
    }
    captureId = result.id;
    console.log(`[NativeSystemAudio] Capture #${result.id} started (mode=${result.isolationMode ?? 'global'}, mix=${result.mixChannels ?? '?'}ch)`);

    const track = destination.stream.getAudioTracks()[0];
    if (!track) throw new DOMException('The audio graph produced no track', 'NotReadableError');
    track.contentHint = 'music';
    activeTrack = track;
    trackCaptureIds.set(track, captureId);

    const stopTrack = track.stop.bind(track);
    track.stop = () => {
      stopTrack();
      teardown();
    };
    unsubscribeEnded = api.onNativeSystemAudioEnded?.((id, info) => {
      if (id !== captureId) return;
      console.warn(`[NativeSystemAudio] Capture #${id} ended (code ${info.code ?? 'none'}): ${info.detail ?? 'no detail'}`);
      captureId = null;
      teardown();
      stopTrack();
      track.dispatchEvent(new Event('ended'));
    }) ?? null;
    orphanTimer = setInterval(() => {
      if (track.readyState === 'ended') teardown();
    }, ORPHAN_CHECK_MS);
    return track;
  } catch (err) {
    teardown();
    throw err;
  }
}
