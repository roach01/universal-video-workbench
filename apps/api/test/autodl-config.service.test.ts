import { describe, expect, it, vi } from 'vitest';
import { AutoDlConfigService } from '../src/autodl-config/autodl-config.service.js';

const now = new Date('2026-09-02T00:00:00.000Z');
const stored = {
  id: 'autodl-1', userId: 'user-1', apiTokenCiphertext: 'cipher', apiTokenIv: 'iv', apiTokenAuthTag: 'tag',
  apiTokenHint: '••••1234', enabled: true, createdAt: now, updatedAt: now,
};

describe('AutoDlConfigService', () => {
  it('encrypts a user token and exposes exactly the supported models', async () => {
    const prisma = { autoDlConfig: { findUnique: vi.fn().mockResolvedValue(null), upsert: vi.fn().mockResolvedValue(stored) } };
    const credentials = { encrypt: vi.fn().mockReturnValue({ ciphertext: 'cipher', iv: 'iv', authTag: 'tag' }) };
    const service = new AutoDlConfigService(prisma as never, credentials as never, {} as never);

    const result = await service.update('user-1', { apiToken: 'token-1234', enabled: true });

    expect(credentials.encrypt).toHaveBeenCalledWith('token-1234');
    expect(result.models).toEqual([
      'minimax_h3_image_audio_to_video_v2_15s',
      'minimax_h3_lightx2v_v5_15s',
      'minimax_h3_lightx2v_v5',
    ]);
    expect(result).not.toHaveProperty('apiToken');
  });

  it('uses the saved encrypted token for execution and connection tests', async () => {
    const prisma = { autoDlConfig: { findUnique: vi.fn().mockResolvedValue(stored) } };
    const credentials = { decrypt: vi.fn().mockReturnValue('saved-token') };
    const provider = { testConnection: vi.fn().mockResolvedValue({ ok: true, message: 'AutoDL Token 有效' }) };
    const service = new AutoDlConfigService(prisma as never, credentials as never, provider as never);

    await expect(service.resolve('user-1')).resolves.toEqual({ apiToken: 'saved-token' });
    await expect(service.test('user-1', {})).resolves.toEqual({ ok: true, message: 'AutoDL Token 有效' });
    expect(provider.testConnection).toHaveBeenCalledWith('saved-token');
  });

  it('requires a token on first save', async () => {
    const service = new AutoDlConfigService(
      { autoDlConfig: { findUnique: vi.fn().mockResolvedValue(null) } } as never,
      {} as never,
      {} as never,
    );
    await expect(service.update('user-1', { enabled: true })).rejects.toMatchObject({ code: 'AUTODL_TOKEN_REQUIRED' });
  });
});
