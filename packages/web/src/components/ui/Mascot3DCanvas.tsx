import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import type {
  MascotFormMood,
  MascotPointerNorm,
  MascotPulseMeta,
  MascotState,
} from './Mascot';

export interface Mascot3DCanvasProps {
  state: MascotState;
  formMood?: MascotFormMood;
  interactive?: boolean;
  pointerNorm?: MascotPointerNorm | null;
  onPulse?: (meta: MascotPulseMeta) => void;
  onFallback?: () => void;
  onDragChange?: (dragging: boolean) => void;
}

const GLB_URL = '/mascot/axo-3d.glb?v=6';
const POSTER_URL = '/mascot/axo-poster.webp?v=5';

const WORLD_X = new THREE.Vector3(1, 0, 0);
const WORLD_Y = new THREE.Vector3(0, 1, 0);
const IDENTITY_QUAT = new THREE.Quaternion();

const DRAG_SENSITIVITY = 0.0082;
const DRAG_THRESHOLD_PX = 6;
const INERTIA_DAMPING_60FPS = 0.91;
const BLINK_CLOSED_RAD = 0.908; // +52deg top / -52deg bot validated zero-clipping in axo-3d.glb
const ROTATE_HINT_THRESHOLD_DEG = 12;

interface BoneRecord {
  bone: THREE.Bone;
  restQuat: THREE.Quaternion;
  restPos: THREE.Vector3;
}

interface SparkParticle {
  mesh: THREE.Mesh;
  vel: THREE.Vector3;
  age: number;
  life: number;
}

function canUseWebGL(): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false;
  if (typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent)) return false;
  if (typeof WebGLRenderingContext === 'undefined') return false;
  try {
    const probe = document.createElement('canvas');
    const ctx =
      probe.getContext('webgl2', { alpha: true }) ||
      probe.getContext('webgl', { alpha: true });
    if (!ctx) return false;
    const ext = ctx.getExtension('WEBGL_lose_context');
    ext?.loseContext();
    return true;
  } catch {
    return false;
  }
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function wrapDeg(deg: number): number {
  let d = ((deg + 180) % 360 + 360) % 360 - 180;
  if (d === -180) d = 180;
  return Math.round(d);
}

