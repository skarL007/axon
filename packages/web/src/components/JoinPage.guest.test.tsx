import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

vi.mock('../audio/AudioManager', () => ({
  AudioManager: {
    getInstance: vi.fn().mockReturnValue({
      setOutputDevice: vi.fn(),
      setVolume: vi.fn(),
    }),
  },
}));

const mockNavigate = vi.fn();
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual('react-router-dom');
  return {
    ...actual,
    useNavigate: () => mockNavigate,
  };
});

const mockInvitePreview = vi.fn();
const mockGuestAuth = vi.fn();
const mockCheckInvite = vi.fn();
const mockInstanceInfo = vi.fn();

vi.mock('../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/client')>();
  return {
    ...actual,
    api: {
      ...actual.api,
      spaces: {
        ...actual.api.spaces,
        invitePreview: (...args: unknown[]) => mockInvitePreview(...args),
      },
      auth: {
        ...actual.api.auth,
        guest: (...args: unknown[]) => mockGuestAuth(...args),
        checkInvite: (...args: unknown[]) => mockCheckInvite(...args),
      },
      instance: {
        ...actual.api.instance,
        info: (...args: unknown[]) => mockInstanceInfo(...args),
      },
    },
  };
});

import { JoinPage } from './JoinPage';
import { RegisterPage } from './auth/RegisterPage';
import { useAuthStore } from '../stores/authStore';
import { LANGUAGE_STORAGE_KEY, availableLanguages, setLanguage } from '../i18n';

const mockInitSession = vi.fn();

beforeEach(async () => {
  vi.clearAllMocks();
  localStorage.clear();
  await setLanguage('en');
  useAuthStore.setState({
    token: null,
    user: null,
    isLoading: false,
    initSession: mockInitSession,
  });
});

describe('JoinPage guest entry', () => {
  it('hides guest form when allowGuestJoin is false', async () => {
    mockInvitePreview.mockResolvedValue({
      spaceId: 'sp-1',
      spaceName: 'Private Club',
      icon: null,
      avatarColor: 'mint',
      description: null,
      memberCount: 3,
      instanceName: 'Axon',
      allowGuestJoin: false,
    });

    render(
      <MemoryRouter initialEntries={['/join/abcd1234']}>
        <Routes>
          <Route path="/join/:inviteCode" element={<JoinPage />} />
        </Routes>
      </MemoryRouter>,
    );

    await screen.findByText('Private Club');
    expect(screen.queryByLabelText(/Nickname/i)).not.toBeInTheDocument();
  });

  it('allows joining with a custom nickname or rolling a random nickname when allowGuestJoin is true', async () => {
    const user = userEvent.setup();
    mockInvitePreview.mockResolvedValue({
      spaceId: 'sp-2',
      spaceName: 'Game Night',
      icon: null,
      avatarColor: 'cyan',
      description: 'Friends lounge',
      memberCount: 5,
      instanceName: 'Axon',
      allowGuestJoin: true,
    });
    mockGuestAuth.mockResolvedValue({
      token: 'guest-jwt-1',
      user: {
        id: 'u-guest-1',
        username: 'guest_deadbeef',
        displayName: 'Luna',
        isGuest: true,
        isAdmin: false,
      },
      space: { id: 'sp-2', name: 'Game Night' },
    });

    render(
      <MemoryRouter initialEntries={['/join/ef567890']}>
        <Routes>
          <Route path="/join/:inviteCode" element={<JoinPage />} />
        </Routes>
      </MemoryRouter>,
    );

    await screen.findByText('Game Night');

    // Roll random nickname populates the input
    const randomBtn = screen.getByRole('button', { name: /Generate random nick/i });
    await user.click(randomBtn);
    const input = screen.getByLabelText(/Nickname/i) as HTMLInputElement;
    expect(input.value.length).toBeGreaterThanOrEqual(4);

    // Replace with a custom nickname and submit
    await user.clear(input);
    await user.type(input, 'Luna');
    await user.click(screen.getByRole('button', { name: /Join space/i }));

    await waitFor(() => {
      expect(mockGuestAuth).toHaveBeenCalledWith({
        spaceInviteCode: 'ef567890',
        nickname: 'Luna',
      });
    });
    expect(mockInitSession).toHaveBeenCalledWith('guest-jwt-1', expect.objectContaining({ displayName: 'Luna', isGuest: true }));
    expect(mockNavigate).toHaveBeenCalledWith('/channels/sp-2');
  });

  it('renders the AGPL § 13 SourceCodeLink visibly on /join/:inviteCode', async () => {
    mockInstanceInfo.mockResolvedValue({
      name: 'Axon',
      version: '1.8.14',
      commit: 'abc1234',
      sourceCodeUrl: 'https://github.com/skarL007/axon',
      registrationOpen: true,
    });
    mockInvitePreview.mockResolvedValue({
      spaceId: 'sp-3',
      spaceName: 'Open Hall',
      icon: null,
      avatarColor: 'mint',
      description: null,
      memberCount: 2,
      instanceName: 'Axon',
      allowGuestJoin: false,
    });

    render(
      <MemoryRouter initialEntries={['/join/agpl1234']}>
        <Routes>
          <Route path="/join/:inviteCode" element={<JoinPage />} />
        </Routes>
      </MemoryRouter>,
    );

    const link = await screen.findByRole('link', { name: /Source code/i });
    expect(link).toHaveAttribute('href', 'https://github.com/skarL007/axon');
  });
});

