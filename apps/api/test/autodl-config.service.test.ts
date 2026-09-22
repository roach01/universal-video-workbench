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
      'minimax_h3_z0901',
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

    await expect(service.resolve('user-1')).resolves.toMatchObject({ apiToken: 'saved-token' });
    await expect(service.test('user-1', {})).resolves.toEqual({ ok: true, message: 'AutoDL Token 有效' });
    expect(provider.testConnection).toHaveBeenCalledWith('saved-token');
  });

  it('encrypts multiple user tokens and formats hint with count', async () => {
    const prisma = { autoDlConfig: { findUnique: vi.fn().mockResolvedValue(null), upsert: vi.fn().mockImplementation(({ create }) => Promise.resolve({ ...stored, ...create })) } };
    const credentials = {
      encrypt: vi.fn().mockReturnValue({ ciphertext: 'cipher-multi', iv: 'iv', authTag: 'tag' }),
      decrypt: vi.fn().mockReturnValue(JSON.stringify(['token-1111', 'token-2222', 'token-3333'])),
    };
    const service = new AutoDlConfigService(prisma as never, credentials as never, {} as never);

    const result = await service.update('user-1', {
      apiToken: 'token-1111\ntoken-2222, token-3333',
      enabled: true,
    });

    expect(credentials.encrypt).toHaveBeenCalledWith(JSON.stringify(['token-1111', 'token-2222', 'token-3333']));
    expect(result.tokenCount).toBe(3);
    expect(result.apiTokenHint).toBe('••••1111 (+2)');
    expect(result.apiTokenHints).toEqual(['••••1111', '••••2222', '••••3333']);
  });

  it('load-balances requests across multiple keys using least-in-flight and round-robin', async () => {
    const multiStored = {
      ...stored,
      apiTokenCiphertext: 'cipher-multi',
      apiTokenHint: '••••1111 (+2)',
    };
    const prisma = { autoDlConfig: { findUnique: vi.fn().mockResolvedValue(multiStored) } };
    const credentials = {
      decrypt: vi.fn().mockReturnValue(JSON.stringify(['token-A', 'token-B', 'token-C'])),
    };
    const service = new AutoDlConfigService(prisma as never, credentials as never, {} as never);

    const conn1 = await service.resolve('user-1');
    const conn2 = await service.resolve('user-1');
    const conn3 = await service.resolve('user-1');

    expect([conn1.apiToken, conn2.apiToken, conn3.apiToken].sort()).toEqual(['token-A', 'token-B', 'token-C']);

    // Release conn2 (its token now has 0 in-flight while others have 1)
    conn2.release?.();

    // conn4 should pick the least in-flight token, which is conn2's token!
    const conn4 = await service.resolve('user-1');
    expect(conn4.apiToken).toBe(conn2.apiToken);

    conn1.release?.();
    conn3.release?.();
    conn4.release?.();
  });

  it('tests each token and reports total valid count or specific failure', async () => {
    const multiStored = { ...stored, apiTokenCiphertext: 'cipher-multi' };
    const prisma = { autoDlConfig: { findUnique: vi.fn().mockResolvedValue(multiStored) } };
    const credentials = { decrypt: vi.fn().mockReturnValue(JSON.stringify(['token-1', 'token-2'])) };
    const provider = { testConnection: vi.fn().mockResolvedValue({ ok: true, message: 'AutoDL Token 有效' }) };
    const service = new AutoDlConfigService(prisma as never, credentials as never, provider as never);

    const result = await service.test('user-1', {});
    expect(result).toEqual({ ok: true, message: '全部 2 个 AutoDL Token 均有效' });
    expect(provider.testConnection).toHaveBeenCalledTimes(2);

    provider.testConnection.mockResolvedValueOnce({ ok: true, message: 'AutoDL Token 有效' });
    provider.testConnection.mockRejectedValueOnce(new Error('Token 过期'));
    await expect(service.test('user-1', { apiTokens: ['token-1', 'invalid-token'] })).rejects.toMatchObject({
      code: 'AUTODL_CONNECTION_FAILED',
      message: expect.stringContaining('第 2 个 Token 验证失败'),
    });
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