export function Mascot3DCanvas({
  state,
  formMood = 'idle',
  interactive = true,
  pointerNorm,
  onPulse,
  onFallback,
  onDragChange,
}: Mascot3DCanvasProps) {
  const { t } = useTranslation(['common']);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const canvasHostRef = useRef<HTMLDivElement>(null);

  const [isLoaded, setIsLoaded] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [hasInteracted, setHasInteracted] = useState(false);
  const [isRotated, setIsRotated] = useState(false);

  // Live prop refs so the 60fps Three.js loop never tears down on prop updates
  const stateRef = useRef<MascotState>(state);
  const formMoodRef = useRef<MascotFormMood>(formMood);
  const interactiveRef = useRef<boolean>(interactive);
  const pointerNormRef = useRef<MascotPointerNorm | null | undefined>(pointerNorm);
  const onPulseRef = useRef(onPulse);
  const onFallbackRef = useRef(onFallback);
  const onDragChangeRef = useRef(onDragChange);

  useEffect(() => {
    stateRef.current = state;
  }, [state]);
  useEffect(() => {
    pointerNormRef.current = pointerNorm;
  }, [pointerNorm]);
  useEffect(() => {
    interactiveRef.current = interactive;
  }, [interactive]);
  useEffect(() => {
    onPulseRef.current = onPulse;
  }, [onPulse]);
  useEffect(() => {
    onFallbackRef.current = onFallback;
  }, [onFallback]);
  useEffect(() => {
    onDragChangeRef.current = onDragChange;
  }, [onDragChange]);

  // Imperative actions exposed from the WebGL engine closure to React handlers
  const engineApiRef = useRef<{
    triggerWave: (emitPulse: boolean) => void;
    triggerReset: (celebrateSpin: boolean) => void;
    nudgeOrientation: (dYaw: number, dPitch: number) => void;
    setHovered: (hovered: boolean) => void;
    addPetMotion: (speed: number) => void;
    isDragging: () => boolean;
    beginDrag: (x: number, y: number) => void;
    moveDrag: (x: number, y: number) => boolean;
    endDrag: (commitClickIfStationary: boolean) => void;
  } | null>(null);

  // Trigger happy celebration wave automatically when formMood enters 'success'
  const prevFormMoodRef = useRef<MascotFormMood>(formMood);
  useEffect(() => {
    formMoodRef.current = formMood;
    if (formMood === 'success' && prevFormMoodRef.current !== 'success') {
      engineApiRef.current?.triggerWave(false);
    }
    prevFormMoodRef.current = formMood;
  }, [formMood]);

  useEffect(() => {
    const wrapper = wrapperRef.current;
    const host = canvasHostRef.current;
    if (!wrapper || !host) return;

    if (!canUseWebGL()) {
      onFallbackRef.current?.();
      return;
    }

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        alpha: true,
        antialias: true,
        powerPreference: 'high-performance',
        premultipliedAlpha: true,
      });
    } catch {
      onFallbackRef.current?.();
      return;
    }

    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.setClearColor(0x000000, 0);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));

    const canvas = renderer.domElement;
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    canvas.style.display = 'block';
    canvas.style.pointerEvents = 'none';
    canvas.setAttribute('aria-hidden', 'true');
    canvas.setAttribute('data-mascot', 'webgl-canvas');
    host.appendChild(canvas);

    const scene = new THREE.Scene();

    // 100% procedural RoomEnvironment PMREM (zero external requests, CSP compliant)
    const pmremGenerator = new THREE.PMREMGenerator(renderer);
    const roomEnv = new RoomEnvironment();
    const envRT = pmremGenerator.fromScene(roomEnv, 0.04);
    scene.environment = envRT.texture;
    scene.environmentIntensity = 0.65;
    roomEnv.dispose();

    const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 30);
    camera.position.set(0, 0.08, 4.35);
    camera.lookAt(0, 0.05, 0);

    // 3-point cinema lighting + pulsing ChestCore + dynamic cursor highlight PointLight
    const hemiLight = new THREE.HemisphereLight(0xcfe8ff, 0x161d3a, 0.65);
    scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight(0xd6ecff, 2.25);
    keyLight.position.set(2.4, 3.2, 3.8);
    scene.add(keyLight);

    const fillLight = new THREE.DirectionalLight(0x394688, 1.15);
    fillLight.position.set(-3.0, 0.8, 2.2);
    scene.add(fillLight);

    const rimCyan = new THREE.DirectionalLight(0x4cd8ff, 1.85);
    rimCyan.position.set(-2.3, 2.1, -3.2);
    scene.add(rimCyan);

    const rimViolet = new THREE.DirectionalLight(0xa78bfa, 1.45);
    rimViolet.position.set(2.4, 1.3, -3.0);
    scene.add(rimViolet);

    const pointerLight = new THREE.PointLight(0xa8ecff, 1.35, 5.2, 1.6);
    pointerLight.position.set(0, 0.35, 2.5);
    scene.add(pointerLight);

    // Root hierarchy: floatGroup (bob/hop) -> trackballGroup (360° userQuat) -> modelContainer (centered)
    const floatGroup = new THREE.Group();
    const trackballGroup = new THREE.Group();
    const modelContainer = new THREE.Group();
    floatGroup.add(trackballGroup);
    trackballGroup.add(modelContainer);
    scene.add(floatGroup);

    const chestLight = new THREE.PointLight(0x40ecff, 1.15, 2.6, 1.8);
    chestLight.position.set(0, -0.05, 0.42);
    trackballGroup.add(chestLight);

    // Ephemeral 3D spark particles (strictly hidden when idle -> ZERO particles at rest)
    const sparkGroup = new THREE.Group();
    scene.add(sparkGroup);
    const sparkGeom = new THREE.IcosahedronGeometry(0.032, 0);
    const sparkMatCyan = new THREE.MeshBasicMaterial({
      color: 0x67e8f9,
      transparent: true,
      opacity: 0.95,
    });
    const sparkMatViolet = new THREE.MeshBasicMaterial({
      color: 0xc4b5fd,
      transparent: true,
      opacity: 0.95,
    });
    const sparks: SparkParticle[] = [];
    for (let i = 0; i < 12; i++) {
      const mesh = new THREE.Mesh(sparkGeom, i % 2 === 0 ? sparkMatCyan : sparkMatViolet);
      mesh.visible = false;
      sparkGroup.add(mesh);
      sparks.push({
        mesh,
        vel: new THREE.Vector3(),
        age: 1,
        life: 0.6,
      });
    }

    const spawnSparks = () => {
      for (let i = 0; i < sparks.length; i++) {
        const sp = sparks[i]!;
        const theta = (i / sparks.length) * Math.PI * 2 + (i % 3) * 0.14;
        const elev = ((i % 4) - 1.5) * 0.36;
        const speed = 1.15 + (i % 3) * 0.32;
        sp.mesh.position.set(
          Math.cos(theta) * 0.22,
          0.05 + elev * 0.18,
          Math.sin(theta) * 0.22 + 0.15,
        );
        sp.vel.set(
          Math.cos(theta) * speed,
          0.35 + elev * speed * 0.7,
          Math.sin(theta) * speed * 0.75,
        );
        sp.age = 0;
        sp.life = 0.52 + (i % 3) * 0.12;
        sp.mesh.scale.setScalar(1);
        sp.mesh.visible = true;
      }
    };

    // Rig state & materials
    const bones = new Map<string, BoneRecord>();
    const gillMaterials: THREE.MeshStandardMaterial[] = [];
    const baseGillEmissive = new Map<THREE.MeshStandardMaterial, number>();

    // Trackball 360° H+V quaternion state (zero gimbal lock)
    const userQuat = new THREE.Quaternion();
    let velYaw = 0;
    let velPitch = 0;
    let dragging = false;
    let dragStartX = 0;
    let dragStartY = 0;
    let dragLastX = 0;
    let dragLastY = 0;
    let dragMoved = false;

    // Reset / Double-click celebratory spin state
    let resetAnim: {
      elapsed: number;
      duration: number;
      startQuat: THREE.Quaternion;
      celebrateSpin: boolean;
    } | null = null;

    // Interaction & organic life state
    let hovered = false;
    let hoverGlow = 0;
    let petEnergy = 0;
    let waveTimer = 0; // >0 while waving (counts down from WAVE_DURATION)
    const WAVE_DURATION = 1.15;
    let chestPulse = 0;

    // Blink scheduler (2.8s - 4.8s organic asymmetric blinks)
    let blinkCountdown = 2.4;
    let blinkProgress = -1; // >=0 while blinking (0..0.19s)
    const BLINK_DURATION = 0.19;

    // Global screen pointer (x in [-1..1] right+, y in [-1..1] up+)
    let targetMouseX = 0;
    let targetMouseY = 0;
    let smoothMouseX = 0;
    let smoothMouseY = 0;
    let smoothHeadYaw = 0;
    let smoothHeadPitch = 0;
    let smoothHeadRoll = 0;
    let smoothEyeYaw = 0;
    let smoothEyePitch = 0;
    let gillLagYaw = 0;
    let gillLagPitch = 0;

    // Telemetry cache to avoid unnecessary DOM writes / React state churn
    let lastYawStr = '0';
    let lastPitchStr = '0';
    let lastRotatedFlag = false;

    // Scratch math objects (zero per-frame GC allocations)
    const tmpQuatA = new THREE.Quaternion();
    const tmpQuatB = new THREE.Quaternion();
    const tmpInvQuat = new THREE.Quaternion();
    const tmpEuler = new THREE.Euler(0, 0, 0, 'YXZ');
    const tmpBoneEuler = new THREE.Euler(0, 0, 0, 'XYZ');
    const tmpWorldDir = new THREE.Vector3();
    const tmpLocalDir = new THREE.Vector3();

    const applyBoneDelta = (name: string, rx: number, ry: number, rz: number) => {
      const rec = bones.get(name);
      if (!rec) return;
      tmpBoneEuler.set(rx, ry, rz, 'XYZ');
      tmpQuatA.setFromEuler(tmpBoneEuler);
      rec.bone.quaternion.copy(rec.restQuat).multiply(tmpQuatA);
    };

    const syncTelemetry = () => {
      tmpEuler.setFromQuaternion(userQuat, 'YXZ');
      const yawDeg = wrapDeg(THREE.MathUtils.radToDeg(tmpEuler.y));
      const pitchDeg = wrapDeg(THREE.MathUtils.radToDeg(tmpEuler.x));
      const yawStr = String(yawDeg);
      const pitchStr = String(pitchDeg);
      if (yawStr !== lastYawStr) {
        wrapper.dataset.mascotYaw = yawStr;
        lastYawStr = yawStr;
      }
      if (pitchStr !== lastPitchStr) {
        wrapper.dataset.mascotPitch = pitchStr;
        lastPitchStr = pitchStr;
      }
      const angleFromFront =
        2 * Math.acos(Math.min(1, Math.abs(userQuat.w))) * (180 / Math.PI);
      const rotatedNow = angleFromFront > ROTATE_HINT_THRESHOLD_DEG;
      if (rotatedNow !== lastRotatedFlag) {
        lastRotatedFlag = rotatedNow;
        setIsRotated(rotatedNow);
      }
    };

    wrapper.dataset.mascotYaw = '0';
    wrapper.dataset.mascotPitch = '0';

    const resize = () => {
      const rect = wrapper.getBoundingClientRect();
      const w = Math.max(1, Math.round(rect.width));
      const h = Math.max(1, Math.round(rect.height));
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    };
    resize();

    let disposed = false;
    let isVisible = true;
    let rafId = 0;
    let lastNow = performance.now();

    const onContextLost = (e: Event) => {
      e.preventDefault();
      if (rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
      if (!disposed) {
        onFallbackRef.current?.();
      }
    };
    canvas.addEventListener('webglcontextlost', onContextLost, false);

    // Passive window pointermove for global mouse follow
    const handleWindowPointerMove = (e: PointerEvent) => {
      if (disposed || dragging) return;
      const rect = wrapper.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const spanX = Math.max(240, window.innerWidth * 0.42);
      const spanY = Math.max(220, window.innerHeight * 0.42);
      targetMouseX = Math.max(-1, Math.min(1, (e.clientX - cx) / spanX));
      targetMouseY = Math.max(-1, Math.min(1, -(e.clientY - cy) / spanY));
    };
    window.addEventListener('pointermove', handleWindowPointerMove, { passive: true });

    // Load the verified Full-360° Pixar GLB
    const loader = new GLTFLoader();
    loader.load(
      GLB_URL,
      (gltf) => {
        if (disposed) return;
        const root = gltf.scene;

        // Center model visually around its bounding box so 360° H+V spin stays balanced
        root.updateMatrixWorld(true);
        const bbox = new THREE.Box3().setFromObject(root);
        const center = bbox.getCenter(new THREE.Vector3());
        const size = bbox.getSize(new THREE.Vector3());
        const maxDim = Math.max(size.x, size.y, size.z) || 1.8;
        const targetScale = 1.95 / maxDim;
        root.scale.setScalar(targetScale);
        root.position.set(
          -center.x * targetScale,
          -center.y * targetScale + 0.04,
          -center.z * targetScale * 0.55,
        );
        modelContainer.add(root);

        root.traverse((obj) => {
          if ((obj as THREE.Bone).isBone) {
            const b = obj as THREE.Bone;
            bones.set(b.name, {
              bone: b,
              restQuat: b.quaternion.clone(),
              restPos: b.position.clone(),
            });
          }
          if ((obj as THREE.Mesh).isMesh) {
            const mesh = obj as THREE.Mesh;
            mesh.frustumCulled = false; // prevent SkinnedMesh frustum culling during 360° flips
            const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
            for (const m of mats) {
              if (m instanceof THREE.MeshStandardMaterial) {
                if (mesh.name.toLowerCase().includes('gill')) {
                  gillMaterials.push(m);
                  baseGillEmissive.set(m, m.emissiveIntensity || 0.74);
                }
              }
            }
          }
        });

        setIsLoaded(true);
      },
      undefined,
      () => {
        if (!disposed) {
          onFallbackRef.current?.();
        }
      },
    );

    engineApiRef.current = {
      triggerWave(emitPulse: boolean) {
        waveTimer = WAVE_DURATION;
        chestPulse = 1.0;
        spawnSparks();
        if (emitPulse) {
          onPulseRef.current?.({ source: 'click' });
        }
      },
      triggerReset(celebrateSpin: boolean) {
        velYaw = 0;
        velPitch = 0;
        resetAnim = {
          elapsed: 0,
          duration: celebrateSpin ? 0.76 : 0.48,
          startQuat: userQuat.clone(),
          celebrateSpin,
        };
        if (celebrateSpin) {
          chestPulse = 0.85;
          spawnSparks();
        }
      },
      nudgeOrientation(dYaw: number, dPitch: number) {
        resetAnim = null;
        tmpQuatA.setFromAxisAngle(WORLD_Y, dYaw * 0.45);
        tmpQuatB.setFromAxisAngle(WORLD_X, dPitch * 0.45);
        userQuat.premultiply(tmpQuatA).premultiply(tmpQuatB).normalize();
        velYaw += dYaw * 0.14;
        velPitch += dPitch * 0.14;
        setHasInteracted(true);
        syncTelemetry();
      },
      setHovered(next: boolean) {
        hovered = next;
      },
      addPetMotion(speed: number) {
        if (speed > 14) {
          petEnergy = Math.min(1, petEnergy + Math.min(0.28, speed * 0.0055));
        }
      },
      isDragging() {
        return dragging;
      },
      beginDrag(x: number, y: number) {
        resetAnim = null;
        dragging = true;
        dragStartX = x;
        dragStartY = y;
        dragLastX = x;
        dragLastY = y;
        dragMoved = false;
        velYaw = 0;
        velPitch = 0;
        setIsDragging(true);
        onDragChangeRef.current?.(true);
      },
      moveDrag(x: number, y: number) {
        if (!dragging) return false;
        const dx = x - dragLastX;
        const dy = y - dragLastY;
        dragLastX = x;
        dragLastY = y;

        if (!dragMoved && Math.hypot(x - dragStartX, y - dragStartY) > DRAG_THRESHOLD_PX) {
          dragMoved = true;
          setHasInteracted(true);
        }

        const stepY = dx * DRAG_SENSITIVITY;
        const stepX = dy * DRAG_SENSITIVITY;
        tmpQuatA.setFromAxisAngle(WORLD_Y, stepY);
        tmpQuatB.setFromAxisAngle(WORLD_X, stepX);
        userQuat.premultiply(tmpQuatA).premultiply(tmpQuatB).normalize();

        velYaw = velYaw * 0.35 + stepY * 0.65;
        velPitch = velPitch * 0.35 + stepX * 0.65;
        syncTelemetry();
        return dragMoved;
      },
      endDrag(commitClickIfStationary: boolean) {
        if (!dragging) return;
        const wasDrag = dragMoved;
        dragging = false;
        setIsDragging(false);
        onDragChangeRef.current?.(false);
        if (!wasDrag && commitClickIfStationary) {
          waveTimer = WAVE_DURATION;
          chestPulse = 1.0;
          spawnSparks();
          onPulseRef.current?.({ source: 'click' });
        }
      },
    };

    const tick = (now: number) => {
      rafId = 0;
      if (disposed || !isVisible || document.hidden) return;

      const dt = Math.min(0.05, Math.max(0.001, (now - lastNow) / 1000));
      lastNow = now;
      const t = now * 0.001;

      const curState = stateRef.current;
      const curMood = formMoodRef.current;

      // Combine external pointerNorm (when supplied) with passive window pointer
      const extPtr = pointerNormRef.current;
      const desiredMx = extPtr ? extPtr.x : targetMouseX;
      const desiredMy = extPtr ? -extPtr.y : targetMouseY;
      const mouseLerp = 1 - Math.exp(-dt * 9);
      smoothMouseX += (desiredMx - smoothMouseX) * mouseLerp;
      smoothMouseY += (desiredMy - smoothMouseY) * mouseLerp;

      // Trackball inertia or smooth reset/spin slerp
      if (resetAnim) {
        resetAnim.elapsed += dt;
        const p = Math.min(1, resetAnim.elapsed / resetAnim.duration);
        const eased = 1 - Math.pow(1 - p, 3);
        userQuat.copy(resetAnim.startQuat).slerp(IDENTITY_QUAT, eased);
        if (resetAnim.celebrateSpin) {
          tmpQuatA.setFromAxisAngle(WORLD_Y, eased * Math.PI * 2);
          trackballGroup.quaternion.copy(userQuat).premultiply(tmpQuatA);
        } else {
          trackballGroup.quaternion.copy(userQuat);
        }
        if (p >= 1) {
          userQuat.copy(IDENTITY_QUAT);
          trackballGroup.quaternion.copy(IDENTITY_QUAT);
          resetAnim = null;
        }
      } else {
        if (!dragging && (Math.abs(velYaw) > 0.0001 || Math.abs(velPitch) > 0.0001)) {
          tmpQuatA.setFromAxisAngle(WORLD_Y, velYaw);
          tmpQuatB.setFromAxisAngle(WORLD_X, velPitch);
          userQuat.premultiply(tmpQuatA).premultiply(tmpQuatB).normalize();
          const damp = Math.pow(INERTIA_DAMPING_60FPS, dt * 60);
          velYaw *= damp;
          velPitch *= damp;
          if (Math.abs(velYaw) < 0.00015) velYaw = 0;
          if (Math.abs(velPitch) < 0.00015) velPitch = 0;
        }
        trackballGroup.quaternion.copy(userQuat);
      }

      syncTelemetry();

      // Hover glow & petting decay
      const targetHover = hovered ? 1 : 0;
      hoverGlow += (targetHover - hoverGlow) * (1 - Math.exp(-dt * 7));
      petEnergy = Math.max(0, petEnergy - dt * 0.9);
      chestPulse = Math.max(0, chestPulse - dt * 1.45);
      if (waveTimer > 0) waveTimer = Math.max(0, waveTimer - dt);

      // Update dynamic cursor point light for moving glossy highlights on eyes/cheeks/gills
      pointerLight.position.set(
        smoothMouseX * 2.2,
        smoothMouseY * 1.65 + 0.25,
        2.35,
      );
      pointerLight.intensity = 1.2 + hoverGlow * 0.45 + chestPulse * 0.4;

      // Update ChestCore pulsing light & state/formMood color
      const breathWave = Math.sin(t * 1.85);
      if (curMood === 'success' || curState === 'excited') {
        chestLight.color.setHex(0x5eeab4);
        rimCyan.color.setHex(0x5eeab4);
      } else if (curMood === 'privacy' || curState === 'sleeping') {
        chestLight.color.setHex(0xa78bfa);
        rimCyan.color.setHex(0x818cf8);
      } else {
        chestLight.color.setHex(0x40ecff);
        rimCyan.color.setHex(0x4cd8ff);
      }
      const moodChestBoost =
        curMood === 'watching' ? 0.28 : curMood === 'privacy' ? -0.35 : curMood === 'success' ? 0.55 : 0;
      chestLight.intensity = Math.max(
        0.55,
        1.1 + breathWave * 0.22 + chestPulse * 1.55 + hoverGlow * 0.35 + moodChestBoost,
      );

      // Hover / petting emissive boost on AxoGills
      for (const mat of gillMaterials) {
        const base = baseGillEmissive.get(mat) ?? 0.74;
        mat.emissiveIntensity = base + hoverGlow * 0.42 + petEnergy * 0.48 + chestPulse * 0.52;
      }

      // 360° Quaternion-compensated gaze direction in Axo's local frame
      tmpWorldDir.set(smoothMouseX * 0.92, smoothMouseY * 0.68, 1.42).normalize();
      tmpInvQuat.copy(userQuat).invert();
      tmpLocalDir.copy(tmpWorldDir).applyQuaternion(tmpInvQuat);

      // Gracefully attenuate gaze when Axo is rotated away (back facing camera: z < -0.25)
      const frontWeight = smoothstep(-0.25, 0.35, tmpLocalDir.z);
      const safeZ = Math.max(0.28, tmpLocalDir.z);
      let goalHeadYaw =
        THREE.MathUtils.clamp(Math.atan2(tmpLocalDir.x, safeZ), -0.42, 0.42) * frontWeight;
      let goalHeadPitch =
        THREE.MathUtils.clamp(
          -Math.atan2(tmpLocalDir.y, Math.hypot(tmpLocalDir.x, safeZ)),
          -0.28,
          0.28,
        ) * frontWeight;
      let goalHeadRoll = -goalHeadYaw * 0.14;

      // Apply formMood posture overlays
      if (curMood === 'watching') {
        goalHeadYaw = goalHeadYaw * 0.55 - 0.22;
        goalHeadPitch = goalHeadPitch * 0.55 + 0.04;
        goalHeadRoll += 0.08;
      } else if (curMood === 'privacy') {
        goalHeadYaw = goalHeadYaw * 0.25 + 0.12;
        goalHeadPitch = 0.26;
        goalHeadRoll -= 0.05;
      } else if (curMood === 'success') {
        goalHeadPitch = -0.10;
      } else if (curState === 'sleeping') {
        goalHeadYaw *= 0.2;
        goalHeadPitch = 0.16;
      }

      // Petting happy wiggle overlay
      if (petEnergy > 0.02) {
        goalHeadRoll += Math.sin(t * 14) * 0.14 * petEnergy;
        goalHeadYaw += Math.cos(t * 10) * 0.08 * petEnergy;
      }

      const headLerp = 1 - Math.exp(-dt * 8.5);
      smoothHeadYaw += (goalHeadYaw - smoothHeadYaw) * headLerp;
      smoothHeadPitch += (goalHeadPitch - smoothHeadPitch) * headLerp;
      smoothHeadRoll += (goalHeadRoll - smoothHeadRoll) * headLerp;

      const eyeLerp = 1 - Math.exp(-dt * 15);
      const goalEyeYaw = THREE.MathUtils.clamp(goalHeadYaw * 0.65, -0.24, 0.24);
      const goalEyePitch = THREE.MathUtils.clamp(goalHeadPitch * 0.65, -0.18, 0.18);
      smoothEyeYaw += (goalEyeYaw - smoothEyeYaw) * eyeLerp;
      smoothEyePitch += (goalEyePitch - smoothEyePitch) * eyeLerp;

      // Organic asymmetric blink scheduler (2.8s - 4.8s)
      let blinkL = 0;
      let blinkR = 0;
      if (curState === 'sleeping') {
        blinkL = 0.86;
        blinkR = 0.86;
      } else {
        if (blinkProgress >= 0) {
          blinkProgress += dt;
          const pL = Math.min(1, blinkProgress / BLINK_DURATION);
          const pR = Math.min(1, Math.max(0, (blinkProgress - 0.016) / BLINK_DURATION));
          blinkL = Math.sin(pL * Math.PI);
          blinkR = Math.sin(pR * Math.PI);
          if (blinkProgress >= BLINK_DURATION + 0.02) {
            blinkProgress = -1;
            blinkCountdown = 2.8 + Math.random() * 2.0;
          }
        } else {
          blinkCountdown -= dt;
          if (blinkCountdown <= 0) {
            blinkProgress = 0;
          }
        }
        if (curMood === 'privacy') {
          blinkL = Math.max(blinkL, 0.56);
          blinkR = Math.max(blinkR, 0.56);
        } else if (petEnergy > 0.25) {
          const happySquint = Math.min(0.42, petEnergy * 0.45);
          blinkL = Math.max(blinkL, happySquint);
          blinkR = Math.max(blinkR, happySquint);
        }
      }

      // Floating zero-G bob + cheerful wave hop
      const waveNorm = waveTimer > 0 ? 1 - waveTimer / WAVE_DURATION : 0;
      const hopY = waveTimer > 0 ? Math.sin(waveNorm * Math.PI) * 0.13 : 0;
      const petSway = Math.sin(t * 11) * 0.03 * petEnergy;
      floatGroup.position.set(petSway, Math.sin(t * 1.55) * 0.045 + hopY, 0);

      // Apply procedural bone animations (always restQuat * deltaQuat to preserve glTF bind axes!)
      if (bones.size > 0) {
        // Spine & Chest breathing
        const breathPitch = breathWave * 0.032;
        applyBoneDelta('Pelvis', breathPitch * 0.35, Math.sin(t * 1.1) * 0.025, petSway * 0.9);
        applyBoneDelta('Spine', breathPitch * 0.7, 0, Math.sin(t * 0.9) * 0.02);
        applyBoneDelta('Chest', breathPitch, 0, 0);

        // Neck (40%) + Head (100%)
        applyBoneDelta('Neck', smoothHeadPitch * 0.4, smoothHeadYaw * 0.4, smoothHeadRoll * 0.4);
        applyBoneDelta('Head', smoothHeadPitch, smoothHeadYaw, smoothHeadRoll);

        // Eyes & Eyelids (local axes identity, validated ±0.908 rad zero-clipping)
        applyBoneDelta('Eye_L', smoothEyePitch, smoothEyeYaw, 0);
        applyBoneDelta('Eye_R', smoothEyePitch, smoothEyeYaw, 0);
        applyBoneDelta('EyelidTop_L', BLINK_CLOSED_RAD * blinkL, 0, 0);
        applyBoneDelta('EyelidBot_L', -BLINK_CLOSED_RAD * blinkL, 0, 0);
        applyBoneDelta('EyelidTop_R', BLINK_CLOSED_RAD * blinkR, 0, 0);
        applyBoneDelta('EyelidBot_R', -BLINK_CLOSED_RAD * blinkR, 0, 0);

        // Tail smooth S-wave (Tail_01..03)
        const tailAmp = 0.16 + petEnergy * 0.14 + (waveTimer > 0 ? 0.10 : 0);
        const tailFreq = 2.1 + petEnergy * 3.0;
        applyBoneDelta('Tail_01', Math.sin(t * 1.4) * 0.04, Math.sin(t * tailFreq) * tailAmp * 0.7, 0);
        applyBoneDelta('Tail_02', Math.sin(t * 1.4 - 0.6) * 0.05, Math.sin(t * tailFreq - 0.85) * tailAmp, 0);
        applyBoneDelta('Tail_03', Math.sin(t * 1.4 - 1.2) * 0.06, Math.sin(t * tailFreq - 1.7) * tailAmp * 1.2, 0);

        // 6 Gills spring inertia opposing drag rotation + organic bioluminescent flutter
        const lagLerp = 1 - Math.exp(-dt * 7.5);
        gillLagYaw += (THREE.MathUtils.clamp(-velYaw * 4.2, -0.35, 0.35) - gillLagYaw) * lagLerp;
        gillLagPitch += (THREE.MathUtils.clamp(-velPitch * 3.8, -0.3, 0.3) - gillLagPitch) * lagLerp;
        const gillFlutter = 0.06 + hoverGlow * 0.035 + petEnergy * 0.12;
        const gillSpeed = 2.5 + petEnergy * 7.0;
        for (let i = 1; i <= 3; i++) {
          const phase = i * 0.72;
          const sw = Math.sin(t * gillSpeed + phase) * gillFlutter;
          applyBoneDelta(`Gill_L${i}`, gillLagPitch * 0.6, sw + gillLagYaw, sw * 0.5);
          applyBoneDelta(`Gill_R${i}`, gillLagPitch * 0.6, -sw + gillLagYaw, -sw * 0.5);
        }

        // Arms: gentle zero-G float OR Pixar joyful wave (UpperArm_L forward -X + moderate +Z clearing Gill_L3!)
        if (waveTimer > 0) {
          const env = Math.sin(waveNorm * Math.PI);
          const waveOsc = Math.sin(waveNorm * Math.PI * 5);
          // Bring UpperArm_L clearly forward (-rotX) with moderate lift (+rotZ) to guarantee clearance from Gill_L3
          applyBoneDelta('Shoulder_L', -0.08 * env, 0, 0.10 * env);
          applyBoneDelta('UpperArm_L', -0.46 * env, 0.06 * env, 0.42 * env);
          applyBoneDelta('Forearm_L', -0.58 * env, 0, 0.28 * waveOsc * env);
          applyBoneDelta('Hand_L', -0.10 * env, 0, 0.20 * Math.sin(waveNorm * Math.PI * 5 - 0.5) * env);

          // Asymmetric counterbalance on right arm
          applyBoneDelta('UpperArm_R', -0.10 * env, 0, -0.12 * env);
          applyBoneDelta('Forearm_R', -0.16 * env, 0, 0.06 * env);
        } else {
          const armFloat = Math.sin(t * 1.55 - 0.5) * 0.065;
          applyBoneDelta('Shoulder_L', 0, 0, armFloat * 0.35);
          applyBoneDelta('UpperArm_L', -0.06 + armFloat * 0.4, 0, armFloat);
          applyBoneDelta('Forearm_L', -0.10 + armFloat * 0.5, 0, 0);
          applyBoneDelta('Hand_L', 0, 0, armFloat * 0.4);

          applyBoneDelta('UpperArm_R', -0.06 - armFloat * 0.4, 0, -armFloat);
          applyBoneDelta('Forearm_R', -0.10 - armFloat * 0.5, 0, 0);
          applyBoneDelta('Hand_R', 0, 0, -armFloat * 0.4);
        }

        // Subtle alternating zero-G swim kicks on feet/legs
        const kickAmp = 0.08 + (waveTimer > 0 ? 0.08 : 0);
        const kickL = Math.sin(t * 1.9) * kickAmp;
        const kickR = Math.sin(t * 1.9 + Math.PI) * kickAmp;
        applyBoneDelta('Thigh_L', kickL, 0, 0);
        applyBoneDelta('Shin_L', Math.max(0, -kickL) * 0.6, 0, 0);
        applyBoneDelta('Foot_L', kickL * 0.7, 0, 0);
        applyBoneDelta('Thigh_R', kickR, 0, 0);
        applyBoneDelta('Shin_R', Math.max(0, -kickR) * 0.6, 0, 0);
        applyBoneDelta('Foot_R', kickR * 0.7, 0, 0);
      }

      // Advance ephemeral 3D sparks (hidden when idle)
      for (const sp of sparks) {
        if (!sp.mesh.visible) continue;
        sp.age += dt;
        if (sp.age >= sp.life) {
          sp.mesh.visible = false;
          continue;
        }
        const lifeFrac = sp.age / sp.life;
        sp.mesh.position.addScaledVector(sp.vel, dt);
        sp.vel.multiplyScalar(Math.pow(0.92, dt * 60));
        const sc = (1 - lifeFrac) * (0.65 + Math.sin(lifeFrac * Math.PI) * 0.65);
        sp.mesh.scale.setScalar(Math.max(0.01, sc));
      }

      renderer.render(scene, camera);
      rafId = window.requestAnimationFrame(tick);
    };

    const startLoop = () => {
      if (disposed || !isVisible || document.hidden || rafId) return;
      lastNow = performance.now();
      rafId = window.requestAnimationFrame(tick);
    };

    const stopLoop = () => {
      if (rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
    };

    const onVisibilityChange = () => {
      if (document.hidden) {
        stopLoop();
      } else {
        startLoop();
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => resize());
      resizeObserver.observe(wrapper);
    }

    let intersectionObserver: IntersectionObserver | null = null;
    if (typeof IntersectionObserver !== 'undefined') {
      intersectionObserver = new IntersectionObserver(
        (entries) => {
          isVisible = entries.some((e) => e.isIntersecting);
          if (isVisible) startLoop();
          else stopLoop();
        },
        { threshold: 0.01 },
      );
      intersectionObserver.observe(wrapper);
    }

    startLoop();

    return () => {
      disposed = true;
      engineApiRef.current = null;
      stopLoop();
      canvas.removeEventListener('webglcontextlost', onContextLost);
      window.removeEventListener('pointermove', handleWindowPointerMove);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      resizeObserver?.disconnect();
      intersectionObserver?.disconnect();

      scene.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          const m = obj as THREE.Mesh;
          m.geometry?.dispose();
          const mats = Array.isArray(m.material) ? m.material : [m.material];
          for (const mat of mats) {
            if (!mat) continue;
            for (const value of Object.values(mat)) {
              if (value && typeof value === 'object' && 'isTexture' in value && typeof (value as THREE.Texture).dispose === 'function') {
                (value as THREE.Texture).dispose();
              }
            }
            mat.dispose();
          }
        }
      });

      sparkGeom.dispose();
      sparkMatCyan.dispose();
      sparkMatViolet.dispose();
      envRT.dispose();
      pmremGenerator.dispose();
      renderer.dispose();
      if (canvas.parentElement === host) {
        host.removeChild(canvas);
      }
    };
  }, []);

  const lastHoverPosRef = useRef<{ x: number; y: number } | null>(null);

  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!interactive) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.stopPropagation();
      try {
        e.currentTarget.setPointerCapture?.(e.pointerId);
      } catch {
        // ignore in synthetic environments
      }
      engineApiRef.current?.beginDrag(e.clientX, e.clientY);
    },
    [interactive],
  );

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!interactive) return;
      if (engineApiRef.current?.isDragging()) {
        engineApiRef.current.moveDrag(e.clientX, e.clientY);
        return;
      }
      const prev = lastHoverPosRef.current;
      if (prev) {
        const dist = Math.hypot(e.clientX - prev.x, e.clientY - prev.y);
        engineApiRef.current?.addPetMotion(dist);
      }
      lastHoverPosRef.current = { x: e.clientX, y: e.clientY };
    },
    [interactive],
  );

  const handlePointerUp = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    try {
      if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // ignore
    }
    engineApiRef.current?.endDrag(true);
  }, []);

  const handlePointerCancel = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    try {
      if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // ignore
    }
    engineApiRef.current?.endDrag(false);
  }, []);

  const handlePointerEnter = useCallback(() => {
    lastHoverPosRef.current = null;
    engineApiRef.current?.setHovered(true);
  }, []);

  const handlePointerLeave = useCallback(() => {
    lastHoverPosRef.current = null;
    engineApiRef.current?.setHovered(false);
  }, []);

  const handleDoubleClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (!interactive) return;
      e.stopPropagation();
      engineApiRef.current?.triggerReset(true);
    },
    [interactive],
  );

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (!interactive) return;
      switch (e.key) {
        case 'ArrowLeft':
          e.preventDefault();
          engineApiRef.current?.nudgeOrientation(-0.28, 0);
          break;
        case 'ArrowRight':
          e.preventDefault();
          engineApiRef.current?.nudgeOrientation(0.28, 0);
          break;
        case 'ArrowUp':
          e.preventDefault();
          engineApiRef.current?.nudgeOrientation(0, -0.28);
          break;
        case 'ArrowDown':
          e.preventDefault();
          engineApiRef.current?.nudgeOrientation(0, 0.28);
          break;
        case 'r':
        case 'R':
          e.preventDefault();
          engineApiRef.current?.triggerReset(false);
          break;
        case 'Enter':
        case ' ':
          e.preventDefault();
          engineApiRef.current?.triggerWave(true);
          break;
      }
    },
    [interactive],
  );

  const handleResetButtonClick = useCallback((e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    engineApiRef.current?.triggerReset(false);
  }, []);

  return (
    <div
      ref={wrapperRef}
      tabIndex={interactive ? 0 : -1}
      aria-label={t('common:mascot.viewerLabel')}
      data-mascot-engine="webgl3d"
      data-mascot-yaw="0"
      data-mascot-pitch="0"
      data-mascot-dragging={isDragging ? 'true' : 'false'}
      data-mascot-interacted={hasInteracted ? 'true' : 'false'}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
      onPointerEnter={handlePointerEnter}
      onPointerLeave={handlePointerLeave}
      onDoubleClick={handleDoubleClick}
      onKeyDown={handleKeyDown}
      className={`group relative w-full h-full select-none outline-none ${
        interactive ? (isDragging ? 'cursor-grabbing touch-none' : 'cursor-grab touch-none') : ''
      }`}
    >
      {/* Seamless RGBA poster while GLB streams/parses (zero flash, zero dark box) */}
      {!isLoaded && (
        <img
          src={POSTER_URL}
          alt=""
          aria-hidden="true"
          draggable={false}
          data-mascot="loading-poster"
          className="pointer-events-none absolute inset-0 w-full h-full object-contain block"
        />
      )}

      {/* Three.js WebGL canvas mount */}
      <div
        ref={canvasHostRef}
        className={`w-full h-full transition-opacity duration-300 ${isLoaded ? 'opacity-100' : 'opacity-0'}`}
      />

      {/* Discreet translucent 360° reset button — visible on hover only when rotated > 12° */}
      {interactive && isRotated && (
        <button
          type="button"
          title={t('common:mascot.resetPosition')}
          aria-label={t('common:mascot.resetPosition')}
          data-mascot="reset-360"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={handleResetButtonClick}
          className="absolute bottom-1.5 right-1.5 z-20 w-7 h-7 rounded-full flex items-center justify-center bg-surface-base/65 hover:bg-surface-elevated/90 border border-white/15 text-sky-200/85 hover:text-white backdrop-blur-md shadow-md opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity duration-200 cursor-pointer"
        >
          <svg
            width="13"
            height="13"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
            <path d="M3 3v5h5" />
          </svg>
        </button>
      )}
    </div>
  );
}

export default Mascot3DCanvas;
