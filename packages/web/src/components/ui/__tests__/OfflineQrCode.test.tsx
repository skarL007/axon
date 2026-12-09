import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { encodeQrMatrix, OfflineQrCode } from '../OfflineQrCode';

describe('OfflineQrCode', () => {
  it('encodes short and long URLs into valid ISO 18004 QR matrices', () => {
    const shortMat = encodeQrMatrix('https://axon.example.com');
    expect(shortMat.version).toBe(2);
    expect(shortMat.size).toBe(25);
    expect(shortMat.modules.length).toBe(25 * 25);

    const longMat = encodeQrMatrix('https://my-self-hosted-axon-instance.example.org/channels/@me?invite=abc1234567890');
    expect(longMat.version).toBeGreaterThanOrEqual(5);
    expect(longMat.size).toBe(21 + 4 * (longMat.version - 1));
  });

  it('places valid 7x7 finder patterns at all three corners and fixed dark module', () => {
    const mat = encodeQrMatrix('https://meu-axon.exemplo.com');
    const at = (r: number, c: number) => mat.modules[r * mat.size + c];

    const checkFinder = (top: number, left: number) => {
      for (let dr = 0; dr < 7; dr++) {
        for (let dc = 0; dc < 7; dc++) {
          const onBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
          const inCore = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
          expect(at(top + dr, left + dc)).toBe(onBorder || inCore ? 1 : 0);
        }
      }
    };

    checkFinder(0, 0);
    checkFinder(0, mat.size - 7);
    checkFinder(mat.size - 7, 0);

    // Fixed dark module at (4 * version + 9, 8)
    expect(at(4 * mat.version + 9, 8)).toBe(1);

    // Alternating timing strips at row 6 and col 6 between finders
    for (let i = 8; i < mat.size - 8; i++) {
      expect(at(6, i)).toBe(i % 2 === 0 ? 1 : 0);
      expect(at(i, 6)).toBe(i % 2 === 0 ? 1 : 0);
    }
  });

  it('renders a single crisp offline SVG with quiet zone and accessible label', () => {
    render(
      <OfflineQrCode
        value="https://axon.example.com"
        size={144}
        ariaLabel="Scan to open Axon on mobile"
      />,
    );

    const svg = screen.getByRole('img', { name: 'Scan to open Axon on mobile' });
    expect(svg.tagName.toLowerCase()).toBe('svg');
    expect(svg.getAttribute('width')).toBe('144');
    expect(svg.getAttribute('height')).toBe('144');
    expect(svg.getAttribute('data-qr-version')).toBe('2');
    // 25 modules + 3 quiet zone on each side = 31
    expect(svg.getAttribute('viewBox')).toBe('0 0 31 31');

    const path = svg.querySelector('path');
    expect(path).toBeTruthy();
    expect(path!.getAttribute('d')!.length).toBeGreaterThan(200);
  });

  it('is deterministic for identical payloads and distinct for different payloads', () => {
    const a1 = encodeQrMatrix('https://alpha.example.com');
    const a2 = encodeQrMatrix('https://alpha.example.com');
    const b = encodeQrMatrix('https://beta.example.com');

    expect(Array.from(a1.modules)).toEqual(Array.from(a2.modules));
    expect(Array.from(a1.modules)).not.toEqual(Array.from(b.modules));
  });
});
