import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { OwnerPanelCard } from './OwnerPanelCard';

afterEach(() => {
  delete (window as { backspace?: BackspaceElectronAPI }).backspace;
  vi.restoreAllMocks();
});

describe('OwnerPanelCard', () => {
  it('renders an external loopback link on web browsers with noopener noreferrer', () => {
    render(<OwnerPanelCard />);

    const link = screen.getByRole('link', { name: /Open Server Panel/i });
    expect(link).toHaveAttribute('href', 'http://127.0.0.1:8095');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(screen.getByText(/Host PC only · 127\.0\.0\.1:8095/)).toBeInTheDocument();
  });

  it('detects a running local server in Electron and invokes ownerPanel.open() on click', async () => {
    const user = userEvent.setup();
    const detect = vi.fn(async () => ({ available: true, running: true, port: 8096, hasLauncher: true }));
    const open = vi.fn(async () => ({ ok: true as const, mode: 'launcher' as const }));

    (window as { backspace?: Partial<BackspaceElectronAPI> }).backspace = {
      ownerPanel: { detect, open },
    };

    render(<OwnerPanelCard />);

    await waitFor(() => {
      expect(screen.getByText(/Running locally · 127\.0\.0\.1:8096/)).toBeInTheDocument();
    });

    const btn = screen.getByRole('button', { name: /Open Server Panel/i });
    expect(btn).toHaveAttribute('type', 'button');
    await user.click(btn);
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('renders only the compact directional trigger in compact mode', () => {
    render(<OwnerPanelCard compact />);

    expect(screen.queryByTestId('owner-panel-card')).not.toBeInTheDocument();
    const link = screen.getByRole('link', { name: /Open Server Panel/i });
    expect(link).toHaveAttribute('href', 'http://127.0.0.1:8095');
  });
});
