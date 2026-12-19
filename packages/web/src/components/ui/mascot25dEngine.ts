/**
 * Axo Live25D — Dependency-free WebGL1/WebGL2 Real-Time 34-Bone Skeletal Mesh Engine.
 *
 * Drives the original 1024x1024 Pixar v5.1 artwork, harmonic velvet eyelids, continuous
 * eye-cavity iris gaze, 4 radial/limb Shape Keys, and 34-bone hierarchy live at native
 * monitor refresh rates (60–144+ fps) with zero flipbook stepping and zero DOM nodes per tick.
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

export interface Live25DBoneDef {
  name: string;
  parent: number;
  head: [number, number, number];
  tail: [number, number, number];
}

export interface Live25DEyeLandmark {
  u: number;
  v: number;
  ru: number;
  rv: number;
}

export interface Live25DSection {
  byteOffset: number;
  byteLength: number;
}

export interface Live25DRigManifest {
  version: number;
  engine: string;
  assetHash?: string;
  meshByteLength?: number;
  gridSubdivisions: number;
  vertexCount: number;
  indexCount: number;
  triangleCount: number;
  sections: {
    pos: Live25DSection;
    normal: Live25DSection;
    uv: Live25DSection;
    boneIdx: Live25DSection;
    boneWeight: Live25DSection;
    morphDelta: Live25DSection;
    morphSlot: Live25DSection;
    indices: Live25DSection;
  };
  bones: Live25DBoneDef[];
  landmarks: {
    eyeL: Live25DEyeLandmark;
    eyeR: Live25DEyeLandmark;
    blushL: Live25DEyeLandmark;
    blushR: Live25DEyeLandmark;
    chestCore: [number, number];
  };
  textures: {
    albedo: string;
    eyelids: string;
    iris: string;
    emission: string;
    cavity: string;
  };
  meshFile: string;
}

export interface Live25DDecodedAssets {
  manifest: Live25DRigManifest;
  meshBuffer: ArrayBuffer;
  textures: {
    albedo: HTMLImageElement;
    eyelids: HTMLImageElement;
    iris: HTMLImageElement;
    emission: HTMLImageElement;
    cavity: HTMLImageElement;
  };
}

export interface Live25DBonePose {
  locX?: number;
  locY?: number;
  locZ?: number;
  rx: number;
  ry: number;
  rz: number;
  sx?: number;
  sy?: number;
  sz?: number;
}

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

export interface Live25DEvaluatedFrame {
  bonePoses: Live25DBonePose[];
  morphWeights: [number, number, number, number]; // smile, handL, handR, toes
  gaze: [number, number];
  blink: number;
  happy: number;
  blush: number;
  wavePhase: number;
  pulseBase: number;
  pulseAmp: number;
  bioTint: [number, number, number];
  camOffset: [number, number, number];
  camEuler: [number, number];
  // Exposed for unit invariant tests
  stats: {
    upperArmLZDeg: number;
    forearmLZDeg: number;
  };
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

const LIVE25D_BASE_URL = '/mascot/live25d';
const LIVE25D_CACHE_QUERY = '?v=13';
const DEG2RAD = Math.PI / 180;

// WebGL1/WebGL2 shared shader helpers
function createVertexShader(landmarks: Live25DRigManifest['landmarks']): string {
  void landmarks;
  return `
attribute vec3 aPos;
attribute vec3 aNormal;
attribute vec2 aUv;
attribute vec4 aBoneIdx;
attribute vec4 aBoneWeight;
attribute vec3 aMorphDelta;
attribute float aMorphSlot;

uniform mat4 uViewProj;
uniform vec4 uBoneRows[102]; // 34 bones * 3 rows (affine 3x4)
uniform vec4 uMorphWeights;  // (smile, handL, handR, toes)

varying vec2 vUv;
varying vec3 vNormal;

vec3 transformByBone(int bIdx, vec3 p, float isVec) {
  int base = bIdx * 3;
  vec4 r0 = uBoneRows[base];
  vec4 r1 = uBoneRows[base + 1];
  vec4 r2 = uBoneRows[base + 2];
  return vec3(
    dot(r0.xyz, p) + r0.w * isVec,
    dot(r1.xyz, p) + r1.w * isVec,
    dot(r2.xyz, p) + r2.w * isVec
  );
}

void main() {
  float mW = 0.0;
  if (aMorphSlot > 0.5 && aMorphSlot < 1.5) mW = uMorphWeights.x;
  else if (aMorphSlot >= 1.5 && aMorphSlot < 2.5) mW = uMorphWeights.y;
  else if (aMorphSlot >= 2.5 && aMorphSlot < 3.5) mW = uMorphWeights.z;
  else if (aMorphSlot >= 3.5) mW = uMorphWeights.w;

  vec3 localPos = aPos + aMorphDelta * mW;
  vec3 localNorm = aNormal;

  int b0 = int(aBoneIdx.x + 0.5);
  int b1 = int(aBoneIdx.y + 0.5);
  int b2 = int(aBoneIdx.z + 0.5);
  int b3 = int(aBoneIdx.w + 0.5);

  float w0 = aBoneWeight.x;
  float w1 = aBoneWeight.y;
  float w2 = aBoneWeight.z;
  float w3 = aBoneWeight.w;

  vec3 skinnedPos =
    transformByBone(b0, localPos, 1.0) * w0 +
    transformByBone(b1, localPos, 1.0) * w1 +
    transformByBone(b2, localPos, 1.0) * w2 +
    transformByBone(b3, localPos, 1.0) * w3;

  vec3 skinnedNorm =
    transformByBone(b0, localNorm, 0.0) * w0 +
    transformByBone(b1, localNorm, 0.0) * w1 +
    transformByBone(b2, localNorm, 0.0) * w2 +
    transformByBone(b3, localNorm, 0.0) * w3;

  vUv = aUv;
  vNormal = normalize(skinnedNorm);
  gl_Position = uViewProj * vec4(skinnedPos, 1.0);
}
`;
}

function createFragmentShader(lm: Live25DRigManifest['landmarks']): string {
  const f = (n: number) => n.toFixed(6);
  return `
precision highp float;

varying vec2 vUv;
varying vec3 vNormal;

uniform sampler2D uTexAlbedo;
uniform sampler2D uTexEyelids;
uniform sampler2D uTexIris;
uniform sampler2D uTexEmission;
uniform sampler2D uTexCavity;

uniform vec2 uGaze;
uniform float uBlink;
uniform float uHappy;
uniform float uBlush;
uniform float uWavePhase;
uniform float uPulseBase;
uniform float uPulseAmp;
uniform vec3 uBioTint;
uniform vec2 uLightBias;

vec3 srgbToLin(vec3 c) {
  return pow(max(c, vec3(0.0)), vec3(2.2));
}

vec3 linToSrgb(vec3 c) {
  return pow(clamp(c, 0.0, 1.0), vec3(1.0 / 2.2));
}

// Exact port of render_axo_v5_1.py:build_eye_lid_shader_block (v13 expanded socket envelope -> zero cyan corner leakage)
void evalEyeLid(vec2 uv, vec2 c, vec2 rad, float blinkV, float happyV, out float lidAlpha, out float lashAlpha) {
  float nx = (uv.x - c.x) / rad.x;
  float ny = (uv.y - c.y) / rad.y;
  float nx2 = nx * nx;
  float ny2 = ny * ny;
  float r = sqrt(nx2 + ny2);
  float socketWin = smoothstep(1.18, 0.98, r);

  float curveU = 0.20 * nx2;
  float yUpperEdge = 1.24 - 1.56 * blinkV + curveU;
  float dUp = ny - yUpperEdge;
  float upperMask = smoothstep(-0.04, 0.08, dUp);

  float uLashBand = smoothstep(0.095, 0.0, abs(dUp));
  float blinkLashGate = smoothstep(0.12, 0.55, blinkV) * 0.88;
  float uLash = uLashBand * blinkLashGate;

  float yLowBlink = -1.24 + 1.04 * blinkV + curveU;
  float yLowHappy = -1.22 + 1.02 * happyV - 0.34 * nx2;
  float yLowerEdge = max(yLowBlink, yLowHappy);
  float dLow = yLowerEdge - ny;
  float lowerMask = smoothstep(-0.05, 0.09, dLow);

  float absDh = abs(yLowHappy - ny);
  float hRimBand = smoothstep(0.085, 0.0, absDh);
  float happyRimGate = smoothstep(0.15, 0.70, happyV) * 0.65;
  float hRim = hRimBand * happyRimGate;

  float lidUnion = max(upperMask, lowerMask);
  lidAlpha = lidUnion * socketWin;

  float cornerTaper = smoothstep(1.06, 0.76, abs(nx));
  float lashRaw = max(uLash, hRim);
  lashAlpha = lashRaw * cornerTaper * socketWin;
}

float evalCheekBlush(vec2 uv, vec2 c, vec2 rad) {
  float nu = (uv.x - c.x) / rad.x;
  float nv = (uv.y - c.y) / rad.y;
  float r = sqrt(nu * nu + nv * nv);
  float falloff = smoothstep(1.0, 0.0, r);
  return pow(falloff, 1.8);
}

void main() {
  vec4 albedoSample = texture2D(uTexAlbedo, vUv);
  float baseAlpha = albedoSample.a;
  if (baseAlpha < 0.002) discard;

  vec3 cavitySample = texture2D(uTexCavity, vUv).rgb;
  float cavityMask = cavitySample.r;

  // Continuous parallax-free pupil/iris tracking with per-eye foreshortening (Eye_L 58% vs Eye_R 84%)
  float eyeScaleX = vUv.x < 0.45 ? 0.58 : 0.84;
  vec2 uvGaze = clamp(vUv - vec2(uGaze.x * eyeScaleX, uGaze.y * 0.82), vec2(0.001), vec2(0.999));
  vec3 albedoLin = srgbToLin(albedoSample.rgb);
  vec3 irisLin = srgbToLin(texture2D(uTexIris, uvGaze).rgb);
  vec3 skinMixed = mix(albedoLin, irisLin, cavityMask);

  // Crisp micro corneal catchlight glint following gaze + scene light bias inside open eyes
  vec2 eyeCenterL = vec2(${f(lm.eyeL.u)}, ${f(lm.eyeL.v)});
  vec2 eyeCenterR = vec2(${f(lm.eyeR.u)}, ${f(lm.eyeR.v)});
  vec2 glintShift = uGaze * 0.42 + vec2(-0.0046 + uLightBias.x * 0.0022, 0.0052 - uLightBias.y * 0.0018);
  vec2 dGL = (vUv - (eyeCenterL + glintShift)) / vec2(${f(lm.eyeL.ru)} * 0.16, ${f(lm.eyeL.rv)} * 0.15);
  vec2 dGR = (vUv - (eyeCenterR + glintShift)) / vec2(${f(lm.eyeR.ru)} * 0.16, ${f(lm.eyeR.rv)} * 0.15);
  float corneaGlint = max(exp(-dot(dGL, dGL) * 4.2), exp(-dot(dGR, dGR) * 4.2)) * cavityMask * (0.09 + 0.07 * uHappy);

  // Harmonic velvet eyelids + cheek-push happy eyes
  vec3 eyelidsLin = srgbToLin(texture2D(uTexEyelids, vUv).rgb);
  float lidAL, lashL, lidAR, lashR;
  evalEyeLid(vUv, vec2(${f(lm.eyeL.u)}, ${f(lm.eyeL.v)}), vec2(${f(lm.eyeL.ru)}, ${f(lm.eyeL.rv)}), uBlink, uHappy, lidAL, lashL);
  evalEyeLid(vUv, vec2(${f(lm.eyeR.u)}, ${f(lm.eyeR.v)}), vec2(${f(lm.eyeR.ru)}, ${f(lm.eyeR.rv)}), uBlink, uHappy, lidAR, lashR);
  float lidAlpha = max(lidAL, lidAR);
  float lashAlpha = max(lashL, lashR);

  skinMixed = mix(skinMixed, eyelidsLin, lidAlpha);
  skinMixed = mix(skinMixed, vec3(0.0056, 0.0075, 0.0212), lashAlpha); // #111528 crease
  skinMixed += vec3(0.76, 0.93, 1.0) * (corneaGlint * (1.0 - lidAlpha));

  // Soft rosy cheek blush (#E879F9 in linear space)
  float blushL = evalCheekBlush(vUv, vec2(${f(lm.blushL.u)}, ${f(lm.blushL.v)}), vec2(${f(lm.blushL.ru)}, ${f(lm.blushL.rv)}));
  float blushR = evalCheekBlush(vUv, vec2(${f(lm.blushR.u)}, ${f(lm.blushR.v)}), vec2(${f(lm.blushR.ru)}, ${f(lm.blushR.rv)}));
  float blushFac = max(blushL, blushR) * uBlush;
  skinMixed = mix(skinMixed, vec3(0.8070, 0.1912, 0.9473), blushFac);

  // Subtle 2.5D PBR sheen (keeps 100% Pixar contrast without any washout!)
  vec3 N = normalize(vNormal);
  vec3 V = vec3(0.0, 0.0, 1.0);
  vec3 L1 = normalize(vec3(-0.55 + uLightBias.x * 0.45, 0.45 - uLightBias.y * 0.35, 0.72));
  vec3 L2 = normalize(vec3(0.68, 0.38, 0.62));
  vec3 H1 = normalize(L1 + V);

  float diffCyan = max(dot(N, L1), 0.0);
  float diffViolet = max(dot(N, L2), 0.0);
  float spec = pow(max(dot(N, H1), 0.0), 42.0);
  float fresnel = pow(1.0 - max(dot(N, V), 0.0), 2.8);

  vec3 baseLit = skinMixed * 0.96
    + skinMixed * (vec3(0.06, 0.18, 0.26) * diffCyan + vec3(0.16, 0.11, 0.24) * diffViolet) * 0.18
    + vec3(0.58, 0.90, 1.0) * (spec * 0.042 * smoothstep(0.25, 0.85, baseAlpha))
    + uBioTint * (fresnel * 0.13 * smoothstep(0.25, 0.85, baseAlpha));

  // Traveling radial neural bioluminescent wave: Chest_Core -> 6 waving gills & tail fin
  vec3 emitTexLin = srgbToLin(texture2D(uTexEmission, vUv).rgb);
  float dChest = distance(vUv, vec2(${f(lm.chestCore[0])}, ${f(lm.chestCore[1])}));
  float wave = pow(clamp(0.5 + 0.5 * sin(dChest * 16.5 - uWavePhase), 0.0, 1.0), 1.5);
  float bioStrength = (uPulseBase + wave * uPulseAmp) * (1.0 - lidAlpha);
  vec3 bioGlow = emitTexLin * mix(vec3(1.0), uBioTint, 0.30) * bioStrength;

  vec3 linTotal = baseLit + bioGlow;
  // Soft highlight compression so emissive gill bulbs never harshly clip
  linTotal = linTotal / (vec3(1.0) + max(vec3(0.0), linTotal - vec3(0.88)) * 0.65);

  float glowLuma = dot(bioGlow, vec3(0.2126, 0.7152, 0.0722));
  float outAlpha = clamp(
    max(baseAlpha, clamp(glowLuma * 0.42, 0.0, 1.0) * smoothstep(0.002, 0.05, baseAlpha)),
    0.0,
    1.0
  );

  vec3 srgbOut = linToSrgb(linTotal);
  gl_FragColor = vec4(srgbOut * outAlpha, outAlpha);
}
`;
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

function smoothBump(f: number, fStart: number, fPeakIn: number, fPeakOut: number, fEnd: number): number {
  if (f <= fStart || f >= fEnd) return 0;
  if (f < fPeakIn) {
    const t = (f - fStart) / Math.max(fPeakIn - fStart, 1e-6);
    return 0.5 - 0.5 * Math.cos(Math.PI * t);
  }
  if (f <= fPeakOut) return 1;
  const t = (f - fPeakOut) / Math.max(fEnd - fPeakOut, 1e-6);
  return 0.5 + 0.5 * Math.cos(Math.PI * t);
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

// ---------- 4x4 Column-Major Matrix Utilities & Blender Bone Hierarchy Math ----------

export interface BoneRestData {
  parent: number;
  relRest: Float32Array; // 16 floats: (parent_inv * rest)
  restInv: Float32Array; // 16 floats: inverse(rest)
}

function invertMat4(m: Float32Array): Float32Array {
  const out = new Float32Array(16);
  const a00 = m[0]!, a01 = m[1]!, a02 = m[2]!, a03 = m[3]!;
  const a10 = m[4]!, a11 = m[5]!, a12 = m[6]!, a13 = m[7]!;
  const a20 = m[8]!, a21 = m[9]!, a22 = m[10]!, a23 = m[11]!;
  const a30 = m[12]!, a31 = m[13]!, a32 = m[14]!, a33 = m[15]!;

  const b00 = a00 * a11 - a01 * a10;
  const b01 = a00 * a12 - a02 * a10;
  const b02 = a00 * a13 - a03 * a10;
  const b03 = a01 * a12 - a02 * a11;
  const b04 = a01 * a13 - a03 * a11;
  const b05 = a02 * a13 - a03 * a12;
  const b06 = a20 * a31 - a21 * a30;
  const b07 = a20 * a32 - a22 * a30;
  const b08 = a20 * a33 - a23 * a30;
  const b09 = a21 * a32 - a22 * a31;
  const b10 = a21 * a33 - a23 * a31;
  const b11 = a22 * a33 - a23 * a32;

  let det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (Math.abs(det) < 1e-9) {
    out[0] = 1; out[5] = 1; out[10] = 1; out[15] = 1;
    return out;
  }
  det = 1.0 / det;

  out[0] = (a11 * b11 - a12 * b10 + a13 * b09) * det;
  out[1] = (a02 * b10 - a01 * b11 - a03 * b09) * det;
  out[2] = (a31 * b05 - a32 * b04 + a33 * b03) * det;
  out[3] = (a22 * b04 - a21 * b05 - a23 * b03) * det;
  out[4] = (a12 * b08 - a10 * b11 - a13 * b07) * det;
  out[5] = (a00 * b11 - a02 * b08 + a03 * b07) * det;
  out[6] = (a32 * b02 - a30 * b05 - a33 * b01) * det;
  out[7] = (a20 * b05 - a22 * b02 + a23 * b01) * det;
  out[8] = (a10 * b10 - a11 * b08 + a13 * b06) * det;
  out[9] = (a01 * b08 - a00 * b10 - a03 * b06) * det;
  out[10] = (a30 * b04 - a31 * b02 + a33 * b00) * det;
  out[11] = (a21 * b02 - a20 * b04 - a23 * b00) * det;
  out[12] = (a11 * b07 - a10 * b09 - a12 * b06) * det;
  out[13] = (a00 * b09 - a01 * b07 + a02 * b06) * det;
  out[14] = (a31 * b01 - a30 * b03 - a32 * b00) * det;
  out[15] = (a20 * b03 - a21 * b01 + a22 * b00) * det;
  return out;
}

function mulMat4(a: Float32Array, b: Float32Array, out: Float32Array): void {
  const a00 = a[0]!, a01 = a[1]!, a02 = a[2]!, a03 = a[3]!;
  const a10 = a[4]!, a11 = a[5]!, a12 = a[6]!, a13 = a[7]!;
  const a20 = a[8]!, a21 = a[9]!, a22 = a[10]!, a23 = a[11]!;
  const a30 = a[12]!, a31 = a[13]!, a32 = a[14]!, a33 = a[15]!;

  for (let col = 0; col < 4; col++) {
    const c = col * 4;
    const b0 = b[c]!, b1 = b[c + 1]!, b2 = b[c + 2]!, b3 = b[c + 3]!;
    out[c]     = a00 * b0 + a10 * b1 + a20 * b2 + a30 * b3;
    out[c + 1] = a01 * b0 + a11 * b1 + a21 * b2 + a31 * b3;
    out[c + 2] = a02 * b0 + a12 * b1 + a22 * b2 + a32 * b3;
    out[c + 3] = a03 * b0 + a13 * b1 + a23 * b2 + a33 * b3;
  }
}

/** Build rest frames matching Blender EditBone(head, tail).align_roll((0, 0, 1)). */
export function buildBoneRestHierarchy(bones: Live25DBoneDef[]): BoneRestData[] {
  const worldRest: Float32Array[] = [];
  const restInvList: Float32Array[] = [];
  const out: BoneRestData[] = [];

  for (let i = 0; i < bones.length; i++) {
    const b = bones[i]!;
    const dx = b.tail[0] - b.head[0];
    const dy = b.tail[1] - b.head[1];
    const dz = b.tail[2] - b.head[2];
    const len = Math.hypot(dx, dy, dz) || 1;
    const yx = dx / len;
    const yy = dy / len;
    const yz = dz / len;

    // Align Z with projection of (0,0,1) perpendicular to Y
    const dotYZ = yz;
    let zx = -yx * dotYZ;
    let zy = -yy * dotYZ;
    let zz = 1 - yz * dotYZ;
    let zLen = Math.hypot(zx, zy, zz);
    if (zLen < 1e-6) {
      zx = 0; zy = 1; zz = 0;
      zLen = 1;
    }
    zx /= zLen; zy /= zLen; zz /= zLen;

    // X = Y cross Z (right-handed basis [X, Y, Z])
    let xx = yy * zz - yz * zy;
    let xy = yz * zx - yx * zz;
    let xz = yx * zy - yy * zx;
    const xLen = Math.hypot(xx, xy, xz) || 1;
    xx /= xLen; xy /= xLen; xz /= xLen;

    const m = new Float32Array([
      xx, xy, xz, 0,
      yx, yy, yz, 0,
      zx, zy, zz, 0,
      b.head[0], b.head[1], b.head[2], 1,
    ]);
    const inv = invertMat4(m);
    worldRest.push(m);
    restInvList.push(inv);

    const rel = new Float32Array(16);
    if (b.parent >= 0) {
      mulMat4(restInvList[b.parent]!, m, rel);
    } else {
      rel.set(m);
    }
    out.push({ parent: b.parent, relRest: rel, restInv: inv });
  }

  return out;
}

