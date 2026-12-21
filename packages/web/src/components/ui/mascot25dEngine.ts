/**
 * Shared WebGL & animation helpers for the Axo Blender 3D mascot (`axoBlender.ts`
 * and `Mascot.tsx`): WebGL context/program setup, ephemeral click/ring GPU FX
 * overlay, blink envelope curve, and pose parameter types.
 */

export type Live25DState = 'idle' | 'sleeping' | 'excited' | 'lonely';
export type Live25DMood = 'idle' | 'watching' | 'privacy' | 'success' | 'loading';
export type Live25DIdleAction =
  | 'none'
  | 'curious_peek'
  | 'gill_shimmer'
  | 'cozy_stretch'
  | 'playful_hop'
  | 'double_blink_smile'
  | 'doze_nod';

export interface Live25DPoseParams {
  t: number;
  dt: number;
  posX: number;
  posY: number;
  velX: number;
  velY: number;
  hoverEnergy: number;
  petEnergy: number;
  blink: number;
  waveProgress: number; // -1 when inactive, 0..1 while waving
  privacyBlend: number; // 0..1 smooth privacy transition
  curiousEnergy: number; // 0..1 gentle autonomous idle curiosity
  state: Live25DState;
  mood: Live25DMood;
  loadingProgress?: number; // 0..1 when mood === 'loading'
  idleAction?: Live25DIdleAction;
  idleActionProgress?: number; // 0..1
  clickCombo?: number; // 0..1 double/rapid click celebration energy
  keystrokeImpulse?: number; // 0..1 attentive micro-nod on typing
  alertImpulse?: number; // 0..1 crisp wake/error reaction
  accentTint?: [number, number, number] | null;
}

export interface SparkParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  color: [number, number, number];
  age: number;
  life: number;
}

export interface RingPulse {
  age: number;
  life: number;
  color: [number, number, number];
}

const FX_VERTEX_SHADER = `
attribute vec2 aPos;
attribute vec4 aColor;
uniform float uPointScale;
varying vec4 vColor;

void main() {
  vColor = aColor;
  gl_Position = vec4(aPos * 2.0 - 1.0, 0.0, 1.0);
  gl_PointSize = aColor.a * uPointScale;
}
`;

const FX_FRAGMENT_SHADER = `
precision mediump float;
varying vec4 vColor;

void main() {
  vec2 c = gl_PointCoord - vec2(0.5);
  float r = length(c) * 2.0;
  float glow = exp(-r * r * 3.4) * smoothstep(1.0, 0.25, r);
  float alpha = vColor.a * glow;
  if (alpha < 0.004) discard;
  gl_FragColor = vec4(vColor.rgb * alpha, alpha);
}
`;

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

/** Asymmetric Pixar blink envelope: crisp snap close -> brief velvet hold -> cushioned reopen. */
export function evaluatePixarBlinkEnvelope(progress: number): number {
  const p = clamp(progress, 0, 1);
  if (p <= 0 || p >= 1) return 0;
  if (p < 0.34) {
    return Math.pow(Math.sin(0.5 * Math.PI * (p / 0.34)), 1.4);
  }
  if (p <= 0.52) {
    return 1.0;
  }
  const t = (p - 0.52) / 0.48;
  return Math.pow(0.5 + 0.5 * Math.cos(Math.PI * t), 1.2);
}

function compileShader(gl: WebGLRenderingContext, type: number, src: string): WebGLShader {
  const sh = gl.createShader(type);
  if (!sh) throw new Error('Unable to create WebGL shader');
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh) ?? 'Unknown compile error';
    gl.deleteShader(sh);
    throw new Error(`WebGL shader error: ${log}`);
  }
  return sh;
}

export function linkProgram(gl: WebGLRenderingContext, vsSrc: string, fsSrc: string): WebGLProgram {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc);
  const prog = gl.createProgram();
  if (!prog) throw new Error('Unable to create WebGL program');
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(prog) ?? 'Unknown link error';
    gl.deleteProgram(prog);
    throw new Error(`WebGL program link error: ${log}`);
  }
  return prog;
}

export class AxoEffects {
  private fxProg: WebGLProgram;
  private fxBuffer: WebGLBuffer;
  private fxScratch = new Float32Array(64 * 6);
  private fxAttrPos: number;
  private fxAttrColor: number;
  private fxUnifPointScale: WebGLUniformLocation | null;

