import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { THEMES, type ThemeId } from '../stores/themeStore';

const cssPath = join(dirname(fileURLToPath(import.meta.url)), 'globals.css');
const css = readFileSync(cssPath, 'utf8');

function extractRuleBody(source: string, selector: string): string {
  const start = source.indexOf(selector);
  if (start < 0) throw new Error(`Selector not found in globals.css: ${selector}`);
  const open = source.indexOf('{', start);
  let depth = 1;
  let i = open + 1;
  while (i < source.length && depth > 0) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') depth -= 1;
    i += 1;
  }
  return source.slice(open + 1, i - 1);
}

function parseCssVars(body: string): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const match of body.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)) {
    vars[match[1]!] = match[2]!.trim();
  }
  return vars;
}

function relativeLuminance(rgbChannels: string): number {
  const parts = rgbChannels.split(/\s+/).map(Number);
  if (parts.length !== 3 || parts.some((n) => Number.isNaN(n))) {
    throw new Error(`Expected 3 RGB channels, got "${rgbChannels}"`);
  }
  const [r, g, b] = parts.map((channel) => {
    const s = channel / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function contrastRatio(a: string, b: string): number {
  const l1 = relativeLuminance(a);
  const l2 = relativeLuminance(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

const THEME_SELECTORS: Record<ThemeId, string> = {
  cinema: '  :root {',
  cyberpunk: ':root[data-theme="cyberpunk"] {',
  aurora: ':root[data-theme="aurora"] {',
  sakura: ':root[data-theme="sakura"] {',
};

const TEXT_TOKENS = [
  '--text-primary',
  '--text-message',
  '--text-secondary',
  '--text-tertiary',
  '--text-category',
  '--text-link',
  '--text-positive',
  '--text-warning',
  '--text-danger',
] as const;

const MATTE_SURFACES = [
  '--bg-chat',
  '--bg-channel',
  '--bg-elevated',
  '--bg-input',
] as const;

const REQUIRED_COLOR_TOKENS = [
  '--bg-base',
  '--bg-channel',
  '--bg-chat',
  '--bg-members',
  '--bg-elevated',
  '--bg-input',
  '--bg-overlay',
  '--border-hard',
  '--border-soft',
  '--accent-mint',
  '--accent-peach',
  '--accent-lavender',
  '--accent-sky',
  '--accent-amber',
  '--accent-rose',
  '--accent-coral',
  '--accent-primary',
  '--accent-primary-hover',
  '--accent-primary-active',
  ...TEXT_TOKENS,
  '--interactive-hover',
  '--interactive-active',
  '--interactive-selected',
  '--interactive-muted',
  '--status-online',
  '--status-idle',
  '--status-dnd',
  '--status-offline',
  '--glass-bg',
  '--glass-modal-bg',
  '--glass-border',
  '--glass-highlight',
  '--notification',
  '--focus-ring',
  '--marquee',
  '--beam',
] as const;

const themeVars: Record<ThemeId, Record<string, string>> = {
  cinema: parseCssVars(extractRuleBody(css, THEME_SELECTORS.cinema)),
  cyberpunk: parseCssVars(extractRuleBody(css, THEME_SELECTORS.cyberpunk)),
  aurora: parseCssVars(extractRuleBody(css, THEME_SELECTORS.aurora)),
  sakura: parseCssVars(extractRuleBody(css, THEME_SELECTORS.sakura)),
};

describe('Design system 4-theme WCAG AA & token invariants', () => {
  it.each(THEMES)('theme "%s" overrides the full color token contract', (theme) => {
    const vars = themeVars[theme];
    const missing = REQUIRED_COLOR_TOKENS.filter((token) => !(token in vars));
    expect(missing).toEqual([]);
  });

  it.each(THEMES)('theme "%s" clears WCAG AA (4.5:1) for every text tier on every matte surface', (theme) => {
    const vars = themeVars[theme];
    const failures: string[] = [];
    for (const textToken of TEXT_TOKENS) {
      for (const bgToken of MATTE_SURFACES) {
        const ratio = contrastRatio(vars[textToken]!, vars[bgToken]!);
        if (ratio < 4.5) {
          failures.push(`${theme}: ${textToken} on ${bgToken} = ${ratio.toFixed(2)}:1 (< 4.5)`);
        }
      }
    }
    expect(failures).toEqual([]);
  });

  it.each(THEMES)('theme "%s" clears WCAG AA (4.5:1) for white text on primary actions and notification badges', (theme) => {
    const vars = themeVars[theme];
    const white = '255 255 255';
    const fills = [
      '--accent-primary',
      '--accent-primary-hover',
      '--accent-primary-active',
      '--notification',
    ] as const;
    const failures: string[] = [];
    for (const fill of fills) {
      const ratio = contrastRatio(white, vars[fill]!);
      if (ratio < 4.5) {
        failures.push(`${theme}: white on ${fill} = ${ratio.toFixed(2)}:1 (< 4.5)`);
      }
    }
    expect(failures).toEqual([]);
  });

  it.each(THEMES)('theme "%s" clears WCAG 2.1 SC 1.4.11 (3.0:1) for --focus-ring on elevated and input surfaces', (theme) => {
    const vars = themeVars[theme];
    expect(contrastRatio(vars['--focus-ring']!, vars['--bg-elevated']!)).toBeGreaterThanOrEqual(3);
    expect(contrastRatio(vars['--focus-ring']!, vars['--bg-input']!)).toBeGreaterThanOrEqual(3);
  });

  it('does not reduce tertiary placeholder opacity in .input-embedded', () => {
    const inputEmbedded = extractRuleBody(css, '  .input-embedded {');
    expect(inputEmbedded).not.toMatch(/text-txt-tertiary\/\d+/);
    expect(inputEmbedded).toContain('placeholder:text-txt-tertiary');
  });

  it('keeps -webkit-backdrop-filter before backdrop-filter for Lightning CSS compatibility', () => {
    const blocks = css.match(/\{[^{}]*backdrop-filter[^{}]*\}/g) ?? [];
    expect(blocks.length).toBeGreaterThan(0);
    for (const block of blocks) {
      const prefixed = block.indexOf('-webkit-backdrop-filter');
      const unprefixed = block.search(/(?<!-webkit-)backdrop-filter/);
      if (prefixed !== -1 && unprefixed !== -1) {
        expect(prefixed).toBeLessThan(unprefixed);
      }
    }
  });

  it('themes em-emoji-picker for every non-default theme', () => {
    for (const theme of ['cyberpunk', 'aurora', 'sakura'] as const) {
      expect(css).toContain(`:root[data-theme="${theme}"] .emoji-picker-wrapper em-emoji-picker`);
    }
  });
});