const tmpLocal = new Float32Array(16);
const tmpParentRel = new Float32Array(16);
const tmpSkin = new Float32Array(16);

function fillLocalMatrix(pose: Live25DBonePose, out: Float32Array): void {
  const cx = Math.cos(pose.rx);
  const sx = Math.sin(pose.rx);
  const cy = Math.cos(pose.ry);
  const sy = Math.sin(pose.ry);
  const cz = Math.cos(pose.rz);
  const sz = Math.sin(pose.rz);

  const scx = pose.sx ?? 1;
  const scy = pose.sy ?? 1;
  const scz = pose.sz ?? 1;

  // R = Rz * Ry * Rx (Blender Euler XYZ convention) * Scale
  const r00 = cy * cz;
  const r10 = cy * sz;
  const r20 = -sy;

  const r01 = cz * sx * sy - cx * sz;
  const r11 = cx * cz + sx * sy * sz;
  const r21 = cy * sx;

  const r02 = sx * sz + cx * cz * sy;
  const r12 = cx * sy * sz - cz * sx;
  const r22 = cx * cy;

  out[0] = r00 * scx;  out[1] = r10 * scx;  out[2] = r20 * scx;  out[3] = 0;
  out[4] = r01 * scy;  out[5] = r11 * scy;  out[6] = r21 * scy;  out[7] = 0;
  out[8] = r02 * scz;  out[9] = r12 * scz;  out[10] = r22 * scz; out[11] = 0;
  out[12] = pose.locX ?? 0;
  out[13] = pose.locY ?? 0;
  out[14] = pose.locZ ?? 0;
  out[15] = 1;
}

