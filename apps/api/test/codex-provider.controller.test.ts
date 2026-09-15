import { describe, expect, it, vi } from 'vitest';
import { CodexProviderController } from '../src/agent-providers/codex-provider.controller.js';

describe('Codex login entry', () => {
  it('uses device-code login in both local and Docker deployments', async () => {
    const providers = { connect: vi.fn().mockResolvedValue({ state: 'CONNECTING' }) };
    await new CodexProviderController(providers as never).connect({ id: 'user-1' } as never);
    expect(providers.connect).toHaveBeenCalledWith('user-1', false);
  });
});
