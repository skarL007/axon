import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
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
});
