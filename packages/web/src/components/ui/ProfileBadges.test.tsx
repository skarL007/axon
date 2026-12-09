import { describe, it, expect } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';

import { ProfileBadges } from './ProfileBadges';

describe('ProfileBadges', () => {
  it('renders the known badges in display order with accessible names', () => {
    render(<ProfileBadges badges={['axon_plus', 'beloved', 'instance_admin']} />);
    const list = screen.getByRole('list', { name: 'Badges' });
    const badges = within(list).getAllByRole('img');
    expect(badges.map(b => b.getAttribute('data-profile-badge'))).toEqual(['instance_admin', 'beloved', 'axon_plus']);
    expect(badges[1]).toHaveAccessibleName('Beloved: Much loved by this community.');
    expect(badges[2]).toHaveAccessibleName('Axon+: Every Nitro perk, free.');
  });

  it('ignores ids this client does not know and duplicates', () => {
    render(<ProfileBadges badges={['from_a_newer_peer', 'founder', 'founder']} />);
    expect(screen.getAllByRole('img')).toHaveLength(1);
    expect(screen.queryByText('from_a_newer_peer')).toBeNull();
  });

  it('renders nothing without a known badge', () => {
    const { container } = render(<ProfileBadges badges={['mystery']} />);
    expect(container).toBeEmptyDOMElement();
    expect(render(<ProfileBadges badges={undefined} />).container).toBeEmptyDOMElement();
  });

  it('shows the name and description in a tooltip on hover and on keyboard focus', async () => {
    render(<ProfileBadges badges={['night_owl', 'early_member']} />);
    const [early, owl] = screen.getAllByRole('img');

    fireEvent.mouseEnter(owl.parentElement!);
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Night owl · Most active after midnight.');
    fireEvent.mouseLeave(owl.parentElement!);
    expect(screen.queryByRole('tooltip')).toBeNull();

    act(() => early.focus());
    expect(await screen.findByRole('tooltip')).toHaveTextContent("Early member · Joined in this instance's first 30 days.");
    act(() => early.blur());
    expect(screen.queryByRole('tooltip')).toBeNull();
  });
});
