import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { InstanceInfoResponse, User } from '@backspace/shared';

// ── Fixtures and store mocks ────────────────────────────────────────────────
// The modal reads four stores through selectors. Each is mocked with the
// selector-aware callable idiom used across the web suite
// (settingsPanels/AccountPanel.detachedNotice.test.tsx), so a selector gets the
// fixture state and `getState()` keeps working for anything that reaches for it
// outside a render. Everything a `vi.mock` factory touches lives in `vi.hoisted`,
// because those factories run before module-level `const`s are initialised.
const mocks = vi.hoisted(() => {
  const user: User = {
    id: 'user-self',
    username: 'me',
    displayName: 'Me',
    avatar: null,
    banner: null,
    accentColor: null,
    avatarColor: null,
    bio: null,
    status: 'online',
    customStatus: null,
    isAdmin: false,
    createdAt: 0,
    homeInstance: null,
    homeUserId: null,
    replicatedInstances: [],
  };

  const instanceInfo: InstanceInfoResponse = {
    name: 'Test Instance',
    version: '1.2.1',
    registrationOpen: true,
    federatedRegistrationOpen: true,
    instanceId: 'instance-1',
    sourceCodeUrl: 'https://github.com/skarL007/axon',
    commit: 'abc1234',
  };

  return {
    ui: {
      activeModal: 'userSettings',
      modalData: {} as Record<string, unknown>,
      isMobile: false,
      closeModal: vi.fn(),
    },
    auth: { user, logout: vi.fn() },
    // useInstanceUpdateBadge reads these three; no update is pending, so no dot.
    settings: {
      updateStatus: null,
      updateAck: { seenVersion: null, toastShownFor: null },
      isAdmin: false,
    },
    instanceInfo,
    // The update store the Electron panel consumes, copied from
    // settingsPanels/DesktopPanel.test.tsx.
    update: {
      initialize: vi.fn(),
      snapshot: {
        capability: 'external' as const,
        dismissedVersion: null,
        status: { phase: 'idle' as const },
      },
      currentVersion: '1.0.5',
      checkNow: vi.fn(),
      install: vi.fn(),
      openDownloadPage: vi.fn(),
    },
  };
});

vi.mock('../../stores/uiStore', () => ({
  useUIStore: Object.assign(
    (selector: (s: typeof mocks.ui) => unknown) => selector(mocks.ui),
    { getState: () => mocks.ui, setState: vi.fn(), subscribe: vi.fn() },
  ),
}));

vi.mock('../../stores/authStore', () => ({
  useAuthStore: Object.assign(
    (selector: (s: typeof mocks.auth) => unknown) => selector(mocks.auth),
    { getState: () => mocks.auth, setState: vi.fn(), subscribe: vi.fn() },
  ),
}));

vi.mock('../../stores/settingsStore', () => ({
  useSettingsStore: Object.assign(
    (selector: (s: typeof mocks.settings) => unknown) => selector(mocks.settings),
    { getState: () => mocks.settings, setState: vi.fn(), subscribe: vi.fn() },
  ),
}));

vi.mock('../../stores/updateStore', () => ({
  useUpdateStore: (selector: (s: typeof mocks.update) => unknown) => selector(mocks.update),
}));

vi.mock('../../api/client', () => ({
  api: { instance: { info: () => Promise.resolve(mocks.instanceInfo) } },
}));

// Every sibling panel is stubbed, so this test renders only the modal chrome and
// whichever of the two Desktop panels the wiring picks.
vi.mock('./settingsPanels/AccountPanel', () => ({ AccountPanel: () => null }));
vi.mock('./settingsPanels/AppearancePanel', () => ({ AppearancePanel: () => null }));
vi.mock('./settingsPanels/VoicePanel', () => ({ VoicePanel: () => null }));
vi.mock('./settingsPanels/PrivacyPanel', () => ({ PrivacyPanel: () => null }));
vi.mock('./settingsPanels/ConnectionsPanel', () => ({ ConnectionsPanel: () => null }));
vi.mock('./settingsPanels/KeybindsPanel', () => ({ KeybindsPanel: () => null }));
vi.mock('./settingsPanels/InstancePanel', () => ({ InstancePanel: () => null }));

