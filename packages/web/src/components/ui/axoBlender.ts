import { AxoEffects, linkProgram, type Live25DPoseParams, type SparkParticle, type RingPulse } from './mascot25dEngine';

const vertex = `
attribute vec3 position;
attribute vec3 normal;
uniform mat4 world;
uniform vec3 angles;
uniform vec2 offsetScale;
varying vec3 N;
mat2 rotation(float a) {
  return mat2(cos(a),sin(a),-sin(a),cos(a));
}
vec3 orient(vec3 v) {
  v.xy = rotation(angles.x) * v.xy;
  v.yz = rotation(angles.y) * v.yz;
  v.xz = rotation(angles.z) * v.xz;
  return v;
}
void main() {
  vec3 p = orient((world * vec4(position,1.)).xyz);
  // Inverse transpose for the non-uniform scale of the eyelids.
  vec3 x=world[0].xyz, y=world[1].xyz, z=world[2].xyz;
  N = orient(normalize(mat3(cross(y,z),cross(z,x),cross(x,y)) * normal));
  gl_Position = vec4((p.xz + vec2(0.,offsetScale.x))*offsetScale.y,p.y*.25,1.);
}
`;

const fragment = `
precision mediump float;
uniform float material;
uniform vec3 accent;
varying vec3 N;
void main() {
  vec3 n=normalize(N);
  float key=max(0.,dot(n,normalize(vec3(-.55,-.79,.84))));
  float fill=max(0.,dot(n,normalize(vec3(.89,-.75,.18))));
  float rim=max(0.,dot(n,normalize(vec3(.52,.46,.81))));
  float gloss=pow(max(0., dot(n,normalize(vec3(-.31,-1.,.48)))),26.);
  float softbox=pow(max(0., dot(n,normalize(vec3(.45,-1.,.1)))),16.);
  vec3 base=material<.5 ? vec3(.405,.946,.772) : vec3(.226,.8,.775);
  vec3 color=base*(.56+.408*key+.225*fill+.095*n.z);
  color+=vec3(.18,.33,.39)*rim*rim+vec3(.126)*gloss+.026*softbox+accent*(.2+rim);
  if (material>1.5) {
    color=vec3(.033,.069,.123)+.02*key+.07*rim;
    if (material<2.5) color+=.28*gloss+.106*softbox;
  }
  if (material>3.5) color=vec3(.9,.99,1.);
  gl_FragColor=vec4(color,1.);
}
`;

export const AXO_REACTIONS = [
  'hello', 'wink', 'yes', 'no', 'peek', 'shy', 'tickle', 'pet',
  'surprise', 'sneeze', 'ripple', 'stretch', 'jump', 'doubleJump', 'spin', 'flip',
  'orbit', 'dance', 'nap', 'wake', 'search', 'listen', 'hide', 'victory',
] as const;
export type AxoReaction = typeof AXO_REACTIONS[number];

// Little-endian Blender export. Each closed mesh has interleaved XYZ + normals,
// triangle indices and a column-major 3×4 affine transform per sample (signed Q13).
export function decodeAxo(data: ArrayBuffer) {
  const [count, frames, fps, duration, reactions] = new Uint32Array(data, 0, 5);
  if (count !== 12 || frames !== 300 || fps !== 60) throw new Error('Invalid Axo clip');
  if (duration !== 90 || reactions !== AXO_REACTIONS.length) throw new Error('Invalid Axo library');
  let offset = 20;
  const meshes = Array.from({ length: count }, () => {
    const header = new Uint32Array(data, offset, 3);
    const material = header[0]!, vertices = header[1]!, elements = header[2]!;
    offset += 12;
    if (material > 4 || !vertices || vertices > 65535 || !elements || elements % 6) {
      throw new Error('Invalid Axo mesh');
    }
    const geometry = new Float32Array(data, offset, vertices * 6);
    offset += geometry.byteLength;
    const indices = new Uint16Array(data, offset, elements);
    offset += indices.byteLength;
    return { material, geometry, indices };
  });
  if (offset + (frames + duration * reactions) * count * 24 !== data.byteLength) throw new Error('Incomplete Axo animation');
  return { meshes, frames, fps, duration, poses: new Int16Array(data, offset) };
}

