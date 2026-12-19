// packages/web/src/components/ui/__tests__/Mascot.test.tsx
import React from 'react';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { AXO_REACTIONS, decodeAxo } from '../axoBlender';
import { Mascot, MASCOT_PALETTES } from '../Mascot';
import {
  buildBoneRestHierarchy,
  computeSkinningMatrices,
  evaluateAxoFrame,
  evaluatePixarBlinkEnvelope,
  type Live25DIdleAction,
  type Live25DRigManifest,
} from '../mascot25dEngine';
import {
  emitAxonEnvEvent,
  subscribeAxonEnvEvents,
  type AxonEnvEvent,
} from '../axonEnvironmentBus';
import { useMotionStore } from '../../../stores/motionStore';

describe('Mascot (Axo 3D and legacy rig compatibility)', () => {
  beforeEach(() => {
    useMotionStore.setState({ reducedMotion: false });
  });

  afterEach(() => {
    cleanup();
    useMotionStore.setState({ reducedMotion: false });
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('loads 24 distinct 90-frame Blender reactions with matching endpoints', () => {
    const data = readFileSync(path.resolve(process.cwd(), 'public/mascot/axo-mint-v2.bin'));
    const buffer = Uint8Array.from(data).buffer;
    const { meshes, fps, frames, duration, poses } = decodeAxo(buffer);
    expect([meshes.length, fps, frames, duration]).toEqual([12, 60, 300, 90]);
    const stride = meshes.length * 12;
    const clips = AXO_REACTIONS.map((_, i) => {
      const offset = (frames + duration * i) * stride;
      const clip = poses.subarray(offset, offset + duration * stride);
      expect(clip.slice(0, stride)).toEqual(clip.slice(-stride));
      return Buffer.from(clip.buffer, clip.byteOffset, clip.byteLength).toString('base64');
    });
    expect(new Set(clips).size).toBe(24);
    expect(() => decodeAxo(buffer.slice(0, -4))).toThrow();
  });

  it('exports MASCOT_PALETTES for all four mascot states', () => {
    expect(Object.keys(MASCOT_PALETTES).sort()).toEqual(['excited', 'idle', 'lonely', 'sleeping']);
  });

  it('renders blender3d 512x512 canvas with zero <video>, zero aura/rim blobs, and zero flat CSS 3D warp', () => {
    const { container } = render(<Mascot state="idle" />);
    const wrapper = container.firstElementChild as HTMLElement;

    expect(wrapper.getAttribute('role')).toBe('button');
    expect(wrapper.getAttribute('data-mascot-engine')).toBe('blender3d');
    expect(wrapper.getAttribute('data-mascot-state')).toBe('idle');
    expect(wrapper.getAttribute('data-mascot-focus')).toBe('idle');
    expect(wrapper.getAttribute('data-mascot-pose-col')).toBe('4');
    expect(wrapper.getAttribute('data-mascot-pose-row')).toBe('3');
    expect(wrapper.getAttribute('data-mascot-clip')).toBe('idle');

    // Bug fixes verified in DOM: no offscreen <video>, no aura/rim circles, no flat perspective stage
    expect(container.querySelector('video')).toBeNull();
    expect(container.querySelector('[data-mascot="aura"]')).toBeNull();
    expect(container.querySelector('[data-mascot="rim-spotlight"]')).toBeNull();
    expect(container.querySelector('[data-mascot="stage"]')).toBeNull();
    expect(container.querySelector('.mascot-float')).toBeNull();

    // Subtle ground shadow + crisp 512x512 canvas remain
    expect(container.querySelector('[data-mascot="shadow"]')).toBeTruthy();
    const canvas = container.querySelector('canvas[data-mascot="canvas"]') as HTMLCanvasElement | null;
    expect(canvas).toBeTruthy();
    expect(canvas!.width).toBe(512);
    expect(canvas!.height).toBe(512);
    expect(canvas!.getAttribute('aria-hidden')).toBe('true');
  });

  it('falls back to static v5 RGBA WebP poster when reducedMotion store preference is enabled', () => {
    useMotionStore.setState({ reducedMotion: true });
    const { container } = render(<Mascot state="idle" />);

    expect(container.querySelector('canvas[data-mascot="canvas"]')).toBeNull();
    expect(container.querySelector('video')).toBeNull();
    const img = container.querySelector('img[data-mascot="poster"]') as HTMLImageElement | null;
    expect(img).toBeTruthy();
    expect(img!.getAttribute('src')).toBe('/mascot/axo-poster.webp?v=14');
    expect(img!.getAttribute('aria-hidden')).toBe('true');
  });

  it('renders floating Z indicators and blink clip for sleeping state only', () => {
    const { container: sleepingContainer } = render(<Mascot state="sleeping" />);
    const sleepWrapper = sleepingContainer.firstElementChild as HTMLElement;
    expect(sleepingContainer.querySelector('[data-mascot="z-container"]')).toBeTruthy();
    expect(sleepWrapper.getAttribute('data-mascot-clip')).toBe('blink');

    for (const state of ['idle', 'excited', 'lonely'] as const) {
      const { container } = render(<Mascot state={state} />);
      expect(container.querySelector('[data-mascot="z-container"]')).toBeFalsy();
      expect((container.firstElementChild as HTMLElement).getAttribute('data-mascot-clip')).toBe('idle');
    }
  });

  it('applies custom className replacing default w-32 h-32', () => {
    const { container } = render(<Mascot state="idle" className="w-72 h-72" />);
    const wrapper = container.firstElementChild as HTMLElement;
    expect(wrapper.className).toContain('w-72');
    expect(wrapper.className).toContain('h-72');
    expect(wrapper.className).not.toContain('w-32');
  });

  it('uses default w-32 h-32 when no className is provided', () => {
    const { container } = render(<Mascot state="idle" />);
    const wrapper = container.firstElementChild as HTMLElement;
    expect(wrapper.className).toContain('w-32');
    expect(wrapper.className).toContain('h-32');
  });

  it('tracks global window pointermove directly via DOM telemetry with ZERO React re-renders', () => {
    let renderCount = 0;
    function SpyHost() {
      renderCount += 1;
      return <Mascot state="idle" interactive />;
    }

    const { container } = render(<SpyHost />);
    const wrapper = container.firstElementChild as HTMLElement;
    vi.spyOn(wrapper, 'getBoundingClientRect').mockReturnValue({
      left: 400,
      top: 300,
      width: 200,
      height: 200,
      right: 600,
      bottom: 500,
      x: 400,
      y: 300,
      toJSON: () => ({}),
    });

    const initialRenders = renderCount;
    expect(wrapper.getAttribute('data-mascot-pose-col')).toBe('4');
    expect(wrapper.getAttribute('data-mascot-pose-row')).toBe('3');

    fireEvent(window, new MouseEvent('pointermove', { clientX: 1200, clientY: 0 }));
    expect(Number(wrapper.getAttribute('data-mascot-pose-col'))).toBeGreaterThanOrEqual(7);
    expect(Number(wrapper.getAttribute('data-mascot-pose-row'))).toBeLessThanOrEqual(1);

    fireEvent(window, new MouseEvent('pointermove', { clientX: 0, clientY: 900 }));
    expect(Number(wrapper.getAttribute('data-mascot-pose-col'))).toBeLessThanOrEqual(1);
    expect(Number(wrapper.getAttribute('data-mascot-pose-row'))).toBeGreaterThanOrEqual(5);

    expect(renderCount).toBe(initialRenders);
  });

  it('supports optional deterministic pointerNorm prop and resets to neutral (4,3) when null', () => {
    const { container, rerender } = render(
      <Mascot state="idle" interactive pointerNorm={{ x: 1, y: -1 }} />,
    );
    const wrapper = container.firstElementChild as HTMLElement;
    expect(wrapper.getAttribute('data-mascot-pose-col')).toBe('8');
    expect(wrapper.getAttribute('data-mascot-pose-row')).toBe('0');

    rerender(<Mascot state="idle" interactive pointerNorm={{ x: -1, y: 1 }} />);
    expect(wrapper.getAttribute('data-mascot-pose-col')).toBe('0');
    expect(wrapper.getAttribute('data-mascot-pose-row')).toBe('6');

    rerender(<Mascot state="idle" interactive pointerNorm={null} />);
    expect(wrapper.getAttribute('data-mascot-pose-col')).toBe('4');
    expect(wrapper.getAttribute('data-mascot-pose-row')).toBe('3');
  });

  it('reacts to formMood (watching looks left, mouse follow works without blur, keydown glances back)', () => {
    const { container, rerender } = render(<Mascot state="idle" interactive formMood="idle" />);
    const wrapper = container.firstElementChild as HTMLElement;
    vi.spyOn(wrapper, 'getBoundingClientRect').mockReturnValue({
      left: 400,
      top: 300,
      width: 200,
      height: 200,
      right: 600,
      bottom: 500,
      x: 400,
      y: 300,
      toJSON: () => ({}),
    });
    expect(wrapper.getAttribute('data-mascot-focus')).toBe('idle');
    expect(wrapper.getAttribute('data-mascot-pose-col')).toBe('4');
    expect(wrapper.getAttribute('data-mascot-clip')).toBe('idle');

    rerender(<Mascot state="idle" interactive formMood="watching" />);
    expect(wrapper.getAttribute('data-mascot-focus')).toBe('watching');
    expect(Number(wrapper.getAttribute('data-mascot-pose-col'))).toBeLessThan(3);

    // Moving mouse right while STILL focused (formMood='watching') immediately tracks cursor right!
    fireEvent(window, new MouseEvent('pointermove', { clientX: 1200, clientY: 120 }));
    expect(Number(wrapper.getAttribute('data-mascot-pose-col'))).toBeGreaterThanOrEqual(7);

    // Typing a key while focused on input glances gently back toward the input
    fireEvent.keyDown(window, { key: 'a' });
    expect(Number(wrapper.getAttribute('data-mascot-pose-col'))).toBeLessThan(3);

    rerender(<Mascot state="idle" interactive formMood="privacy" />);
    expect(wrapper.getAttribute('data-mascot-focus')).toBe('privacy');
    expect(wrapper.getAttribute('data-mascot-clip')).toBe('privacy');

    rerender(<Mascot state="excited" interactive formMood="success" />);
    expect(wrapper.getAttribute('data-mascot-focus')).toBe('success');
    expect(wrapper.getAttribute('data-mascot-clip')).toBe('wave');
  });

  it('triggers wave clip and onPulse on click, while dragging (>= 6px) guides gaze without firing duplicate click', () => {
    const onPulse = vi.fn();
    const { container } = render(<Mascot state="idle" interactive onPulse={onPulse} />);
    const wrapper = container.firstElementChild as HTMLElement;
    vi.spyOn(wrapper, 'getBoundingClientRect').mockReturnValue({
      left: 400,
      top: 300,
      width: 200,
      height: 200,
      right: 600,
      bottom: 500,
      x: 400,
      y: 300,
      toJSON: () => ({}),
    });

    fireEvent.click(wrapper);
    expect(onPulse).toHaveBeenCalledTimes(1);
    expect(onPulse).toHaveBeenCalledWith({ source: 'click' });
    expect(wrapper.getAttribute('data-mascot-clip')).toBe('wave');

    onPulse.mockClear();
    fireEvent.pointerDown(wrapper, { pointerId: 1, button: 0, clientX: 500, clientY: 400 });
    fireEvent.pointerMove(wrapper, { pointerId: 1, clientX: 1100, clientY: 50 });
    expect(Number(wrapper.getAttribute('data-mascot-pose-col'))).toBeGreaterThanOrEqual(7);
    fireEvent.pointerUp(wrapper, { pointerId: 1, clientX: 1100, clientY: 50 });
    fireEvent.click(wrapper);
    expect(onPulse).not.toHaveBeenCalled();
  });

  it('does not trigger onPulse on click when interactive is false', () => {
    const onPulse = vi.fn();
    const { container } = render(<Mascot state="idle" interactive={false} onPulse={onPulse} />);
    fireEvent.click(container.firstElementChild as HTMLElement);
    expect(onPulse).not.toHaveBeenCalled();
  });

  it('renders and unmounts cleanly across all states in jsdom', () => {
    for (const state of ['idle', 'sleeping', 'excited', 'lonely'] as const) {
      const { unmount } = render(<Mascot state={state} />);
      unmount();
    }
  });

  it('verifies Live25D 34-bone rest hierarchy, v13 meshByteLength/assetHash cache lock, zero Root head pollution, real 3D head normals, and anatomical Arm_L bounds', () => {
    const rigPath = path.resolve(process.cwd(), 'public/mascot/live25d/rig.json');
    const meshPath = path.resolve(process.cwd(), 'public/mascot/live25d/mesh.bin');
    const manifest = JSON.parse(readFileSync(rigPath, 'utf8')) as Live25DRigManifest;
    const meshBuf = readFileSync(meshPath);
    const actualMeshBytes = meshBuf.byteLength;

    expect(manifest.version).toBe(13);
    expect(manifest.assetHash).toMatch(/^[a-f0-9]{12}$/);
    expect(manifest.meshByteLength).toBe(actualMeshBytes);
    expect(manifest.bones).toHaveLength(34);

    // Regression invariants: zero Root (bone 0) weight pollution on head/gill vertices (y > -0.05),
    // bounded 2.5D head Z relief (<= 0.16) so cheek silhouettes never fold backwards under yaw,
    // and non-flat unit-length 3D dome normals so PBR specular & Fresnel rim lighting stay alive.
    const posView = new Float32Array(
      meshBuf.buffer,
      meshBuf.byteOffset + manifest.sections.pos.byteOffset,
      manifest.vertexCount * 3,
    );
    const normView = new Float32Array(
      meshBuf.buffer,
      meshBuf.byteOffset + manifest.sections.normal.byteOffset,
      manifest.vertexCount * 3,
    );
    const bIdxView = new Uint8Array(
      meshBuf.buffer,
      meshBuf.byteOffset + manifest.sections.boneIdx.byteOffset,
      manifest.vertexCount * 4,
    );
    const bWView = new Uint8Array(
      meshBuf.buffer,
      meshBuf.byteOffset + manifest.sections.boneWeight.byteOffset,
      manifest.vertexCount * 4,
    );
    let maxHeadZ = 0;
    let headRootPolluted = 0;
    let minHeadNz = 1;
    let maxAbsHeadNx = 0;
    for (let i = 0; i < manifest.vertexCount; i++) {
      const y = posView[i * 3 + 1]!;
      const z = posView[i * 3 + 2]!;
      const nx = normView[i * 3]!;
      const ny = normView[i * 3 + 1]!;
      const nz = normView[i * 3 + 2]!;
      const nLen = Math.hypot(nx, ny, nz);
      expect(nLen).toBeGreaterThan(0.98);
      expect(nLen).toBeLessThan(1.02);
      if (y > -0.05) {
        if (z > maxHeadZ) maxHeadZ = z;
        if (nz < minHeadNz) minHeadNz = nz;
        if (Math.abs(nx) > maxAbsHeadNx) maxAbsHeadNx = Math.abs(nx);
        for (let k = 0; k < 4; k++) {
          if (bIdxView[i * 4 + k] === 0 && bWView[i * 4 + k]! > 0) {
            headRootPolluted += 1;
          }
        }
      }
    }
    expect(headRootPolluted).toBe(0);
    expect(maxHeadZ).toBeLessThanOrEqual(0.16);
    expect(minHeadNz).toBeLessThanOrEqual(0.85);
    expect(maxAbsHeadNx).toBeGreaterThanOrEqual(0.40);
    const restHierarchy = buildBoneRestHierarchy(manifest.bones);
    const worldScratch = manifest.bones.map(() => new Float32Array(16));
    const boneRows = new Float32Array(34 * 12);

    // Zero poses must produce exact identity skinning matrices across all 34 bones
    const zeroPoses = manifest.bones.map(() => ({ rx: 0, ry: 0, rz: 0 }));
    computeSkinningMatrices(restHierarchy, zeroPoses, worldScratch, boneRows);
    for (let i = 0; i < 34; i++) {
      const o = i * 12;
      expect(boneRows[o]).toBeCloseTo(1, 4);
      expect(boneRows[o + 1]).toBeCloseTo(0, 4);
      expect(boneRows[o + 3]).toBeCloseTo(0, 4);
      expect(boneRows[o + 5]).toBeCloseTo(1, 4);
      expect(boneRows[o + 10]).toBeCloseTo(1, 4);
    }

    // Continuous evaluation across idle/wave/privacy maintains anatomical Arm_L counter-curve
    for (let step = 0; step <= 40; step++) {
      const wp = step / 40;
      const frame = evaluateAxoFrame({
        t: step * 0.05,
        dt: 0.016,
        posX: Math.sin(step * 0.2),
        posY: Math.cos(step * 0.15),
        velX: 0.3,
        velY: -0.2,
        hoverEnergy: 0.5,
        petEnergy: 0.4,
        blink: 0,
        waveProgress: wp,
        privacyBlend: step === 40 ? 1 : 0,
        curiousEnergy: 0.2,
        state: 'idle',
        mood: 'idle',
      });
      expect(frame.stats.upperArmLZDeg).toBeGreaterThanOrEqual(-16.0);
      expect(frame.stats.upperArmLZDeg).toBeLessThanOrEqual(-5.0);
      expect(frame.stats.forearmLZDeg).toBeGreaterThanOrEqual(5.0);
      expect(frame.stats.forearmLZDeg).toBeLessThanOrEqual(14.0);
    }

    // Gaze direction: cursor right/up shifts iris right (+x) and up (+y)
    const lookRightUp = evaluateAxoFrame({
      t: 1, dt: 0.016, posX: 0.9, posY: -0.9, velX: 0, velY: 0,
      hoverEnergy: 0, petEnergy: 0, blink: 0, waveProgress: -1,
      privacyBlend: 0, curiousEnergy: 0, state: 'idle', mood: 'idle',
    });
    expect(lookRightUp.gaze[0]).toBeGreaterThan(0.008);
    expect(lookRightUp.gaze[1]).toBeGreaterThan(0.005);

    // Smooth Pixar blink curve has continuous intermediate eyelid values (zero 1-frame snap)
    expect(evaluatePixarBlinkEnvelope(0)).toBe(0);
    expect(evaluatePixarBlinkEnvelope(0.18)).toBeGreaterThan(0.2);
    expect(evaluatePixarBlinkEnvelope(0.18)).toBeLessThan(0.95);
    expect(evaluatePixarBlinkEnvelope(0.42)).toBe(1);
    expect(evaluatePixarBlinkEnvelope(0.8)).toBeGreaterThan(0.05);
    expect(evaluatePixarBlinkEnvelope(0.8)).toBeLessThan(0.8);
    expect(evaluatePixarBlinkEnvelope(1)).toBe(0);
  });

  it('evaluates all 6 autonomous Pixar IDLE actions and impulses within anatomical Arm_L bounds', () => {
    const actions: Live25DIdleAction[] = [
      'curious_peek',
      'gill_shimmer',
      'cozy_stretch',
      'playful_hop',
      'double_blink_smile',
      'doze_nod',
    ];
    for (const idleAction of actions) {
      for (const p of [0.1, 0.35, 0.55, 0.85]) {
        const frame = evaluateAxoFrame({
          t: 4.2 + p,
          dt: 0.016,
          posX: 0.25,
          posY: -0.15,
          velX: 0.1,
          velY: -0.1,
          hoverEnergy: 0.2,
          petEnergy: 0.3,
          blink: 0,
          waveProgress: -1,
          privacyBlend: 0,
          curiousEnergy: 0.85,
          state: 'idle',
          mood: 'idle',
          idleAction,
          idleActionProgress: p,
          clickCombo: 0.9,
          keystrokeImpulse: 0.8,
          alertImpulse: 0.7,
          accentTint: [0.36, 0.94, 0.72],
        });
        expect(frame.stats.upperArmLZDeg).toBeGreaterThanOrEqual(-16.0);
        expect(frame.stats.upperArmLZDeg).toBeLessThanOrEqual(-5.0);
        expect(frame.stats.forearmLZDeg).toBeGreaterThanOrEqual(5.0);
        expect(frame.stats.forearmLZDeg).toBeLessThanOrEqual(14.0);
      }
    }
  });

  it('emits mascot-pulse on click/double-click combo and responds to ui-intent over axonEnvironmentBus', () => {
    const events: AxonEnvEvent[] = [];
    const unsub = subscribeAxonEnvEvents((ev) => events.push(ev));

    const { container } = render(<Mascot state="idle" interactive />);
    const wrapper = container.firstElementChild as HTMLElement;
    vi.spyOn(wrapper, 'getBoundingClientRect').mockReturnValue({
      left: 400,
      top: 300,
      width: 200,
      height: 200,
      right: 600,
      bottom: 500,
      x: 400,
      y: 300,
      toJSON: () => ({}),
    });

    fireEvent.click(wrapper);
    expect(events.some((e) => e.type === 'mascot-pulse' && e.kind === 'click')).toBe(true);

    events.length = 0;
    fireEvent.click(wrapper);
    expect(events.some((e) => e.type === 'mascot-pulse' && e.kind === 'combo')).toBe(true);

    emitAxonEnvEvent({
      type: 'ui-intent',
      targetX: 1200,
      targetY: 120,
      accent: 'mint',
      mood: 'excited',
    });
    expect(Number(wrapper.getAttribute('data-mascot-pose-col'))).toBeGreaterThanOrEqual(7);
    unsub();
  });

  it('evaluates dedicated 3-act Pixar loading animation safely within Arm_L bounds and tracks loading progress bar left-to-right', () => {
    const frames = [0, 0.25, 0.5, 0.85, 0.95, 1.0].map((lp) => {
      const f = evaluateAxoFrame({
        t: 1.5 + lp,
        dt: 0.016,
        posX: -0.5 + lp,
        posY: 0.2,
        velX: 0.1,
        velY: 0,
        hoverEnergy: 0,
        petEnergy: 0,
        blink: 0,
        waveProgress: -1,
        privacyBlend: 0,
        curiousEnergy: 0,
        state: lp >= 0.90 ? 'excited' : 'idle',
        mood: 'loading',
        loadingProgress: lp,
      });
      expect(f.stats.upperArmLZDeg).toBeGreaterThanOrEqual(-16.0);
      expect(f.stats.upperArmLZDeg).toBeLessThanOrEqual(-5.0);
      expect(f.stats.forearmLZDeg).toBeGreaterThanOrEqual(5.0);
      expect(f.stats.forearmLZDeg).toBeLessThanOrEqual(14.0);
      return f;
    });

    // Bioluminescence ramps upward and shifts toward ready mint-cyan at 100%
    expect(frames[5]!.pulseBase).toBeGreaterThan(frames[0]!.pulseBase);
    expect(frames[5]!.bioTint[1]).toBeGreaterThan(frames[2]!.bioTint[1]);

    // DOM telemetry tracks loadingProgress horizontally with data-mascot-clip="loading"
    const { container, rerender } = render(
      <Mascot state="idle" formMood="loading" loadingProgress={0.1} interactive={false} />,
    );
    const wrapper = container.firstElementChild as HTMLElement;
    expect(wrapper.getAttribute('data-mascot-focus')).toBe('loading');
    expect(wrapper.getAttribute('data-mascot-clip')).toBe('loading');
    const colStart = Number(wrapper.getAttribute('data-mascot-pose-col'));
    expect(colStart).toBeLessThanOrEqual(3);

    rerender(<Mascot state="idle" formMood="loading" loadingProgress={0.82} interactive={false} />);
    const colEnd = Number(wrapper.getAttribute('data-mascot-pose-col'));
    expect(colEnd).toBeGreaterThanOrEqual(6);
  });
});