import { UserSettingsModal } from './UserSettings';

/** The preload bridge whose presence is what `isElectron()` reads. */
function installDesktopHost() {
  Object.defineProperty(window, 'backspace', {
    configurable: true,
    writable: true,
    value: {
      isSandboxed: vi.fn().mockResolvedValue(false),
      getAutoLaunchSettings: vi.fn().mockResolvedValue({ openAtLogin: false, startMinimized: true }),
      setAutoLaunchSettings: vi.fn(),
      clearInstanceUrl: vi.fn(),
    },
  });
}

/** True when the nodes appear in this order in the document, each one after the last. */
function inDocumentOrder(...nodes: HTMLElement[]): boolean {
  return nodes.every(
    (node, i) =>
      i === 0 ||
      Boolean(nodes[i - 1].compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING),
  );
}

/**
 * Renders the modal and waits for the instance info fetch to land, so the
 * assertions that follow run against a settled tree.
 */
async function openSettings(): Promise<void> {
  render(<UserSettingsModal />);
  await screen.findByRole('link', { name: /Source code/i });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.ui.modalData = {};
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window as unknown as Record<string, unknown>, 'backspace');
});


/** The instance's desktop feed, as the server serves it at /desktop/. */
function stubDesktopFeed(): void {
  const latest = [
    'version: 1.7.2',
    'files:',
    '  - url: Axon-1.7.2-win-x64.exe',
    '    size: 105840064',
    'path: Axon-1.7.2-win-x64.exe',
  ].join('\n');
  vi.stubGlobal('fetch', vi.fn((url: string) => Promise.resolve({
    ok: true,
    text: () => Promise.resolve(url.endsWith('latest.yml') ? latest : ''),
  })));
}

describe('UserSettingsModal Desktop tab', () => {
  it('shows the download offer in the browser', async () => {
    await openSettings();

    const tab = screen.getByRole('button', { name: 'Desktop' });
    // The tab sits inside App Settings: after that group's heading and its last
    // entry, and before the next thing in the nav list. This account is not an
    // admin, so what follows the group is the log out button in the footer.
    expect(
      inDocumentOrder(
        screen.getByText('App Settings'),
        screen.getByRole('button', { name: 'Keybinds' }),
        tab,
        screen.getByRole('button', { name: 'Log Out' }),
      ),
    ).toBe(true);
    // Nothing starts a new group between the heading and the tab: the only
    // group headings rendered are User Settings and App Settings.
    expect(screen.getAllByText(/^(User Settings|App Settings|Administration)$/)).toHaveLength(2);

    stubDesktopFeed();
    fireEvent.click(tab);

    expect(await screen.findByRole('link', { name: 'Download the installer' })).toHaveAttribute('href', '/desktop/Axon-1.7.2-win-x64.exe');
    vi.unstubAllGlobals();
    // The Electron-only panel stays out of the browser.
    expect(screen.queryByRole('button', { name: 'Change Instance' })).not.toBeInTheDocument();
  });

  it('shows the desktop app settings inside Electron', async () => {
    installDesktopHost();
    await openSettings();

    fireEvent.click(screen.getByRole('button', { name: 'Desktop' }));

    // Both panels carry the same "Desktop" title, so the instance control is
    // what tells them apart.
    expect(await screen.findByRole('heading', { name: 'Desktop' })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Change Instance' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Download the installer' })).not.toBeInTheDocument();
  });

  it('deep-links directly to the Desktop tab when modalData.tab is "desktop"', async () => {
    mocks.ui.modalData = { tab: 'desktop' };
    stubDesktopFeed();
    await openSettings();

    expect(await screen.findByRole('link', { name: 'Download the installer' })).toHaveAttribute('href', '/desktop/Axon-1.7.2-win-x64.exe');
    expect(screen.getByRole('button', { name: 'Desktop' })).toHaveClass('nav-row-active');
    vi.unstubAllGlobals();
  });

  it('deep-links directly to the Appearance tab when modalData.tab is "appearance"', async () => {
    mocks.ui.modalData = { tab: 'appearance' };
    await openSettings();

    expect(screen.getByRole('button', { name: 'Appearance' })).toHaveClass('nav-row-active');
  });
});
