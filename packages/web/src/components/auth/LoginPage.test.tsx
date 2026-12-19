import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { setLanguage } from '../../i18n';
import { LoginPage } from './LoginPage';

const authState = {
  login: vi.fn(),
  isLoading: false,
};

vi.mock('../../stores/authStore', () => ({
  useAuthStore: (selector: (state: typeof authState) => unknown) => selector(authState),
}));

const mockInfo = vi.fn();

vi.mock('../../api/client', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../api/client')>();
  return {
    ...original,
    api: {
      instance: {
        info: (...args: unknown[]) => mockInfo(...args),
      },
    },
  };
});

describe('LoginPage (2-column Discord layout)', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await setLanguage('en');
    mockInfo.mockResolvedValue({
      name: 'Axon HQ',
      version: '1.8.3',
      commit: 'abc1234',
      sourceCodeUrl: 'https://github.com/skarL007/axon',
    });
  });

  it('renders offline QR code, password eye toggle, desktop download link, and live status badge', async () => {
    const user = userEvent.setup();

    render(
      <MemoryRouter initialEntries={['/login']}>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/download" element={<div>Download page</div>} />
        </Routes>
      </MemoryRouter>,
    );

    // Offline QR code SVG is rendered immediately with zero network dependency
    const qr = screen.getByTestId('offline-qr-code');
    expect(qr.tagName.toLowerCase()).toBe('svg');

    // Password eye toggle switches input type between password and text
    const passwordInput = screen.getByLabelText(/^Password/i, { selector: 'input' }) as HTMLInputElement;
    expect(passwordInput.type).toBe('password');

    const toggleBtn = screen.getByRole('button', { name: 'Show password' });
    await user.click(toggleBtn);
    expect(passwordInput.type).toBe('text');
    expect(screen.getByRole('button', { name: 'Hide password' })).toHaveAttribute('aria-pressed', 'true');

    // Desktop download link points to /download
    const downloadLink = screen.getByRole('link', { name: 'Download desktop app' });
    expect(downloadLink).toHaveAttribute('href', '/download');

    // Instance status pill and AGPL § 13 SourceCodeLink render after info resolves
    await waitFor(() => {
      expect(screen.getByText(/Axon HQ · Online · v1\.8\.3/)).toBeInTheDocument();
    });
    expect(screen.getByRole('link', { name: /Source code/i })).toHaveAttribute('href', 'https://github.com/skarL007/axon');
  });

  it('tracks field focus/submit states into w-40 blender3d Axo on clean 08/12 AuthShell with zero pointermove rerenders', async () => {
    const user = userEvent.setup();
    let resolveLogin: (() => void) | null = null;
    authState.login.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveLogin = resolve;
        }),
    );

    const { container } = render(
      <MemoryRouter initialEntries={['/login']}>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/channels/@me" element={<div>Home</div>} />
        </Routes>
      </MemoryRouter>,
    );

    // Clean 08/12 AuthShell: no SynapticField layer, no video/aura blobs
    expect(container.querySelector('[data-synaptic-field]')).toBeNull();
    expect(container.querySelector('.auth-orbit')).toBeTruthy();
    expect(container.querySelector('video')).toBeNull();
    expect(container.querySelector('[data-mascot="aura"]')).toBeNull();

    const mascot = container.querySelector('[data-mascot-engine="blender3d"]') as HTMLElement;
    expect(mascot).toBeTruthy();
    expect(mascot.className).toContain('w-40');
    expect(mascot.className).toContain('h-40');

    const usernameInput = screen.getByLabelText(/^Username/i, { selector: 'input' }) as HTMLInputElement;
    const passwordInput = screen.getByLabelText(/^Password/i, { selector: 'input' }) as HTMLInputElement;

    // autoFocus on username starts watching (looks gently left toward form)
    fireEvent.focus(usernameInput);
    expect(mascot.getAttribute('data-mascot-focus')).toBe('watching');
    expect(Number(mascot.getAttribute('data-mascot-pose-col'))).toBeLessThan(3);

    // Moving cursor across Login WITHOUT clicking to blur still guides Axo to the mouse!
    fireEvent(window, new MouseEvent('pointermove', { clientX: 1200, clientY: 120 }));
    expect(Number(mascot.getAttribute('data-mascot-pose-col'))).toBeGreaterThanOrEqual(7);

    // Typing glances back left toward username field
    fireEvent.keyDown(window, { key: 'a' });
    expect(Number(mascot.getAttribute('data-mascot-pose-col'))).toBeLessThan(3);

    // Focusing hidden password enters privacy clip
    fireEvent.focus(passwordInput);
    expect(mascot.getAttribute('data-mascot-focus')).toBe('privacy');
    expect(mascot.getAttribute('data-mascot-clip')).toBe('privacy');

    // Blurring returns to idle
    fireEvent.blur(passwordInput);
    expect(mascot.getAttribute('data-mascot-focus')).toBe('idle');

    // Clicking Axo triggers wave clip cleanly
    fireEvent.click(mascot);
    expect(mascot.getAttribute('data-mascot-clip')).toBe('wave');

    // Submitting valid form transitions to success mood + wave celebration
    await user.type(usernameInput, 'alice');
    await user.type(passwordInput, 'secret-pass');
    await user.click(screen.getByRole('button', { name: 'Log In' }));

    expect(mascot.getAttribute('data-mascot-focus')).toBe('success');
    expect(mascot.getAttribute('data-mascot-state')).toBe('excited');
    expect(mascot.getAttribute('data-mascot-clip')).toBe('wave');

    resolveLogin?.();
    await waitFor(() => {
      expect(screen.getByText('Home')).toBeInTheDocument();
    });
  });

  it('adapts edge-to-edge launcher window in Electron, hides desktop download, offers switch instance, and hides register when registrationOpen=false', async () => {
    const clearInstanceUrl = vi.fn().mockResolvedValue(undefined);
    (window as unknown as { backspace?: unknown }).backspace = {
      platform: 'win32',
      clearInstanceUrl,
    };
    mockInfo.mockResolvedValue({
      name: 'Axon Private',
      version: '1.8.4',
      commit: 'deadbeef',
      sourceCodeUrl: 'https://github.com/skarL007/axon',
      registrationOpen: false,
    });

    try {
      await setLanguage('pt-BR');
      const user = userEvent.setup();
      const { container } = render(
        <MemoryRouter initialEntries={['/login']}>
          <Routes>
            <Route path="/login" element={<LoginPage />} />
          </Routes>
        </MemoryRouter>,
      );

      expect(container.querySelector('[data-launcher-window="true"]')).toBeTruthy();
      expect(screen.queryByRole('link', { name: /Baixar app para computador/i })).toBeNull();

      await waitFor(() => {
        expect(screen.getByText(/Axon Private · Online · v1\.8\.4/)).toBeInTheDocument();
      });
      expect(screen.queryByRole('link', { name: /Cadastre-se/i })).toBeNull();

      const switchBtn = screen.getByRole('button', { name: /Trocar de servidor/i });
      await user.click(switchBtn);
      expect(clearInstanceUrl).toHaveBeenCalledTimes(1);
    } finally {
      delete (window as unknown as { backspace?: unknown }).backspace;
    }
  });
});
