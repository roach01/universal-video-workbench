import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('global typography scale', () => {
  it('keeps interface text on named tokens with a 12px readable minimum', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/styles.css'), 'utf8');
    expect(css).toContain('--font-size-caption: 12px');
    expect(css).toContain('--font-size-label: 13px');
    expect(css).toContain('--font-size-body: 14px');

    const declarations = css.match(/(?:font-size|font)\s*:[^;{}]+/g) ?? [];
    const undersized = declarations.flatMap((declaration) => {
      const match = declaration.match(/(?:^|\s)(\d+(?:\.\d+)?)px(?:\/|\s|$)/);
      return match && Number(match[1]) < 12 ? [declaration] : [];
    });
    expect(undersized).toEqual([]);
  });

  it('keeps enlarged narrow-panel controls readable without clipping', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/styles.css'), 'utf8');
    expect(css).toMatch(/\.palette-tabs button\s*\{[^}]*white-space:\s*nowrap/);
    expect(css).toMatch(/\.agent-conversation-list > li > button\s*\{[^}]*min-height:\s*58px/);
    expect(css).toMatch(/\.agent-conversation-detail-header\s*\{[^}]*min-height:\s*52px/);
    expect(css).toMatch(/\.palette-footnote\s*\{[^}]*padding:\s*8px 14px/);
  });

  it('keeps the Agent panel stretched across the full inspector width', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/styles.css'), 'utf8');
    expect(css).toMatch(/\.canvas-side-content > \.agent-panel\s*\{[^}]*width:\s*100%/);
  });
});
