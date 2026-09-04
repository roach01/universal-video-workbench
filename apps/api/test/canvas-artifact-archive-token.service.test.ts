import { describe, expect, it, vi } from 'vitest';
import { CanvasArtifactArchiveTokenService } from '../src/runs/canvas-artifact-archive-token.service.js';

describe('CanvasArtifactArchiveTokenService', () => {
  it('issues a short-lived token bound to one user and canvas', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-04T12:00:00.000Z'));
    const service = new CanvasArtifactArchiveTokenService({
      getOrThrow: () => 'archive-token-test-secret'.repeat(2),
    } as never);

    const issued = service.issue('user-1', 'canvas-1');

    expect(issued).toMatchObject({ expiresIn: 300 });
    expect(issued.url).toMatch(/^runs\/artifacts\/archive-download\//);
    expect(service.verify(issued.url.split('/').at(-1)!)).toEqual({ userId: 'user-1', canvasId: 'canvas-1' });
    vi.useRealTimers();
  });

  it('rejects tampered and expired tokens', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-04T12:00:00.000Z'));
    const service = new CanvasArtifactArchiveTokenService({
      getOrThrow: () => 'archive-token-test-secret'.repeat(2),
    } as never);
    const token = service.issue('user-1', 'canvas-1').url.split('/').at(-1)!;
    const [body, signature] = token.split('.') as [string, string];
    const tampered = `${body}.${signature.startsWith('a') ? 'b' : 'a'}${signature.slice(1)}`;

    expect(() => service.verify(tampered)).toThrow();
    vi.advanceTimersByTime(300_001);
    expect(() => service.verify(token)).toThrow();
    vi.useRealTimers();
  });
});
