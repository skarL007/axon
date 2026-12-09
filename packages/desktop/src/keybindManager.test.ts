import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BrowserWindow } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KeybindManager, validateKeybinds, MAX_KEYBINDS, MAX_KEYS_PER_KEYBIND } from './keybindManager';
import type { PortalKeybindStatus } from './portalShortcut';

const mocks = vi.hoisted(() => ({ userData: '', clients: [] as Array<{
  start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn>; refresh: ReturnType<typeof vi.fn>;
  status: (status: PortalKeybindStatus) => void;
}> }));
vi.mock('electron', () => ({ app: { getPath: () => mocks.userData }, systemPreferences: {} }));
vi.mock('./portalShortcut', async (original) => ({
  ...await original<typeof import('./portalShortcut')>(), isWayland: () => true,
}));
vi.mock('./globalShortcutsPortal', () => ({
  GlobalShortcutsPortal: class {
    start = vi.fn(async () => {});
    stop = vi.fn();
    refresh = vi.fn(async () => {});
    constructor(_action: unknown, public status: (status: PortalKeybindStatus) => void) { mocks.clients.push(this); }
  },
}));
function setup(registered = true) {
  if (registered) writeFileSync(join(mocks.userData, 'global-shortcuts.json'), JSON.stringify({ registered: true }));
  const manager = new KeybindManager();
  const window = Object.assign(new EventEmitter(), { isDestroyed: () => false, webContents: { send: vi.fn() } });
  manager.setWindow(window as unknown as BrowserWindow);
  return { manager, window };
}
beforeEach(() => {
  mocks.clients.length = 0;
  mocks.userData = mkdtempSync(join(tmpdir(), 'backspace-keybinds-'));
});
afterEach(() => { rmSync(mocks.userData, { recursive: true, force: true }); });

describe('Wayland keybind manager', () => {
  it('waits for settings on first launch, then automatically registers on relaunch', () => {
    const first = setup(false);
    expect(mocks.clients).toHaveLength(0);
    expect(first.manager.getPortalStatus()).toEqual({ state: 'idle', shortcuts: {} });
    first.window.emit('focus');
    first.manager.updateKeybinds([]);
    expect(mocks.clients).toHaveLength(0);
    first.manager.retryPortal();
    expect(mocks.clients[0]!.start).toHaveBeenCalledOnce();
    mocks.clients[0]!.status({ state: 'ready', shortcuts: { pushToTalk: 'Ctrl+V' } });
    first.manager.updateKeybinds([]);
    first.manager.stop();
    expect(JSON.parse(readFileSync(join(mocks.userData, 'global-shortcuts.json'), 'utf8')))
      .toEqual({ registered: true });
    const second = setup(false);
    expect(mocks.clients).toHaveLength(2);
    expect(mocks.clients[1]!.start).toHaveBeenCalledOnce();
    second.manager.stop();
  });
  it('does not prompt on relaunch after initial registration was cancelled', () => {
    const first = setup(false);
    first.manager.retryPortal();
    mocks.clients[0]!.status({ state: 'unavailable', shortcuts: {} });
    first.manager.stop();
    const second = setup(false);
    expect(mocks.clients).toHaveLength(1);
    expect(second.manager.getPortalStatus()?.state).toBe('idle');
    second.manager.stop();
  });
  it.each(['{', 'null', '{"registered":"true"}'])('ignores invalid registration state: %s', (value) => {
    writeFileSync(join(mocks.userData, 'global-shortcuts.json'), value);
    const { manager } = setup(false);
    expect(mocks.clients).toHaveLength(0);
    expect(manager.getPortalStatus()?.state).toBe('idle');
    manager.stop();
  });
  it('restores the system session at startup independently of local configuration', () => {
    const { manager } = setup();
    expect(mocks.clients).toHaveLength(1);
    expect(mocks.clients[0]!.start).toHaveBeenCalledWith();
    manager.updateKeybinds([{ actionId: 'pushToTalk', keys: [123] }]);
    manager.updateKeybinds([]);
    expect(mocks.clients).toHaveLength(1);
    expect(mocks.clients[0]!.stop).not.toHaveBeenCalled();
    manager.stop();
  });
  it('refreshes assignments on window focus without recreating the session', () => {
    const { manager, window } = setup();
    window.emit('focus');
    expect(mocks.clients[0]!.refresh).toHaveBeenCalledOnce();
    expect(mocks.clients).toHaveLength(1);
    manager.stop();
  });
  it('allows initial registration and retries only when no session is active', () => {
    const { manager } = setup();
    manager.retryPortal(); // already pending
    expect(mocks.clients).toHaveLength(1);
    mocks.clients[0]!.status({ state: 'idle', shortcuts: {} });
    manager.retryPortal();
    expect(mocks.clients[0]!.stop).toHaveBeenCalledOnce();
    expect(mocks.clients[1]!.start).toHaveBeenCalledWith();
    mocks.clients[1]!.status({ state: 'ready', shortcuts: {} });
    manager.retryPortal();
    expect(mocks.clients).toHaveLength(2);
    mocks.clients[1]!.status({ state: 'unavailable', shortcuts: {} });
    manager.retryPortal();
    expect(mocks.clients).toHaveLength(3);
    manager.stop();
    expect(mocks.clients[2]!.stop).toHaveBeenCalledOnce();
  });
});