type Clip = ReturnType<typeof decodeAxo>;
let cached: Clip | null = null;
let pending: Promise<Clip> | null = null;

export function getCachedAxo() { return cached; }

export function preloadAxo() {
  return pending ??= fetch('/mascot/axo-mint-v2.bin')
    .then(response => {
      if (!response.ok) throw new Error('Axo unavailable');
      return response.arrayBuffer();
    })
    .then(data => (cached = decodeAxo(data)))
    .catch(error => { pending = null; throw error; });
}

export class AxoRenderer {
  private program: WebGLProgram;
  private fx: AxoEffects;
  private position: number;
  private normal: number;
  private uniforms: Record<'world' | 'material' | 'angles' | 'offsetScale' | 'accent', WebGLUniformLocation | null>;
  private parts: { material: number; vbo: WebGLBuffer; ibo: WebGLBuffer; count: number }[] = [];
  private world = new Float32Array(16);
  private time = 0;
  private rest = 0;
  private action: AxoReaction | null = null;
  private queued: AxoReaction | null = null;
  private elapsed = 0;

  // Preserve complete rotations when the user clicks in the middle of a spin.
  play(action: AxoReaction, priority = true) {
    if (this.action && this.elapsed > 5) {
      if (priority) this.queued = action;
      return;
    }
    if (this.action && !priority) return;
    this.action = action;
    this.elapsed = 0;
  }

  get reaction() { return this.action; }