/**
 * Evaluate skinning matrices in topological order into `boneRowsOut` (`34 * 12 = 408` floats).
 * Packs top 3 rows of each affine 4x4 matrix into 3 `vec4` uniforms per bone.
 */
export function computeSkinningMatrices(
  restHierarchy: BoneRestData[],
  poses: Live25DBonePose[],
  worldMatsScratch: Float32Array[],
  boneRowsOut: Float32Array,
): void {
  for (let i = 0; i < restHierarchy.length; i++) {
    const rest = restHierarchy[i]!;
    const pose = poses[i] ?? { rx: 0, ry: 0, rz: 0 };
    fillLocalMatrix(pose, tmpLocal);

    mulMat4(rest.relRest, tmpLocal, tmpParentRel);
    const wMat = worldMatsScratch[i]!;
    if (rest.parent >= 0) {
      mulMat4(worldMatsScratch[rest.parent]!, tmpParentRel, wMat);
    } else {
      wMat.set(tmpParentRel);
    }

    mulMat4(wMat, rest.restInv, tmpSkin);

    // Transpose 4x4 top 3 rows into 3 vec4s:
    // row0 = (m[0], m[4], m[8],  m[12])
    // row1 = (m[1], m[5], m[9],  m[13])
    // row2 = (m[2], m[6], m[10], m[14])
    const o = i * 12;
    boneRowsOut[o]      = tmpSkin[0]!;
    boneRowsOut[o + 1]  = tmpSkin[4]!;
    boneRowsOut[o + 2]  = tmpSkin[8]!;
    boneRowsOut[o + 3]  = tmpSkin[12]!;

    boneRowsOut[o + 4]  = tmpSkin[1]!;
    boneRowsOut[o + 5]  = tmpSkin[5]!;
    boneRowsOut[o + 6]  = tmpSkin[9]!;
    boneRowsOut[o + 7]  = tmpSkin[13]!;

    boneRowsOut[o + 8]  = tmpSkin[2]!;
    boneRowsOut[o + 9]  = tmpSkin[6]!;
    boneRowsOut[o + 10] = tmpSkin[10]!;
    boneRowsOut[o + 11] = tmpSkin[14]!;
  }
}

function buildViewProjMatrix(
  camX: number,
  camY: number,
  camZ: number,
  camRx: number,
  camRy: number,
  out: Float32Array,
): void {
  // Match Blender cam: 50mm lens on 36mm sensor -> halfFov = atan(18/50) = 0.34555 rad
  const f = 50.0 / 18.0; // 1 / tan(fov/2) = 2.77778
  const near = 0.1;
  const far = 20.0;
  const nf = 1 / (near - far);

  const proj = new Float32Array([
    f, 0, 0, 0,
    0, f, 0, 0,
    0, 0, (far + near) * nf, -1,
    0, 0, 2 * far * near * nf, 0,
  ]);

  // Inverse of camera transform T(cam) * Rx(camRx) * Ry(camRy)
  const cx = Math.cos(-camRx);
  const sx = Math.sin(-camRx);
  const cy = Math.cos(-camRy);
  const sy = Math.sin(-camRy);

  // View rotation = Rx(-camRx) * Ry(-camRy)
  const v00 = cy;
  const v01 = 0;
  const v02 = -sy;
  const v10 = sx * sy;
  const v11 = cx;
  const v12 = sx * cy;
  const v20 = cx * sy;
  const v21 = -sx;
  const v22 = cx * cy;

  const tx = -(v00 * camX + v01 * camY + v02 * camZ);
  const ty = -(v10 * camX + v11 * camY + v12 * camZ);
  const tz = -(v20 * camX + v21 * camY + v22 * camZ);

  const view = new Float32Array([
    v00, v10, v20, 0,
    v01, v11, v21, 0,
    v02, v12, v22, 0,
    tx,  ty,  tz,  1,
  ]);

  mulMat4(proj, view, out);
}

// ---------- Continuous 60-144 FPS Procedural Pixar Acting Evaluator ----------

