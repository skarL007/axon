import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { InstanceInfoResponse } from '@backspace/shared';

// Stub AudioManager to avoid AudioWorkletNode reference error in jsdom.
// Reached transitively via the voice screens and stores.
vi.mock('../../audio/AudioManager', () => ({
  AudioManager: {
    getInstance: vi.fn().mockReturnValue({
      setOutputDevice: vi.fn(),
      setVolume: vi.fn(),
    }),
  },
}));

import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { api } from '../../api/client';
import { __resetHomeInstanceInfoForTests } from '../../hooks/useHomeInstanceInfo';
import { mobileScreenMap } from './MobileShell';
import { MobileScreenStack } from './MobileScreenStack';
import { useUIStore } from '../../stores/uiStore';

beforeEach(() => {
  __resetHomeInstanceInfoForTests();
  vi.spyOn(api.instance, 'info').mockReturnValue(new Promise<InstanceInfoResponse>(() => {}));
});

afterEach(() => {
  vi.restoreAllMocks();
  __resetHomeInstanceInfoForTests();
});

describe('MobileShell: backspace screen', () => {
  it('renders the Backspace page under the mobile header, without the page top bar', () => {
    const renderScreen = mobileScreenMap['backspace'];
    expect(renderScreen).toBeDefined();

    render(<MemoryRouter>{renderScreen?.()}</MemoryRouter>);

    const headings = screen.getAllByRole('heading', { level: 1, name: 'Axon' });
    // The mobile header's title, then the page's own heading.
    expect(headings).toHaveLength(2);
    expect(headings[0]?.closest('header')?.querySelector('button')).not.toBeNull();
    expect(screen.getByText('Open-source chat you can host yourself.')).toBeInTheDocument();
    // The page's top bar is the only place the member-list toggle lives.
    expect(screen.queryByRole('button', { name: 'Toggle Member List' })).toBeNull();
  });

  it('gives the page only the height the header leaves', () => {
    render(<MemoryRouter>{mobileScreenMap['backspace']?.()}</MemoryRouter>);

    // jsdom does no layout, so this pins the structure: the page's root is
    // `h-full`, and only a `flex-1 min-h-0` parent keeps that from resolving
    // to the whole screen and pushing the page's end under the stack's clip.
    const pageHeading = screen.getAllByRole('heading', { level: 1, name: 'Axon' })[1];
    const pageRoot = pageHeading?.closest('.bg-surface-chat');
    expect(pageRoot).not.toBeNull();
    expect(pageRoot?.parentElement).toHaveClass('flex-1', 'min-h-0', 'flex', 'flex-col');
  });
});

describe('MobileShell: study screen', () => {
  it('renders Study Mode under the mobile screen header with a labelled back button', () => {
    const renderScreen = mobileScreenMap['study'];
    expect(renderScreen).toBeDefined();

    render(<MemoryRouter>{renderScreen?.()}</MemoryRouter>);

    const heading = screen.getByRole('heading', { level: 1 });
    const header = heading.closest('header');
    expect(header).not.toBeNull();
    expect(header?.querySelector('button[aria-label="Back"]')).not.toBeNull();
    expect(screen.getByRole('tablist')).toBeInTheDocument();
  });
});

describe('MobileShell: explore screen', () => {
  it('renders Explore under the mobile screen header with a labelled back button and no desktop member-list toggle', () => {
    const renderScreen = mobileScreenMap['explore'];
    expect(renderScreen).toBeDefined();

    render(<MemoryRouter>{renderScreen?.()}</MemoryRouter>);

    const heading = screen.getByRole('heading', { level: 1, name: 'Explore' });
    const header = heading.closest('header');
    expect(header).not.toBeNull();
    expect(header?.querySelector('button[aria-label="Back"]')).not.toBeNull();
    expect(screen.queryByRole('button', { name: 'Toggle Member List' })).toBeNull();
  });
});

describe('MobileScreenStack accessibility', () => {
  afterEach(() => {
    useUIStore.setState({ mobileStack: [] });
  });

  it('marks obscured root and non-top stacked screens as aria-hidden and inert', () => {
    useUIStore.setState({
      mobileStack: [
        { screen: 'first' },
        { screen: 'second' },
      ],
    });

    const { container } = render(
      <MobileScreenStack
        rootScreen={<button type="button">Root Action</button>}
        screenMap={{
          first: () => <button type="button">First Action</button>,
          second: () => <button type="button">Top Action</button>,
        }}
      />,
    );

    const rootBtn = container.querySelector('button')!;
    expect(rootBtn.closest('[aria-hidden="true"]')).not.toBeNull();
    expect(rootBtn.closest('[inert]')).not.toBeNull();

    const visibleButtons = screen.getAllByRole('button');
    expect(visibleButtons).toHaveLength(1);
    expect(visibleButtons[0]).toHaveTextContent('Top Action');
  });
});