  constructor(private gl: WebGLRenderingContext, private clip: Clip) {
    const program = this.program = linkProgram(gl, vertex, fragment);
    this.position = gl.getAttribLocation(program, 'position');
    this.normal = gl.getAttribLocation(program, 'normal');
    const loc = (name: string) => gl.getUniformLocation(program, name);
    this.uniforms = { world: loc('world'), material: loc('material'), angles: loc('angles'),
      offsetScale: loc('offsetScale'), accent: loc('accent') };
    this.fx = new AxoEffects(gl);
    for (const { material, geometry, indices } of clip.meshes) {
      const vbo = gl.createBuffer(), ibo = gl.createBuffer();
      if (!vbo || !ibo) {
        gl.deleteBuffer(vbo);
        gl.deleteBuffer(ibo);
        this.dispose();
        throw new Error('Axo buffer allocation failed');
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      gl.bufferData(gl.ARRAY_BUFFER, geometry, gl.STATIC_DRAW);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
      this.parts.push({ material, vbo, ibo, count: indices.length });
    }
  }

  render(width: number, height: number, p: Live25DPoseParams, sparks: SparkParticle[], rings: RingPulse[]) {
    const { gl, program, uniforms, world, parts, clip } = this;
    const hide = p.privacyBlend;
    this.rest += (Number(p.state === 'sleeping') - this.rest) * (1 - Math.exp(-7 * p.dt));
    const quiet = Math.max(this.rest, hide);
    this.time = (this.time + p.dt * clip.fps * (1 - .85 * quiet)) % clip.frames;
    const current = Math.floor(this.time), next = (current + 1) % clip.frames;
    const blend = this.time - current;
    if (p.mood === 'privacy') this.queued = null;
    if (this.action) {
      this.elapsed += p.dt * clip.fps;
      if (this.elapsed >= clip.duration) {
        this.action = this.queued;
        this.queued = null;
        this.elapsed = 0;
      }
    }
    const startFrame = this.action ? clip.frames + AXO_REACTIONS.indexOf(this.action) * clip.duration : 0;
    const frame = Math.min(clip.duration - 1, this.elapsed);
    const first = Math.floor(frame);
    const last = Math.min(clip.duration - 1, first + 1);
    const fade = Math.max(0, Math.min(1, frame / 9, (clip.duration - 1 - frame) / 9));
    const weight = fade * fade * (3 - 2 * fade);
    const wave = Math.max(0, p.waveProgress);
    const greet = Math.sin(wave * Math.PI);
    const energy = Math.max(p.hoverEnergy * .28, p.petEnergy * .4, greet * .45, (p.clickCombo ?? 0) * .45);
    const lift = .095 * energy + .04 * (p.alertImpulse ?? 0);
    const tilt = .06 * p.curiousEnergy;
    const yaw = .31 * p.posX * (1 - quiet) + .63 * hide;
    const pitch = .21 * p.posY * (1 - quiet) + .23 * quiet + .09 * (p.keystrokeImpulse ?? 0);
    gl.viewport(0, 0, width, height);
    gl.enable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.useProgram(program);
    gl.uniform3f(uniforms.angles, yaw, pitch, tilt);
    gl.uniform2f(uniforms.offsetScale, lift, 1 / (2.23 + .19 * energy + .08 * Math.abs(p.posY)));
    const tint = p.accentTint;
    const intensity = .12 * Math.max(energy, p.alertImpulse ?? 0, p.mood === 'loading' ? .55 : 0);
    gl.uniform3f(uniforms.accent, (tint?.[0] ?? 0) * intensity, (tint?.[1] ?? 0) * intensity, (tint?.[2] ?? 0) * intensity);
    gl.enableVertexAttribArray(this.position);
    gl.enableVertexAttribArray(this.normal);
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i]!;
      const a = (current * parts.length + i) * 12, b = (next * parts.length + i) * 12;
      const c = ((startFrame + first) * parts.length + i) * 12;
      const d = ((startFrame + last) * parts.length + i) * 12;
      for (let j = 0; j < 12; j++) {
        const idle = clip.poses[a + j]! * (1 - blend) + clip.poses[b + j]! * blend;
        let sample = idle;
        if (weight > 0) {
          const active = clip.poses[c + j]! * (1 - frame + first) + clip.poses[d + j]! * (frame - first);
          sample += weight * (active - idle);
        }
        world[j + Math.floor(j / 3)] = sample / 8192;
      }
      world[15] = 1;
      const closed = Math.max(hide, this.rest * (1 - weight), p.blink * (1 - weight));
      if (part.material === 4) {
        if (closed > .48 || Math.hypot(world[8]!, world[9]!, world[10]!) < .5) continue;
        // The glints follow the eye's local Z scale during interactive blinks.
        for (let j = 0; j < 3; j++) world[12 + j] = world[12 + j]! - world[8 + j]! * .072 * .84 * closed;
      }
      if (part.material === 2 && closed > 0) {
        const scale = Math.hypot(world[8]!, world[9]!, world[10]!);
        const shrink = Math.min(1, (1 - .84 * closed) / scale);
        for (let j = 8; j < 11; j++) world[j] = world[j]! * shrink;
      }
      gl.uniformMatrix4fv(uniforms.world, false, world);
      gl.uniform1f(uniforms.material, part.material);
      gl.bindBuffer(gl.ARRAY_BUFFER, part.vbo);
      gl.vertexAttribPointer(this.position, 3, gl.FLOAT, false, 24, 0);
      gl.vertexAttribPointer(this.normal, 3, gl.FLOAT, false, 24, 12);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, part.ibo);
      gl.drawElements(gl.TRIANGLES, part.count, gl.UNSIGNED_SHORT, 0);
    }
    gl.disableVertexAttribArray(this.position);
    gl.disableVertexAttribArray(this.normal);
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    this.fx.render(width, sparks, rings);
  }

  dispose() {
    for (const { vbo, ibo } of this.parts) {
      this.gl.deleteBuffer(vbo);
      this.gl.deleteBuffer(ibo);
    }
    this.parts.length = 0;
    this.gl.deleteProgram(this.program);
    this.fx.dispose();
  }
}