  constructor(private gl: WebGLRenderingContext) {
    this.fxProg = linkProgram(gl, FX_VERTEX_SHADER, FX_FRAGMENT_SHADER);
    const fxBuf = gl.createBuffer();
    if (!fxBuf) throw new Error('Unable to create FX buffer');
    this.fxBuffer = fxBuf;
    this.fxAttrPos = gl.getAttribLocation(this.fxProg, 'aPos');
    this.fxAttrColor = gl.getAttribLocation(this.fxProg, 'aColor');
    this.fxUnifPointScale = gl.getUniformLocation(this.fxProg, 'uPointScale');
  }

  render(canvasWidth: number, sparks: SparkParticle[], rings: RingPulse[]) {
    const gl = this.gl;
    // Optional ephemeral click sparkles / soft ring points pass (0 work when empty)
    if (sparks.length > 0 || rings.length > 0) {
      let ptCount = 0;
      const writePoint = (nx: number, ny: number, r: number, g: number, b: number, a: number) => {
        if (ptCount >= 64) return;
        const base = ptCount * 6;
        this.fxScratch[base] = nx;
        this.fxScratch[base + 1] = 1 - ny;
        this.fxScratch[base + 2] = r;
        this.fxScratch[base + 3] = g;
        this.fxScratch[base + 4] = b;
        this.fxScratch[base + 5] = a;
        ptCount += 1;
      };

      for (let i = 0; i < sparks.length; i++) {
        const sp = sparks[i]!;
        const p = sp.age / sp.life;
        const alpha = clamp(Math.sin(p * Math.PI) * 0.92, 0, 1);
        writePoint(sp.x, sp.y, sp.color[0], sp.color[1], sp.color[2], alpha);
      }

      for (let i = 0; i < rings.length; i++) {
        const ring = rings[i]!;
        if (ring.age < 0) continue;
        const p = ring.age / ring.life;
        const eased = 1 - Math.pow(1 - p, 3);
        const radNorm = 0.17 + eased * 0.26;
        const ptsInRing = 20;
        const ringAlpha = clamp((1 - p) * 0.48, 0, 1);
        for (let k = 0; k < ptsInRing; k++) {
          const a = (k / ptsInRing) * Math.PI * 2;
          writePoint(
            0.5 + Math.cos(a) * radNorm,
            0.5 + Math.sin(a) * radNorm,
            ring.color[0],
            ring.color[1],
            ring.color[2],
            ringAlpha,
          );
        }
      }

      if (ptCount > 0) {
        gl.useProgram(this.fxProg);
        gl.blendFunc(gl.ONE, gl.ONE);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.fxBuffer);
        gl.bufferData(gl.ARRAY_BUFFER, this.fxScratch.subarray(0, ptCount * 6), gl.DYNAMIC_DRAW);
        if (this.fxAttrPos >= 0) {
          gl.enableVertexAttribArray(this.fxAttrPos);
          gl.vertexAttribPointer(this.fxAttrPos, 2, gl.FLOAT, false, 24, 0);
        }
        if (this.fxAttrColor >= 0) {
          gl.enableVertexAttribArray(this.fxAttrColor);
          gl.vertexAttribPointer(this.fxAttrColor, 4, gl.FLOAT, false, 24, 8);
        }
        gl.uniform1f(this.fxUnifPointScale, (canvasWidth / 512) * 14.0);
        gl.drawArrays(gl.POINTS, 0, ptCount);
        if (this.fxAttrPos >= 0) gl.disableVertexAttribArray(this.fxAttrPos);
        if (this.fxAttrColor >= 0) gl.disableVertexAttribArray(this.fxAttrColor);
      }
    }
  }

  dispose() {
    this.gl.deleteBuffer(this.fxBuffer);
    this.gl.deleteProgram(this.fxProg);
  }
}

export function createWebGLContext(canvas: HTMLCanvasElement): WebGLRenderingContext | null {
  const opts: WebGLContextAttributes = {
    alpha: true,
    premultipliedAlpha: true,
    antialias: true,
    powerPreference: 'high-performance',
    preserveDrawingBuffer: false,
  };
  try {
    return (
      (canvas.getContext('webgl2', opts) as WebGLRenderingContext | null) ??
      (canvas.getContext('webgl', opts) as WebGLRenderingContext | null) ??
      (canvas.getContext('experimental-webgl', opts) as WebGLRenderingContext | null)
    );
  } catch {
    return null;
  }
}
