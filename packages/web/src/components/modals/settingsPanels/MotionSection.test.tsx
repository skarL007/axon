import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { initializeMotion, useMotionStore } from '../../../stores/motionStore';
import { MotionSection } from './MotionSection';

afterEach(() => {
  cleanup();
  useMotionStore.setState({ reducedMotion: false });
  delete document.documentElement.dataset.motion;
});

describe('motion preference', () => {
  it('applies immediately and persists the choice from Appearance', () => {
    const stop = initializeMotion();
    try {
      expect(document.documentElement.dataset.motion).toBe('system');
      render(<MotionSection />);
      fireEvent.click(screen.getByRole('switch', { name: 'Reduce animations' }));
      expect(document.documentElement.dataset.motion).toBe('reduced');
      expect(JSON.parse(localStorage.getItem('axon-motion')!).state.reducedMotion).toBe(true);
      fireEvent.click(screen.getByRole('switch', { name: 'Reduce animations' }));
      expect(document.documentElement.dataset.motion).toBe('system');
    } finally { stop(); }
  });
});