const GILL_PARAMS: ReadonlyArray<readonly [number, number, number, number, number]> = [
  // [liftSign, phase, baseAmpDeg, tipAmpDeg, happyLiftDeg]
  [-1, 0.00, 9.5, 14.5, 7.5], // Gill_L1 (22,23)
  [-1, 0.88, 10.5, 15.5, 7.0], // Gill_L2 (24,25)
  [-1, 1.78, 9.0, 14.0, 6.5], // Gill_L3 (26,27)
  [+1, 0.46, 9.5, 14.5, 7.5], // Gill_R1 (28,29)
  [+1, 1.38, 10.5, 15.5, 7.0], // Gill_R2 (30,31)
  [+1, 2.24, 9.0, 14.0, 6.5], // Gill_R3 (32,33)
];

/**
 * Evaluates all 34 bone poses, 4 Shape Keys, eye gaze, eyelids, blush, and bioluminescence
 * cleanly at arbitrary continuous time `t` and spring state `(posX, posY, velX, velY)`.
 * Strictly preserves left-arm anatomical counter-curve (`UpperArm_L.z in [-16,-5]`, `Forearm_L.z in [+5,+14]`).
 */
export function evaluateAxoFrame(params: Live25DPoseParams): Live25DEvaluatedFrame {
  const {
    t,
    posX,
    posY,
    velX,
    velY,
    hoverEnergy,
    petEnergy,
    blink,
    waveProgress,
    privacyBlend,
    curiousEnergy,
    state,
    mood,
    loadingProgress = 0,
    idleAction = 'none',
    idleActionProgress = 0,
    clickCombo = 0,
    keystrokeImpulse = 0,
    alertImpulse = 0,
    accentTint = null,
  } = params;

  const isLoading = mood === 'loading';
  const loadP = isLoading ? clamp(loadingProgress, 0, 1) : 0;
  const loadAntic = isLoading ? smoothBump(loadP, 0.80, 0.85, 0.87, 0.91) : 0;
  const loadReady = isLoading ? smoothBump(loadP, 0.88, 0.96, 1.0, 1.06) : 0;

  const isSleeping = state === 'sleeping';
  const speedScale = isSleeping
    ? 0.42
    : isLoading
      ? 1.08 + 0.24 * loadP
      : state === 'excited'
        ? 1.24
        : state === 'lonely'
          ? 0.78
          : 1.0;
  const th = t * 1.15 * speedScale;
  const th2 = th * 2.0;

  // Wave beat envelopes (continuous smooth bumps over waveProgress in [0..1])
  const waveActive = waveProgress >= 0 && waveProgress <= 1;
  const wp = waveActive ? waveProgress : 0;
  const antic = waveActive ? smoothBump(wp, 0.0, 0.07, 0.11, 0.19) : 0;
  const overshoot = waveActive ? smoothBump(wp, 0.14, 0.25, 0.30, 0.44) : 0;
  const happyWave = waveActive ? smoothBump(wp, 0.12, 0.28, 0.68, 0.96) : 0;
  const waveEnv = waveActive ? smoothBump(wp, 0.18, 0.30, 0.72, 0.92) : 0;

  // Autonomous Pixar IDLE micro-choreographies (attenuated automatically during privacy)
  const ip = clamp(idleActionProgress, 0, 1);
  const idleAtten = (1 - privacyBlend) * (waveActive ? 0.25 : 1.0);
  const curiousIdleEnv = (idleAction === 'curious_peek' ? smoothBump(ip, 0.0, 0.22, 0.72, 1.0) : 0) * idleAtten;
  const shimmerEnv = (idleAction === 'gill_shimmer' ? smoothBump(ip, 0.0, 0.20, 0.76, 1.0) : 0) * idleAtten;
  const stretchEnv = (idleAction === 'cozy_stretch' ? smoothBump(ip, 0.0, 0.22, 0.74, 1.0) : 0) * idleAtten;
  const stretchArch = (idleAction === 'cozy_stretch' ? smoothBump(ip, 0.14, 0.36, 0.66, 0.92) : 0) * idleAtten;
  const hopAntic = (idleAction === 'playful_hop' ? smoothBump(ip, 0.0, 0.09, 0.14, 0.24) : 0) * idleAtten;
  const hopAir = (idleAction === 'playful_hop' ? smoothBump(ip, 0.18, 0.34, 0.58, 0.84) : 0) * idleAtten;
  const hopLand = (idleAction === 'playful_hop' ? smoothBump(ip, 0.76, 0.86, 0.90, 1.0) : 0) * idleAtten;
  const smileIdleEnv = (idleAction === 'double_blink_smile' ? smoothBump(ip, 0.0, 0.18, 0.76, 1.0) : 0) * idleAtten;
  const dozeEnv = (idleAction === 'doze_nod' ? smoothBump(ip, 0.0, 0.24, 0.72, 1.0) : 0) * (1 - privacyBlend);

  const comboBurst = clamp(clickCombo, 0, 1);
  const keyPulse = clamp(keystrokeImpulse, 0, 1);
  const alertPulse = clamp(alertImpulse, 0, 1);

  const moodHappy = mood === 'success'
    ? 0.85
    : isLoading
      ? 0.28 + 0.56 * loadP + 0.35 * loadReady
      : state === 'excited'
        ? 0.38
        : 0.0;
  const idleHappy = 0.56 * shimmerEnv + 0.72 * hopAir + 0.68 * smileIdleEnv + 0.24 * stretchArch;
  const happyRaw = clamp(
    happyWave * 0.98 + petEnergy * 0.65 + hoverEnergy * 0.14 + moodHappy * 0.6 + idleHappy + comboBurst * 0.55,
    0,
    1.0,
  );
  const happyEff = happyRaw * (1 - privacyBlend * 0.85) * (isSleeping ? 0.15 : 1) * (1 - dozeEnv * 0.65);

  const breath = 0.5 - 0.5 * Math.cos(t * 2.2 * speedScale);
  const lookAtten = 1 - privacyBlend * 0.55 - dozeEnv * 0.45;
  const turnX = clamp(posX, -1.15, 1.15) * lookAtten;
  const pitchY = clamp(posY, -1.15, 1.15) * lookAtten;

  const effectiveBlink = clamp(
    Math.max(blink, isSleeping ? 1.0 : 0.0, privacyBlend, 0.76 * stretchArch, 0.72 * dozeEnv),
    0,
    1,
  );
  const happyEyes = clamp(happyEff * (1 - effectiveBlink * 0.92), 0, 1);

  // 1. Spine (5 bones: Root, Pelvis, Torso, Neck, Head)
  const floatAmp = isSleeping ? 0.022 : 0.036;
  const floatY =
    floatAmp * Math.sin(th * 1.4) +
    (isLoading ? 0.046 * Math.sin(t * 2.55) + 0.026 * loadP + 0.042 * loadReady - 0.018 * loadAntic : 0) +
    0.01 * Math.sin(th2 * 1.15) -
    0.022 * antic +
    0.024 * overshoot +
    0.015 * happyWave +
    0.022 * stretchArch -
    0.024 * hopAntic +
    0.048 * hopAir -
    0.010 * hopLand +
    0.026 * comboBurst -
    0.009 * dozeEnv -
    0.008 * privacyBlend;
  const floatX =
    0.009 * Math.sin(th * 0.92) +
    turnX * 0.008 +
    0.010 * curiousIdleEnv * Math.sin(ip * Math.PI) +
    (isLoading ? 0.024 * Math.sin(t * 1.45) * (1 - loadReady * 0.7) : 0);
  const floatZ =
    0.014 * Math.cos(th * 1.3) +
    (isLoading ? 0.024 * loadP + 0.032 * loadReady + 0.014 * Math.cos(t * 2.55) : 0) +
    0.018 * happyWave +
    0.01 * overshoot +
    0.016 * curiousIdleEnv +
    0.022 * hopAir +
    0.018 * comboBurst;

  const poses: Live25DBonePose[] = new Array(34);

  // 0: Root
  poses[0] = { locX: floatX, locY: floatY, locZ: floatZ, rx: 0, ry: 0, rz: 0 };

  // 1: Pelvis
  poses[1] = {
    rx: (1.4 * Math.cos(th) + 1.3 * antic - 1.5 * happyWave - 1.6 * hopAir + 1.5 * hopAntic + pitchY * 1.4) * DEG2RAD,
    ry: (1.8 * Math.sin(th) + turnX * 1.8 + 1.6 * curiousIdleEnv) * DEG2RAD,
    rz: (2.0 * Math.sin(th + 0.3) - 1.2 * curiousEnergy + 1.6 * happyWave - turnX * 1.0) * DEG2RAD,
  };

  // 2: Torso (Disney squash-and-stretch + cursor parallax distribute)
  const scBase = isSleeping ? 0.014 : 0.022;
  poses[2] = {
    rx:
      (1.6 * Math.cos(th) +
        2.0 * antic -
        2.0 * happyWave -
        2.6 * stretchArch +
        2.4 * hopAntic -
        2.3 * hopAir +
        1.6 * keyPulse +
        pitchY * 2.6 +
        (isLoading ? 2.4 * loadAntic - 3.0 * loadReady : 0) +
        privacyBlend * 2.0) *
      DEG2RAD,
    ry: (2.0 * Math.sin(th - 0.15) + turnX * 3.0 + 2.4 * curiousIdleEnv + privacyBlend * 2.4) * DEG2RAD,
    rz: (1.7 * Math.sin(th - 0.1) + 1.8 * curiousEnergy - 1.6 * happyWave + 2.0 * shimmerEnv * Math.sin(t * 5.2) + (isLoading ? 3.2 * turnX + 2.2 * Math.sin(t * 2.1) : 0) - turnX * 1.4) * DEG2RAD,
    sx: 1 + 0.018 * (breath - 0.5) + 0.022 * antic - 0.014 * overshoot - 0.018 * stretchArch + 0.024 * hopAntic - 0.014 * hopAir + 0.012 * happyEff + (isLoading ? 0.018 * loadP + 0.024 * loadAntic - 0.016 * loadReady : 0),
    sy: 1 + scBase * (breath - 0.5) - 0.022 * antic + 0.024 * overshoot + 0.036 * stretchArch - 0.024 * hopAntic + 0.030 * hopAir + 0.014 * happyEff + (isLoading ? 0.024 * loadP - 0.028 * loadAntic + 0.040 * loadReady : 0),
    sz: 1 + 0.032 * (breath - 0.5) + 0.012 * antic + 0.018 * happyEff + (isLoading ? 0.022 * loadP + 0.020 * loadReady : 0),
  };

  // 3: Neck
  poses[3] = {
    rx: (1.0 * Math.cos(th - 0.25) + 1.2 * antic - 1.5 * happyWave - 1.8 * stretchArch + 2.2 * dozeEnv + pitchY * 3.8 + privacyBlend * 2.6) * DEG2RAD,
    ry: (1.2 * Math.sin(th - 0.25) + turnX * 4.0 + 2.2 * curiousIdleEnv + privacyBlend * 2.8) * DEG2RAD,
    rz: (1.2 * Math.sin(th - 0.3) + 1.8 * curiousEnergy + 2.8 * curiousIdleEnv - 1.5 * happyWave - turnX * 1.6) * DEG2RAD,
  };

  // 4: Head (calibrated 2.5D yaw preserves full round Pixar silhouette with zero cheek folding)
  const headHappyArc = waveActive ? Math.sin(Math.PI * wp) : 0;
  const petWiggleZ = petEnergy > 0.01 ? Math.sin(t * 14) * 3.2 * petEnergy : 0;
  const alertWiggleZ = alertPulse > 0.01 ? Math.sin(t * 18) * 3.4 * alertPulse : 0;
  poses[4] = {
    rx:
      (1.7 * Math.cos(th - 0.42) +
        1.8 * curiousEnergy +
        2.2 * antic +
        1.6 * effectiveBlink -
        3.5 * happyWave -
        4.4 * stretchArch +
        (6.2 + 2.8 * Math.sin(ip * Math.PI * 2)) * dozeEnv +
        2.4 * keyPulse -
        3.4 * alertPulse -
        1.5 * overshoot +
        pitchY * 5.8 +
        (isLoading ? 2.4 * (1 - loadReady) + 2.8 * loadAntic - 4.8 * loadReady : 0) +
        (isSleeping ? 6.0 : 0) +
        privacyBlend * 6.2) *
      DEG2RAD,
    ry: (1.6 * Math.sin(th - 0.4) - 1.5 * curiousEnergy + 3.2 * curiousIdleEnv * Math.sin(ip * Math.PI * 1.3) + turnX * 5.6 + privacyBlend * 5.8) * DEG2RAD,
    rz:
      (1.7 * Math.sin(th - 0.48) +
        4.2 * curiousEnergy +
        6.2 * curiousIdleEnv -
        3.2 * smileIdleEnv +
        2.0 * Math.sin(ip * Math.PI * 2) * stretchEnv +
        1.6 * antic -
        4.2 * happyWave * headHappyArc +
        (isLoading ? 5.2 * Math.sin(t * 1.8) * (1 - loadReady) : 0) -
        turnX * 4.2 +
        petWiggleZ +
        alertWiggleZ +
        privacyBlend * 4.6) *
      DEG2RAD,
  };

  // 2. Screen-Left Free Arm (5..8: Shoulder_L -> UpperArm_L -> Forearm_L -> Hand_L)
  // Strictly enforces UpperArm_L.z in [-16, -5] deg & Forearm_L.z in [+5, +14] deg!
  const wavePh = wp * Math.PI * 6.0 + 2.0;
  const waveOscUa = Math.sin(wavePh) * waveEnv;
  const waveOscFa = Math.sin(wavePh - 0.38) * waveEnv;
  const waveOscHa = Math.sin(wavePh - 0.55) * waveEnv;

  const shLZDeg =
    -1.8 + 0.8 * Math.sin(th2) - 0.9 * curiousEnergy + 0.7 * antic - 2.0 * happyEff + 1.2 * privacyBlend;
  const uaLZRaw =
    -8.2 -
    1.5 * Math.sin(th2 + 0.15) -
    1.8 * curiousEnergy -
    1.4 * stretchArch -
    2.4 * hopAir +
    1.4 * antic -
    4.2 * happyWave -
    0.8 * waveOscUa +
    (isLoading ? -1.4 * Math.sin(t * 2.55) : 0) +
    2.6 * privacyBlend;
  const faLZRaw =
    +7.8 +
    1.4 * Math.sin(th2 - 0.38) +
    1.6 * curiousEnergy +
    1.2 * stretchArch +
    1.8 * hopAir -
    1.2 * antic +
    2.8 * happyWave +
    1.1 * waveOscFa +
    (isLoading ? 1.2 * Math.sin(t * 2.55 - 0.35) : 0) +
    4.0 * privacyBlend;
  const uaLZDeg = clamp(uaLZRaw, -16.0, -5.0);
  const faLZDeg = clamp(faLZRaw, +5.0, +14.0);
  const haLZDeg =
    +1.2 +
    3.0 * Math.sin(th2 - 0.55) -
    1.2 * curiousEnergy -
    2.4 * hopAir +
    1.5 * antic -
    1.6 * happyWave +
    5.4 * waveOscHa -
    2.4 * privacyBlend;

  poses[5] = { rx: 1.8 * Math.cos(th2) * DEG2RAD, ry: 0, rz: shLZDeg * DEG2RAD };
  poses[6] = {
    rx: (3.4 * Math.cos(th2 + 0.2) + 4.4 * happyEff + 2.0 * curiousEnergy + 4.5 * privacyBlend) * DEG2RAD,
    ry: 0,
    rz: uaLZDeg * DEG2RAD,
  };
  poses[7] = {
    rx: (4.8 + 3.8 * Math.cos(th2 - 0.38) + 6.2 * happyEff + 2.2 * curiousEnergy + 6.5 * privacyBlend) * DEG2RAD,
    ry: 0,
    rz: faLZDeg * DEG2RAD,
  };
  poses[8] = {
    rx: (4.2 * Math.cos(th2 - 0.55) + 5.2 * happyEff + 4.0 * privacyBlend) * DEG2RAD,
    ry: 0,
    rz: haLZDeg * DEG2RAD,
  };

  // 3. Screen-Right Belly Arm (9..12: Shoulder_R -> UpperArm_R -> Forearm_R -> Hand_R)
  // Safely clamped so the belly-resting hand glides naturally without ever inverting Torso<->Hand_R seam tris.
  poses[9] = {
    rx: (-1.2 * Math.cos(th2 + 1.4)) * DEG2RAD,
    ry: 0,
    rz: clamp(-1.5 * Math.sin(th2 + 1.5) + 1.4 * happyEff - 0.8 * antic - 1.2 * privacyBlend, -2.5, 2.5) * DEG2RAD,
  };
  poses[10] = {
    rx: (-2.0 * Math.cos(th2 + 1.3) + 2.2 * privacyBlend) * DEG2RAD,
    ry: 0,
    rz: clamp(-2.6 * Math.sin(th2 + 1.55) - 1.2 * antic + 2.8 * happyEff + 1.4 * hopAir + (isLoading ? 2.4 * loadP + 2.6 * loadReady : 0) - 1.2 * curiousEnergy - 2.4 * privacyBlend, -4.2, 4.2) * DEG2RAD,
  };
  poses[11] = {
    rx: (-2.2 * Math.cos(th2 + 1.15) + 2.6 * privacyBlend) * DEG2RAD,
    ry: 0,
    rz: clamp(-2.8 * Math.sin(th2 + 1.17) + 2.4 * happyEff + 1.4 * hopAir + (isLoading ? 2.0 * loadP + 2.4 * loadReady : 0) + 1.2 * curiousEnergy - 3.0 * privacyBlend, -4.2, 4.2) * DEG2RAD,
  };
  poses[12] = {
    rx: (-2.4 * Math.cos(th2 + 0.95) + 2.4 * privacyBlend) * DEG2RAD,
    ry: 0,
    rz: clamp(-3.2 * Math.sin(th2 + 1.0) + 2.8 * happyEff + 2.2 * waveOscHa - 2.6 * privacyBlend, -4.8, 4.8) * DEG2RAD,
  };

  // 4. Articulated Legs (13..18: Thigh/Shin/Foot L & R — anti-phase zero-G flutter)
  const loadPaddle = isLoading ? 0.58 * (0.4 + 0.6 * loadP) + 0.45 * loadReady : 0;
  const kickAmp = (waveEnv + 0.85 * hopAir + 0.45 * stretchArch + loadPaddle) * (isSleeping ? 0.2 : 1.0);
  const kickSigL = Math.sin(wavePh);
  const kickSigFaL = Math.sin(wavePh - 0.42);
  const kickSigFoL = Math.sin(wavePh - 0.65);

  poses[13] = {
    rx: 5.5 * Math.cos(th2 - 0.3) * DEG2RAD,
    ry: 0,
    rz: (10.0 * Math.sin(th2 - 0.65) + 6.2 * kickSigL * kickAmp + 3.6 * happyEff) * DEG2RAD,
  };
  poses[14] = {
    rx: 6.0 * Math.cos(th2 - 0.72) * DEG2RAD,
    ry: 0,
    rz: (13.5 * Math.sin(th2 - 1.07) + 8.0 * kickSigFaL * kickAmp) * DEG2RAD,
  };
  poses[15] = {
    rx: 5.5 * Math.cos(th2 - 0.95) * DEG2RAD,
    ry: 0,
    rz: (16.0 * Math.sin(th2 - 1.30) + 10.0 * kickSigFoL * kickAmp) * DEG2RAD,
  };

  const kickSigR = Math.sin(wavePh + 0.7);
  const kickSigFaR = Math.sin(wavePh + 0.7 - 0.42);
  const kickSigFoR = Math.sin(wavePh + 0.7 - 0.65);

  poses[16] = {
    rx: -5.5 * Math.cos(th2 + 0.25) * DEG2RAD,
    ry: 0,
    rz: (-10.0 * Math.sin(th2 + 0.15) - 6.2 * kickSigR * kickAmp - 3.6 * happyEff) * DEG2RAD,
  };
  poses[17] = {
    rx: -6.0 * Math.cos(th2 - 0.18) * DEG2RAD,
    ry: 0,
    rz: (-13.5 * Math.sin(th2 - 0.27) - 8.0 * kickSigFaR * kickAmp) * DEG2RAD,
  };
  poses[18] = {
    rx: -5.5 * Math.cos(th2 - 0.40) * DEG2RAD,
    ry: 0,
    rz: (-16.0 * Math.sin(th2 - 0.50) - 10.0 * kickSigFoR * kickAmp) * DEG2RAD,
  };

  // 5. 3-Segment Liquid S-Wave Tail (19..21 + velocity follow-through!)
  const velTrailZ = clamp(-velX * 1.15, -7.0, 7.0);
  const velTrailX = clamp(velY * 0.9, -5.0, 5.0);
  const hopWag = hopAir * 11.5 + comboBurst * 8.0 + (isLoading ? 7.5 + 9.5 * loadP + 8.5 * loadReady : 0);
  poses[19] = {
    rx: (4.2 * Math.cos(th2) + velTrailX * 0.45) * DEG2RAD,
    ry: 0,
    rz: (11.5 * Math.sin(th2 - 0.3) + 5.0 * curiousEnergy + (5.5 * happyWave + hopWag) * Math.sin(th * 4.0) + velTrailZ * 0.4) * DEG2RAD,
  };
  poses[20] = {
    rx: (6.0 * Math.cos(th2 - 0.85) + velTrailX * 0.7) * DEG2RAD,
    ry: 0,
    rz: (17.5 * Math.sin(th2 - 1.15) - 4.8 * curiousEnergy + (9.0 * happyWave + hopWag * 1.3) * Math.sin(th * 4.0 - 0.85) + velTrailZ * 0.7) * DEG2RAD,
  };
  poses[21] = {
    rx: (8.0 * Math.cos(th2 - 1.65) + velTrailX) * DEG2RAD,
    ry: 0,
    rz: (22.5 * Math.sin(th2 - 1.95) - 7.0 * curiousEnergy + (12.0 * happyWave + hopWag * 1.6) * Math.sin(th * 4.0 - 1.65) + velTrailZ) * DEG2RAD,
  };

  // 6. 6 Neural Gills (22..33: Row-staggered base + -0.82 rad tip whip lag + velocity drag, safely clamped so gills never collide or fold into cheeks!)
  const gillInertiaZ = clamp(-velX * 0.65, -4.0, 4.0);
  const gillInertiaX = clamp(-velY * 0.50, -3.5, 3.5);
  for (let i = 0; i < 6; i++) {
    const [liftSign, ph, baseAmp, tipAmp, happyLift] = GILL_PARAMS[i]!;
    const isLeft = i < 3;
    const asymCurious = curiousIdleEnv * (isLeft ? 7.0 : -3.5);
    const shimmerOsc = shimmerEnv * 5.5 * Math.sin(t * 7.4 + ph);
    const loadGillOsc = isLoading ? (4.8 + 5.2 * loadP) * Math.sin(t * (5.2 + 2.2 * loadP) - ph * 1.45) : 0;
    const baseDegRaw =
      baseAmp * (0.72 * Math.sin(th2 + ph) + 0.28 * Math.sin(th + ph * 0.7)) +
      liftSign * happyLift * happyEff +
      liftSign * (6.5 * alertPulse + 3.8 * keyPulse + asymCurious - 3.5 * dozeEnv + (isLoading ? 2.8 * loadP + 6.0 * loadReady : 0)) +
      shimmerOsc * 0.65 +
      loadGillOsc * 0.68 -
      liftSign * 2.8 * antic -
      liftSign * 3.5 * privacyBlend +
      liftSign * 3.2 * curiousEnergy * (isLeft ? 0.75 : -0.45) +
      gillInertiaZ * 0.45;
    const tipDegRaw =
      tipAmp * (0.75 * Math.sin(th2 + ph - 0.82) + 0.25 * Math.sin(th + ph - 0.55)) +
      liftSign * (happyLift * 0.72) * happyEff +
      liftSign * (8.2 * alertPulse + 5.0 * keyPulse + asymCurious * 1.1 - 4.5 * dozeEnv + (isLoading ? 3.5 * loadP + 7.5 * loadReady : 0)) +
      shimmerOsc +
      loadGillOsc -
      liftSign * 3.2 * antic -
      liftSign * 3.8 * privacyBlend +
      gillInertiaZ * 0.80;
    const baseDeg = clamp(baseDegRaw, -16.0, 16.0);
    const tipDeg = clamp(tipDegRaw, -22.0, 22.0);
    const depthDeg = clamp(5.0 * Math.cos(th2 + ph + 0.4) + gillInertiaX, -8.0, 8.0);

    const boneBaseIdx = 22 + i * 2;
    poses[boneBaseIdx] = { rx: depthDeg * 0.55 * DEG2RAD, ry: 0, rz: baseDeg * DEG2RAD };
    poses[boneBaseIdx + 1] = { rx: depthDeg * DEG2RAD, ry: 0, rz: tipDeg * DEG2RAD };
  }

  // Morph weights [smile, handL, handR, toes]
  const wSmile = clamp(happyEff, -0.3, 1.1);
  const wHandL = clamp(
    0.16 * (breath - 0.25) +
      0.40 * curiousEnergy +
      0.48 * stretchArch +
      0.72 * hopAir -
      0.24 * antic +
      0.92 * happyWave +
      0.24 * waveOscHa +
      0.3 * petEnergy +
      0.32 * comboBurst,
    -0.25,
    1.2,
  );
  const wHandR = clamp(
    0.12 * breath +
      0.54 * happyWave +
      0.42 * stretchArch +
      0.58 * hopAir +
      0.16 * curiousEnergy -
      0.18 * antic +
      0.25 * petEnergy +
      0.28 * comboBurst,
    -0.2,
    1.1,
  );
  const wToes = clamp(
    0.20 * breath + 0.65 * stretchArch + 0.74 * hopAir + 0.95 * happyWave + 0.24 * kickSigFoL * kickAmp,
    -0.2,
    1.15,
  );

  // Continuous eye gaze: posX > 0 (right) -> uGazeX > 0 (pupil right); posY < 0 (up) -> uGazeY > 0 (pupil up)
  const microX = 0.0008 * Math.sin(th * 0.9);
  const microY = 0.0005 * Math.sin(th2 * 0.85) + 0.0012 * happyEff - 0.0008 * antic;
  const gazeX = clamp(posX * 0.0115 * lookAtten + microX, -0.013, 0.013);
  const gazeY = clamp(-posY * 0.0085 * lookAtten + microY, -0.010, 0.010);

  // Bioluminescent tint & traveling neural pulse
  let baseBioTint: [number, number, number];
  if (isLoading) {
    // Ice cyan -> synaptic violet -> ready mint-cyan gradient synchronized to progress
    if (loadP <= 0.58) {
      const k = loadP / 0.58;
      baseBioTint = [
        0.22 + (0.68 - 0.22) * k,
        0.82 + (0.52 - 0.82) * k,
        1.0,
      ];
    } else {
      const k = (loadP - 0.58) / 0.42;
      baseBioTint = [
        0.68 + (0.34 - 0.68) * k,
        0.52 + (0.96 - 0.52) * k,
        1.0 + (0.76 - 1.0) * k,
      ];
    }
  } else if (state === 'excited' || mood === 'success') {
    baseBioTint = [0.36, 0.94, 0.72];
  } else if (state === 'sleeping') {
    baseBioTint = [0.72, 0.56, 0.98];
  } else if (state === 'lonely') {
    baseBioTint = [0.46, 0.72, 0.98];
  } else {
    baseBioTint = [0.24, 0.76, 0.98];
  }

  const bioTint: [number, number, number] = accentTint
    ? [
        baseBioTint[0] * 0.42 + accentTint[0] * 0.58,
        baseBioTint[1] * 0.42 + accentTint[1] * 0.58,
        baseBioTint[2] * 0.42 + accentTint[2] * 0.58,
      ]
    : dozeEnv > 0.05
      ? [
          baseBioTint[0] * (1 - 0.45 * dozeEnv) + 0.72 * (0.45 * dozeEnv),
          baseBioTint[1] * (1 - 0.45 * dozeEnv) + 0.56 * (0.45 * dozeEnv),
          baseBioTint[2] * (1 - 0.45 * dozeEnv) + 0.98 * (0.45 * dozeEnv),
        ]
      : baseBioTint;

  const stateGlowGain =
    (isSleeping ? 0.58 : state === 'excited' ? 1.22 : state === 'lonely' ? 0.82 : 1.0) *
    (1 - 0.24 * dozeEnv);
  const pulseBase =
    (0.08 + 0.13 * breath + 0.22 * happyEff + 0.08 * hoverEnergy + 0.24 * shimmerEnv + 0.22 * comboBurst + (isLoading ? 0.14 + 0.22 * loadP + 0.18 * loadReady : 0)) *
    stateGlowGain *
    (1 - privacyBlend * 0.35);
  const pulseAmp =
    (0.23 + 0.10 * breath + 0.26 * happyEff + 0.07 * hoverEnergy + 0.34 * shimmerEnv + 0.26 * comboBurst + (isLoading ? 0.18 + 0.26 * loadP + 0.22 * loadReady : 0)) *
    stateGlowGain *
    (1 - privacyBlend * 0.45);

  return {
    bonePoses: poses,
    morphWeights: [wSmile, wHandL, wHandR, wToes],
    gaze: [gazeX, gazeY],
    blink: effectiveBlink,
    happy: happyEyes,
    blush: clamp(0.22 * happyEff + 0.14 * privacyBlend + 0.12 * petEnergy + 0.16 * smileIdleEnv + 0.14 * comboBurst + 0.18 * loadReady, 0, 0.44),
    wavePhase: (t * (3.1 + 1.1 * shimmerEnv + 0.9 * comboBurst + (isLoading ? 2.4 * loadP : 0))) * speedScale,
    pulseBase,
    pulseAmp,
    bioTint,
    camOffset: [
      0.009 * Math.sin(th) - turnX * 0.014,
      0.007 * Math.cos(th) + pitchY * 0.010,
      3.16 + 0.014 * Math.sin(th) - hoverEnergy * 0.03 - 0.025 * curiousIdleEnv,
    ],
    camEuler: [-0.0022 * Math.cos(th), 0.0030 * Math.sin(th)],
    stats: {
      upperArmLZDeg: uaLZDeg,
      forearmLZDeg: faLZDeg,
    },
  };
}

