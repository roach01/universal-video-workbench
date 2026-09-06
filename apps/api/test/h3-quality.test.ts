import { describe, expect, it, vi } from 'vitest';
import { H3QualityService } from '../src/worker/h3-quality.service.js';

describe('H3 final input review lifetime', () => {
  it.each(['pass', 'invalid', 'reference-error'] as const)('detaches its isolated reviewer after %s', async (outcome) => {
    const runtime = {
      startThread: vi.fn().mockResolvedValue('review-thread'),
      runTurn: vi.fn().mockResolvedValue({ status: 'completed', text: outcome === 'invalid' ? 'bad JSON' : JSON.stringify({ pass: true, issues: [], notes: [] }) }),
      detachThreadTree: vi.fn().mockResolvedValue(undefined),
    };
    const providers = { models: vi.fn().mockResolvedValue([{ id: 'gpt-6-astra', supportedReasoningEfforts: [{ effort: 'high' }] }]) };
    const prisma = { auditLog: { findFirst: vi.fn().mockResolvedValue(null), create: vi.fn() }, agentProviderSetting: { findUnique: vi.fn().mockResolvedValue(null) } };
    const assets = { createProviderReference: outcome === 'reference-error' ? vi.fn().mockRejectedValue(new Error('Unavailable reference')) : vi.fn().mockResolvedValue('https://example.com/reference.jpg') };
    const service = new H3QualityService(runtime as never, providers as never, prisma as never, assets as never);
    const result = service.review('user', 'hash', { prompt: 'frozen input' }, ['image']);
    if (outcome === 'pass') await expect(result).resolves.toMatchObject({ pass: true });
    else {
      await expect(result).rejects.toThrow();
      expect(prisma.auditLog.create).not.toHaveBeenCalled();
    }
    expect(runtime.detachThreadTree).toHaveBeenCalledExactlyOnceWith('user', 'review-thread');
  });
});