describe('validateKeybinds (OS keylogger prevention)', () => {
  it('accepts up to 6 distinct valid voice actions with <= 4 integer keys', () => {
    const valid = [
      { actionId: 'toggleMute', keys: [101, 102] },
      { actionId: 'toggleDeafen', keys: [103] },
      { actionId: 'pushToTalk', keys: [104], mouseButton: 4 },
      { actionId: 'toggleCamera', keys: [105, 106, 107, 108] },
      { actionId: 'toggleScreenShare', keys: [109] },
      { actionId: 'disconnect', keys: [110] },
    ];
    expect(valid).toHaveLength(MAX_KEYBINDS);
    expect(validateKeybinds(valid)).toEqual(valid);
  });

  it('rejects > 6 bindings, unknown actions, duplicate actions, > 4 keys, and malformed payloads', () => {
    // Keylogger attempt: 26 single-letter bindings
    const keyloggerAttempt = Array.from({ length: 26 }, (_, i) => ({
      actionId: `log_key_${i}`,
      keys: [1000 + i],
    }));
    expect(validateKeybinds(keyloggerAttempt)).toBeNull();

    // More than MAX_KEYBINDS entries even with valid action names
    expect(validateKeybinds([
      { actionId: 'toggleMute', keys: [1] },
      { actionId: 'toggleDeafen', keys: [2] },
      { actionId: 'pushToTalk', keys: [3] },
      { actionId: 'toggleCamera', keys: [4] },
      { actionId: 'toggleScreenShare', keys: [5] },
      { actionId: 'disconnect', keys: [6] },
      { actionId: 'toggleMute', keys: [7] },
    ])).toBeNull();

    // Unknown actionId
    expect(validateKeybinds([{ actionId: 'captureAll', keys: [1] }])).toBeNull();

    // Duplicate actionId
    expect(validateKeybinds([
      { actionId: 'toggleMute', keys: [1] },
      { actionId: 'toggleMute', keys: [2] },
    ])).toBeNull();

    // More than MAX_KEYS_PER_KEYBIND keys
    expect(validateKeybinds([
      { actionId: 'toggleMute', keys: Array.from({ length: MAX_KEYS_PER_KEYBIND + 1 }, (_, i) => i + 1) },
    ])).toBeNull();

    // Non-integer / negative keycodes
    expect(validateKeybinds([{ actionId: 'toggleMute', keys: [-1] }])).toBeNull();
    expect(validateKeybinds([{ actionId: 'toggleMute', keys: [1.5] }])).toBeNull();
    expect(validateKeybinds([{ actionId: 'toggleMute', keys: ['KeyA'] }])).toBeNull();

    // Invalid mouse button (<= 2)
    expect(validateKeybinds([{ actionId: 'pushToTalk', keys: [], mouseButton: 1 }])).toBeNull();

    // Non-array root
    expect(validateKeybinds(null)).toBeNull();
    expect(validateKeybinds({ actionId: 'toggleMute', keys: [1] })).toBeNull();
  });
});
