import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { api } from '../../../api/client';
import { OwnerPanelCard } from './OwnerPanelCard';

afterEach(() => {
  delete (window as { backspace?: BackspaceElectronAPI }).backspace;
  vi.restoreAllMocks();
});

const MOCK_SNAPSHOT = {
  status: 'online' as const,
  version: '1.8.9',
  commit: 'abc1234',
  instanceName: 'Axon Test',
  publicOrigin: 'https://axon.example.test',
  domain: 'axon.example.test',
  uptimeSeconds: 3660,
  nodeVersion: 'v22.0.0',
  platform: 'linux/x64',
  resources: {
    processRssBytes: 120 * 1024 * 1024,
    processHeapUsedBytes: 64 * 1024 * 1024,
    memoryTotalBytes: 4 * 1024 * 1024 * 1024,
    memoryUsedBytes: 1024 * 1024 * 1024,
    memoryPercent: 25,
    cpuCores: 4,
    loadAvg1m: 0.4,
    cpuPercent: 10,
    diskTotalBytes: 80 * 1024 * 1024 * 1024,
    diskFreeBytes: 60 * 1024 * 1024 * 1024,
    diskUsedPercent: 25,
    dbBytes: 640 * 1024,
    uploadsBytes: 12 * 1024 * 1024,
    uploadFileCount: 14,
  },
  activity: {
    totalUsers: 5,
    adminUsers: 1,
    guestUsers: 2,
    onlineUsers: 3,
    activeVoiceUsers: 2,
    activeVoiceRooms: 1,
    totalSpaces: 2,
    totalMessages: 42,
    activeInvites: 3,
    guestInvites: 2,
  },
  services: {
    api: 'ok' as const,
    database: 'ok' as const,
    livekit: 'ok' as const,
    livekitUrl: 'wss://lk.example.test',
    storage: 'ok' as const,
    backupsEnabled: true,
  },
  registrationOpen: false,
  backups: [],
};

describe('OwnerPanelCard', () => {
  it('opens the integrated Server Owner Panel modal on VPS/web without broken 127.0.0.1 links', async () => {
    const user = userEvent.setup();
    vi.spyOn(api.admin, 'serverPanel').mockResolvedValue(MOCK_SNAPSHOT);

    render(<OwnerPanelCard />);

    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(screen.getByText(/Integrated panel active/i)).toBeInTheDocument();

    const btn = screen.getByRole('button', { name: /Open Server Panel/i });
    await user.click(btn);

    await waitFor(() => {
      expect(screen.getByTestId('server-owner-panel-modal')).toBeInTheDocument();
      expect(screen.getAllByText('https://axon.example.test').length).toBeGreaterThanOrEqual(1);
    });
  });

  it('also offers the local host panel shortcut in Electron when a local portable server is detected', async () => {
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

    const localBtn = screen.getByRole('button', { name: /Local PC Panel \(127\.0\.0\.1:8096\)/i });
    await user.click(localBtn);
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('renders only the compact trigger button in compact mode and opens modal on click', async () => {
    const user = userEvent.setup();
    vi.spyOn(api.admin, 'serverPanel').mockResolvedValue(MOCK_SNAPSHOT);

    render(<OwnerPanelCard compact />);

    expect(screen.queryByTestId('owner-panel-card')).not.toBeInTheDocument();
    const btn = screen.getByRole('button', { name: /Open Server Panel/i });
    await user.click(btn);

    await waitFor(() => {
      expect(screen.getByTestId('server-owner-panel-modal')).toBeInTheDocument();
    });
  });
});
