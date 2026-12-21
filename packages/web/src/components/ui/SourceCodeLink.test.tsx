import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { SourceCodeLink } from './SourceCodeLink';

describe('SourceCodeLink', () => {
  it('bounds width with max-w-full min-w-0 in inline layout', () => {
    render(
      <SourceCodeLink
        sourceCodeUrl="https://github.com/skarL007/axon"
        version="1.8.7"
        commit="04dbe81a"
      />,
    );

    const link = screen.getByRole('link', { name: /Source code.*v1\.8\.7 \(04dbe81a\)/i });
    expect(link).toHaveAttribute('href', 'https://github.com/skarL007/axon');
    expect(link.className).toContain('max-w-full');
    expect(link.className).toContain('min-w-0');
  });

  it('stacks version and commit onto a second bounded line in narrow sidebar layout', () => {
    render(
      <SourceCodeLink
        sourceCodeUrl="https://github.com/skarL007/axon"
        version="1.8.7"
        commit="04dbe81a"
        layout="stacked"
      />,
    );

    const link = screen.getByRole('link');
    expect(link.className).toContain('max-w-full');
    expect(link.className).toContain('min-w-0');
    expect(screen.getByText('Source code (AGPL)')).toHaveClass('truncate');
    expect(screen.getByText('v1.8.7 (04dbe81a)')).toHaveClass('truncate');
  });

  it('refuses to render unsafe non-HTTP sourceCodeUrl values', () => {
    const { container } = render(<SourceCodeLink sourceCodeUrl="javascript:alert(1)" version="1.8.14" />);
    expect(container.firstChild).toBeNull();
  });
});
