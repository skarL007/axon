import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { GRANTABLE_BADGES, type AdminUser } from '@backspace/shared';

vi.mock('../../../api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../api/client')>()),
  api: { admin: { setUserBadges: vi.fn() } },
}));

import { UserBadgeEditor } from './UserBadgeEditor';
import { api, HttpError } from '../../../api/client';

function makeAdminUser(overrides: Partial<AdminUser> = {}): AdminUser {
  return {
    id: 'u-1', username: 'ada', displayName: 'Ada', avatar: null, avatarColor: null,
    status: 'online', isAdmin: false, isDeleted: false, homeInstance: null, createdAt: 0,
    grantedBadges: ['beloved'], badgesGrantable: true,
    ...overrides,
  };
}

beforeEach(() => {
  vi.mocked(api.admin.setUserBadges).mockReset();
});

describe('UserBadgeEditor', () => {
  it('lists only grantable badges, with the current grants checked', () => {
    render(<UserBadgeEditor user={makeAdminUser()} onSaved={() => {}} onClose={() => {}} />);
    const chips = screen.getAllByRole('checkbox');
    expect(chips).toHaveLength(GRANTABLE_BADGES.length);
    expect(screen.getByRole('checkbox', { name: 'Beloved' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('checkbox', { name: 'Founder' })).toHaveAttribute('aria-checked', 'false');
    expect(screen.queryByRole('checkbox', { name: 'Instance admin' })).toBeNull();
    expect(screen.queryByRole('checkbox', { name: 'Axon+' })).toBeNull();
    // Nothing changed yet.
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  });

  it('saves the complete set in catalog order', async () => {
    const saved = makeAdminUser({ grantedBadges: ['founder', 'night_owl'] });
    vi.mocked(api.admin.setUserBadges).mockResolvedValue(saved);
    const onSaved = vi.fn();
    render(<UserBadgeEditor user={makeAdminUser()} onSaved={onSaved} onClose={() => {}} />);

    await userEvent.click(screen.getByRole('checkbox', { name: 'Night owl' }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'Founder' }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'Beloved' }));
    expect(screen.getByText('2/12 selected')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(api.admin.setUserBadges).toHaveBeenCalledWith('u-1', ['founder', 'night_owl']);
    expect(onSaved).toHaveBeenCalledWith(saved);
  });

  it('shows the server error in the user language', async () => {
    vi.mocked(api.admin.setUserBadges).mockRejectedValue(
      new HttpError(403, 'Badges are managed by home', undefined, 'federated_user_badges_managed_by_home'),
    );
    render(<UserBadgeEditor user={makeAdminUser()} onSaved={() => {}} onClose={() => {}} />);
    await userEvent.click(screen.getByRole('checkbox', { name: 'Gamer' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Badges of users from other instances are managed by their home instance.')).toBeInTheDocument();
  });

  it('cancels without saving', async () => {
    const onClose = vi.fn();
    render(<UserBadgeEditor user={makeAdminUser()} onSaved={() => {}} onClose={onClose} />);
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalled();
    expect(api.admin.setUserBadges).not.toHaveBeenCalled();
  });
});