// ---------- Module-Level Shared Asset Loader (Instant reuse across tabs) ----------

let sharedAssetsPromise: Promise<Live25DDecodedAssets> | null = null;
let sharedAssetsResolved: Live25DDecodedAssets | null = null;

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Failed to decode texture: ${url}`));
    img.src = url;
  });
}

export function getCachedLive25DAssets(): Live25DDecodedAssets | null {
  return sharedAssetsResolved;
}

function validateMeshBuffer(manifest: Live25DRigManifest, meshBuffer: ArrayBuffer): boolean {
  const len = meshBuffer.byteLength;
  if (typeof manifest.meshByteLength === 'number' && manifest.meshByteLength !== len) {
    return false;
  }
  const s = manifest.sections;
  for (const sec of [s.pos, s.normal, s.uv, s.boneIdx, s.boneWeight, s.morphDelta, s.morphSlot, s.indices]) {
    if (!sec || sec.byteOffset < 0 || sec.byteLength <= 0 || sec.byteOffset + sec.byteLength > len) {
      return false;
    }
  }
  if (s.pos.byteLength !== manifest.vertexCount * 12) return false;
  if (s.indices.byteLength !== manifest.indexCount * 2) return false;
  return true;
}

async function fetchLive25DAttempt(cacheBust?: string): Promise<Live25DDecodedAssets> {
  const manifestQuery = cacheBust ? `${LIVE25D_CACHE_QUERY}&cb=${cacheBust}` : LIVE25D_CACHE_QUERY;
  const fetchInit: RequestInit = {
    credentials: 'same-origin',
    cache: cacheBust ? 'reload' : 'no-cache',
  };

  const manifestRes = await fetch(`${LIVE25D_BASE_URL}/rig.json${manifestQuery}`, fetchInit);
  if (!manifestRes.ok) {
    throw new Error(`rig.json HTTP ${manifestRes.status}`);
  }
  const manifest = (await manifestRes.json()) as Live25DRigManifest;

  const baseQ = manifest.assetHash ? `?h=${encodeURIComponent(manifest.assetHash)}` : LIVE25D_CACHE_QUERY;
  const assetQ = cacheBust ? `${baseQ}&cb=${cacheBust}` : baseQ;

  const [meshRes, albedo, eyelids, iris, emission, cavity] = await Promise.all([
    fetch(`${LIVE25D_BASE_URL}/${manifest.meshFile}${assetQ}`, fetchInit),
    loadImage(`${LIVE25D_BASE_URL}/${manifest.textures.albedo}${assetQ}`),
    loadImage(`${LIVE25D_BASE_URL}/${manifest.textures.eyelids}${assetQ}`),
    loadImage(`${LIVE25D_BASE_URL}/${manifest.textures.iris}${assetQ}`),
    loadImage(`${LIVE25D_BASE_URL}/${manifest.textures.emission}${assetQ}`),
    loadImage(`${LIVE25D_BASE_URL}/${manifest.textures.cavity}${assetQ}`),
  ]);

  if (!meshRes.ok) {
    throw new Error(`${manifest.meshFile} HTTP ${meshRes.status}`);
  }
  const meshBuffer = await meshRes.arrayBuffer();

  if (!validateMeshBuffer(manifest, meshBuffer)) {
    throw new Error(
      `Live25D mesh length mismatch (manifest=${manifest.meshByteLength ?? manifest.sections.indices.byteOffset + manifest.sections.indices.byteLength}, actual=${meshBuffer.byteLength})`,
    );
  }

  return {
    manifest,
    meshBuffer,
    textures: { albedo, eyelids, iris, emission, cavity },
  };
}

export function preloadLive25DAssets(): Promise<Live25DDecodedAssets> {
  if (sharedAssetsResolved) return Promise.resolve(sharedAssetsResolved);
  if (sharedAssetsPromise) return sharedAssetsPromise;

  sharedAssetsPromise = (async () => {
    let decoded: Live25DDecodedAssets;
    try {
      decoded = await fetchLive25DAttempt();
    } catch {
      decoded = await fetchLive25DAttempt(String(Date.now()));
    }
    sharedAssetsResolved = decoded;
    return decoded;
  })().catch((err) => {
    sharedAssetsPromise = null;
    throw err;
  });

  return sharedAssetsPromise;
}

// ---------- WebGL1/WebGL2 Renderer Instance Bound to One Canvas ----------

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

function isPowerOfTwo(v: number): boolean {
  return v > 0 && (v & (v - 1)) === 0;
}

function createTexture(gl: WebGLRenderingContext, img: HTMLImageElement, unit: number): WebGLTexture {
  const tex = gl.createTexture();
  if (!tex) throw new Error('Unable to create WebGL texture');
  gl.activeTexture(gl.TEXTURE0 + unit);
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 1);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);

  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;
  if (isPowerOfTwo(w) && isPowerOfTwo(h)) {
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    const anisoExt =
      gl.getExtension('EXT_texture_filter_anisotropic') ||
      gl.getExtension('MOZ_EXT_texture_filter_anisotropic') ||
      gl.getExtension('WEBKIT_EXT_texture_filter_anisotropic');
    if (anisoExt) {
      const maxAniso = Number(gl.getParameter(anisoExt.MAX_TEXTURE_MAX_ANISOTROPY_EXT) || 1);
      gl.texParameterf(gl.TEXTURE_2D, anisoExt.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(4, maxAniso));
    }
  } else {
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  }
  return tex;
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

export class Live25DRenderer {
  private gl: WebGLRenderingContext;
  private mainProg: WebGLProgram;
  private fx: AxoEffects;
  private indexCount: number;
  private restHierarchy: BoneRestData[];
  private worldMatsScratch: Float32Array[];
  private boneRowsFloat = new Float32Array(34 * 12);
  private viewProjMat = new Float32Array(16);

  private buffers: WebGLBuffer[] = [];
  private textures: WebGLTexture[] = [];
  private indexBuffer: WebGLBuffer;

  private attrLocs: {
    pos: number;
    normal: number;
    uv: number;
    boneIdx: number;
    boneWeight: number;
    morphDelta: number;
    morphSlot: number;
  };

  private unif: {
    viewProj: WebGLUniformLocation | null;
    boneRows: WebGLUniformLocation | null;
    morphWeights: WebGLUniformLocation | null;
    texAlbedo: WebGLUniformLocation | null;
    texEyelids: WebGLUniformLocation | null;
    texIris: WebGLUniformLocation | null;
    texEmission: WebGLUniformLocation | null;
    texCavity: WebGLUniformLocation | null;
    gaze: WebGLUniformLocation | null;
    blink: WebGLUniformLocation | null;
    happy: WebGLUniformLocation | null;
    blush: WebGLUniformLocation | null;
    wavePhase: WebGLUniformLocation | null;
    pulseBase: WebGLUniformLocation | null;
    pulseAmp: WebGLUniformLocation | null;
    bioTint: WebGLUniformLocation | null;
    lightBias: WebGLUniformLocation | null;
  };

  private bufPos: WebGLBuffer;
  private bufNormal: WebGLBuffer;
  private bufUv: WebGLBuffer;
  private bufBoneIdx: WebGLBuffer;
  private bufBoneWeight: WebGLBuffer;
  private bufMorphDelta: WebGLBuffer;
  private bufMorphSlot: WebGLBuffer;

  private disposed = false;

  constructor(gl: WebGLRenderingContext, assets: Live25DDecodedAssets) {
    this.gl = gl;
    const { manifest, meshBuffer, textures } = assets;
    this.indexCount = manifest.indexCount;
    this.restHierarchy = buildBoneRestHierarchy(manifest.bones);
    this.worldMatsScratch = manifest.bones.map(() => new Float32Array(16));

    this.mainProg = linkProgram(
      gl,
      createVertexShader(manifest.landmarks),
      createFragmentShader(manifest.landmarks),
    );
    this.fx = new AxoEffects(gl);

    // Upload mesh sections from aligned ArrayBuffer
    const s = manifest.sections;
    const makeArrBuf = (sec: Live25DSection) => {
      const b = gl.createBuffer();
      if (!b) throw new Error('Unable to create mesh VBO');
      this.buffers.push(b);
      gl.bindBuffer(gl.ARRAY_BUFFER, b);
      gl.bufferData(gl.ARRAY_BUFFER, new Uint8Array(meshBuffer, sec.byteOffset, sec.byteLength), gl.STATIC_DRAW);
      return b;
    };

    this.bufPos = makeArrBuf(s.pos);
    this.bufNormal = makeArrBuf(s.normal);
    this.bufUv = makeArrBuf(s.uv);
    this.bufBoneIdx = makeArrBuf(s.boneIdx);
    this.bufBoneWeight = makeArrBuf(s.boneWeight);
    this.bufMorphDelta = makeArrBuf(s.morphDelta);
    this.bufMorphSlot = makeArrBuf(s.morphSlot);

    const idxBuf = gl.createBuffer();
    if (!idxBuf) throw new Error('Unable to create mesh IBO');
    this.indexBuffer = idxBuf;
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, idxBuf);
    gl.bufferData(
      gl.ELEMENT_ARRAY_BUFFER,
      new Uint16Array(meshBuffer, s.indices.byteOffset, s.indices.byteLength / 2),
      gl.STATIC_DRAW,
    );


    // Upload all 5 Pixar textures into texture units 0..4
    this.textures.push(createTexture(gl, textures.albedo, 0));
    this.textures.push(createTexture(gl, textures.eyelids, 1));
    this.textures.push(createTexture(gl, textures.iris, 2));
    this.textures.push(createTexture(gl, textures.emission, 3));
    this.textures.push(createTexture(gl, textures.cavity, 4));

    this.attrLocs = {
      pos: gl.getAttribLocation(this.mainProg, 'aPos'),
      normal: gl.getAttribLocation(this.mainProg, 'aNormal'),
      uv: gl.getAttribLocation(this.mainProg, 'aUv'),
      boneIdx: gl.getAttribLocation(this.mainProg, 'aBoneIdx'),
      boneWeight: gl.getAttribLocation(this.mainProg, 'aBoneWeight'),
      morphDelta: gl.getAttribLocation(this.mainProg, 'aMorphDelta'),
      morphSlot: gl.getAttribLocation(this.mainProg, 'aMorphSlot'),
    };

    this.unif = {
      viewProj: gl.getUniformLocation(this.mainProg, 'uViewProj'),
      boneRows: gl.getUniformLocation(this.mainProg, 'uBoneRows[0]'),
      morphWeights: gl.getUniformLocation(this.mainProg, 'uMorphWeights'),
      texAlbedo: gl.getUniformLocation(this.mainProg, 'uTexAlbedo'),
      texEyelids: gl.getUniformLocation(this.mainProg, 'uTexEyelids'),
      texIris: gl.getUniformLocation(this.mainProg, 'uTexIris'),
      texEmission: gl.getUniformLocation(this.mainProg, 'uTexEmission'),
      texCavity: gl.getUniformLocation(this.mainProg, 'uTexCavity'),
      gaze: gl.getUniformLocation(this.mainProg, 'uGaze'),
      blink: gl.getUniformLocation(this.mainProg, 'uBlink'),
      happy: gl.getUniformLocation(this.mainProg, 'uHappy'),
      blush: gl.getUniformLocation(this.mainProg, 'uBlush'),
      wavePhase: gl.getUniformLocation(this.mainProg, 'uWavePhase'),
      pulseBase: gl.getUniformLocation(this.mainProg, 'uPulseBase'),
      pulseAmp: gl.getUniformLocation(this.mainProg, 'uPulseAmp'),
      bioTint: gl.getUniformLocation(this.mainProg, 'uBioTint'),
      lightBias: gl.getUniformLocation(this.mainProg, 'uLightBias'),
    };

  }

  public render(
    canvasWidth: number,
    canvasHeight: number,
    pose: Live25DPoseParams,
    sparks: SparkParticle[],
    rings: RingPulse[],
  ): Live25DEvaluatedFrame {
    const evaluated = evaluateAxoFrame(pose);
    if (this.disposed) return evaluated;

    const gl = this.gl;
    gl.viewport(0, 0, canvasWidth, canvasHeight);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
    gl.frontFace(gl.CCW);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    computeSkinningMatrices(
      this.restHierarchy,
      evaluated.bonePoses,
      this.worldMatsScratch,
      this.boneRowsFloat,
    );

    buildViewProjMatrix(
      evaluated.camOffset[0],
      evaluated.camOffset[1],
      evaluated.camOffset[2],
      evaluated.camEuler[0],
      evaluated.camEuler[1],
      this.viewProjMat,
    );

    gl.useProgram(this.mainProg);

    // Bind mesh attributes
    const bindAttrib = (loc: number, buf: WebGLBuffer, size: number, type: number, normalized: boolean) => {
      if (loc < 0) return;
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, type, normalized, 0, 0);
    };

    bindAttrib(this.attrLocs.pos, this.bufPos, 3, gl.FLOAT, false);
    bindAttrib(this.attrLocs.normal, this.bufNormal, 3, gl.FLOAT, false);
    bindAttrib(this.attrLocs.uv, this.bufUv, 2, gl.FLOAT, false);
    bindAttrib(this.attrLocs.boneIdx, this.bufBoneIdx, 4, gl.UNSIGNED_BYTE, false);
    bindAttrib(this.attrLocs.boneWeight, this.bufBoneWeight, 4, gl.UNSIGNED_BYTE, true);
    bindAttrib(this.attrLocs.morphDelta, this.bufMorphDelta, 3, gl.FLOAT, false);
    bindAttrib(this.attrLocs.morphSlot, this.bufMorphSlot, 1, gl.UNSIGNED_BYTE, false);

    gl.uniformMatrix4fv(this.unif.viewProj, false, this.viewProjMat);
    gl.uniform4fv(this.unif.boneRows, this.boneRowsFloat);
    gl.uniform4f(
      this.unif.morphWeights,
      evaluated.morphWeights[0],
      evaluated.morphWeights[1],
      evaluated.morphWeights[2],
      evaluated.morphWeights[3],
    );

    gl.uniform1i(this.unif.texAlbedo, 0);
    gl.uniform1i(this.unif.texEyelids, 1);
    gl.uniform1i(this.unif.texIris, 2);
    gl.uniform1i(this.unif.texEmission, 3);
    gl.uniform1i(this.unif.texCavity, 4);

    for (let u = 0; u < 5; u++) {
      gl.activeTexture(gl.TEXTURE0 + u);
      gl.bindTexture(gl.TEXTURE_2D, this.textures[u] ?? null);
    }

    gl.uniform2f(this.unif.gaze, evaluated.gaze[0], evaluated.gaze[1]);
    gl.uniform1f(this.unif.blink, evaluated.blink);
    gl.uniform1f(this.unif.happy, evaluated.happy);
    gl.uniform1f(this.unif.blush, evaluated.blush);
    gl.uniform1f(this.unif.wavePhase, evaluated.wavePhase);
    gl.uniform1f(this.unif.pulseBase, evaluated.pulseBase);
    gl.uniform1f(this.unif.pulseAmp, evaluated.pulseAmp);
    gl.uniform3f(this.unif.bioTint, evaluated.bioTint[0], evaluated.bioTint[1], evaluated.bioTint[2]);
    gl.uniform2f(this.unif.lightBias, clamp(pose.posX, -1, 1), clamp(pose.posY, -1, 1));

    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.indexBuffer);
    gl.drawElements(gl.TRIANGLES, this.indexCount, gl.UNSIGNED_SHORT, 0);

    // Disable main attribs cleanly before FX overlay pass
    for (const loc of Object.values(this.attrLocs)) {
      if (loc >= 0) gl.disableVertexAttribArray(loc);
    }

    this.fx.render(canvasWidth, sparks, rings);

    return evaluated;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const gl = this.gl;
    for (const b of this.buffers) gl.deleteBuffer(b);
    this.buffers = [];
    gl.deleteBuffer(this.indexBuffer);
    for (const t of this.textures) gl.deleteTexture(t);
    this.textures = [];
    gl.deleteProgram(this.mainProg);
    this.fx.dispose();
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