describe('RegisterPage guest invite tab', () => {
  it('defaults to guest entry when invite allows guest access and supports blank random nick join', async () => {
    const user = userEvent.setup();
    mockInstanceInfo.mockResolvedValue({
      instanceName: 'Axon',
      registrationOpen: false,
      federatedRegistrationOpen: false,
      version: '1.8.7',
    });
    mockCheckInvite.mockResolvedValue({
      valid: true,
      name: 'Friday Party',
      allowGuest: true,
    });
    mockGuestAuth.mockResolvedValue({
      token: 'guest-jwt-2',
      user: {
        id: 'u-guest-2',
        username: 'guest_11223344',
        displayName: 'AxoEstelar42',
        isGuest: true,
        isAdmin: false,
      },
    });

    render(
      <MemoryRouter initialEntries={['/register?invite=AAAAAAAAAAAAAAAAAAAAAA']}>
        <Routes>
          <Route path="/register" element={<RegisterPage />} />
        </Routes>
      </MemoryRouter>,
    );

    // Wait for guest tab to appear and be active by default
    const guestTab = await screen.findByRole('tab', { name: /Join without login/i });
    expect(guestTab).toHaveAttribute('aria-selected', 'true');

    // Submit with blank nickname (server generates random nick)
    await user.click(screen.getByRole('button', { name: /Join with random nick/i }));

    await waitFor(() => {
      expect(mockGuestAuth).toHaveBeenCalledWith(
        expect.objectContaining({
          inviteToken: 'AAAAAAAAAAAAAAAAAAAAAA',
        }),
      );
    });
    expect(mockInitSession).toHaveBeenCalledWith('guest-jwt-2', expect.objectContaining({ isGuest: true }));
    expect(mockNavigate).toHaveBeenCalledWith('/channels/@me');
  });
});

describe('Guest & invite 10-language selector', () => {
  it('shows all 10 languages on /join/:code, switches live, persists to localStorage, and notifies Electron launcher', async () => {
    const user = userEvent.setup();
    const setLanguageIpc = vi.fn();
    (window as unknown as { backspace?: unknown }).backspace = {
      platform: 'win32',
      setLanguage: setLanguageIpc,
    };
    mockInvitePreview.mockResolvedValue({
      spaceId: 'sp-lang',
      spaceName: 'Global Lounge',
      icon: null,
      avatarColor: 'cyan',
      description: null,
      memberCount: 8,
      instanceName: 'Axon',
      allowGuestJoin: true,
    });

    try {
      render(
        <MemoryRouter initialEntries={['/join/lang1234']}>
          <Routes>
            <Route path="/join/:inviteCode" element={<JoinPage />} />
          </Routes>
        </MemoryRouter>,
      );

      await screen.findByText('Global Lounge');
      const selector = screen.getByTestId('language-quick-selector');
      const trigger = selector.querySelector('button')!;
      await user.click(trigger);

      const options = screen.getAllByRole('option');
      expect(options).toHaveLength(10);
      expect(availableLanguages).toHaveLength(10);

      await user.click(screen.getByRole('option', { name: 'Español' }));

      await waitFor(() => {
        expect(document.documentElement.lang).toBe('es');
      });
      expect(localStorage.getItem(LANGUAGE_STORAGE_KEY)).toBe('es');
      expect(setLanguageIpc).toHaveBeenCalledWith('es');
      expect(screen.getByRole('button', { name: /Entrar con nick aleatorio/i })).toBeInTheDocument();
    } finally {
      delete (window as unknown as { backspace?: unknown }).backspace;
      await setLanguage('en');
    }
  });
});
