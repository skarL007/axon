/* global AudioWorkletProcessor, registerProcessor */
// Plays the desktop app's native system-audio capture into a Web Audio graph
// (see utils/nativeSystemAudio.ts). The main thread posts ArrayBuffers of
// interleaved stereo float32 at the context's rate; this ring buffer smooths
// the IPC jitter and pins the latency.
//
// The capture runs on the output device's clock and the context on its own, so
// the two drift apart slowly. Too much backlog is dropped down to the target
// instead of growing without bound; an empty buffer plays silence and waits for
// a short refill before resuming, which is also what happens whenever nothing
// on the PC is playing (the Windows loopback then delivers no packets at all).

const CAPACITY_SECONDS = 1;
const PRIME_SECONDS = 0.03;
const TARGET_SECONDS = 0.05;
const MAX_SECONDS = 0.2;

class NativeSystemAudioProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    // `sampleRate` is a global of the AudioWorkletGlobalScope.
    // eslint-disable-next-line no-undef
    const rate = sampleRate;
    this.capacity = Math.round(rate * CAPACITY_SECONDS);
    this.prime = Math.round(rate * PRIME_SECONDS);
    this.target = Math.round(rate * TARGET_SECONDS);
    this.max = Math.round(rate * MAX_SECONDS);
    this.left = new Float32Array(this.capacity);
    this.right = new Float32Array(this.capacity);
    this.readAt = 0;
    this.size = 0;
    this.playing = false;
    this.port.onmessage = (event) => {
      if (event.data instanceof ArrayBuffer) this.push(new Float32Array(event.data));
    };
  }

  push(samples) {
    const frames = samples.length >> 1;
    for (let i = 0; i < frames; i++) {
      if (this.size === this.capacity) {
        this.readAt = (this.readAt + 1) % this.capacity;
        this.size--;
      }
      const writeAt = (this.readAt + this.size) % this.capacity;
      this.left[writeAt] = samples[i * 2];
      this.right[writeAt] = samples[i * 2 + 1];
      this.size++;
    }
    if (this.size > this.max) {
      const drop = this.size - this.target;
      this.readAt = (this.readAt + drop) % this.capacity;
      this.size = this.target;
    }
  }

  process(_inputs, outputs) {
    const output = outputs[0];
    const left = output[0];
    const right = output[1] || output[0];
    if (!left) return true;
    if (!this.playing && this.size >= this.prime) this.playing = true;
    if (!this.playing) {
      left.fill(0);
      right.fill(0);
      return true;
    }
    for (let i = 0; i < left.length; i++) {
      if (this.size === 0) {
        left[i] = 0;
        right[i] = 0;
        this.playing = false;
        continue;
      }
      left[i] = this.left[this.readAt];
      right[i] = this.right[this.readAt];
      this.readAt = (this.readAt + 1) % this.capacity;
      this.size--;
    }
    return true;
  }
}

registerProcessor('native-system-audio', NativeSystemAudioProcessor);
