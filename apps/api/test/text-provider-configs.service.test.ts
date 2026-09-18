import { HttpStatus } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { DomainError } from '../src/common/domain-error.js';
import { TextProviderCredentialsService } from '../src/providers/text-provider-credentials.service.js';
import { TextProviderConfigsService } from '../src/text-provider-configs/text-provider-configs.service.js';

const now = new Date('2026-08-27T00:00:00.000Z');

function record(data: Record<string, unknown>) {
  return { id: 'text-config-1', userId: 'user-1', createdAt: now, updatedAt: now, ...data };
}

describe('TextProviderCredentialsService', () => {
  it('encrypts API keys with authenticated encryption', () => {
    const key = Buffer.alloc(32, 7).toString('base64');
    const service = new TextProviderCredentialsService({ getOrThrow: (name: string) => name === 'TEXT_PROVIDER_ENCRYPTION_KEY' ? key : 'test' } as never);
    const encrypted = service.encrypt('sk-secret-value');

    expect(encrypted.ciphertext).not.toContain('sk-secret-value');
    expect(service.decrypt(encrypted)).toBe('sk-secret-value');
  });
});

describe('TextProviderConfigsService', () => {

  it('creates a dedicated DeepSeek config without exposing the API key', async () => {
    const prisma = { textProviderConfig: {
      findFirst: vi.fn().mockResolvedValue(null),
      create: vi.fn(({ data }) => Promise.resolve(record(data))),
    } };
    const credentials = { encrypt: vi.fn().mockReturnValue({ ciphertext: 'cipher', iv: 'iv', authTag: 'tag' }) };
    const providers = { listModels: vi.fn().mockResolvedValue(['deepseek-chat', 'deepseek-reasoner']) };
    const service = new TextProviderConfigsService(prisma as never, credentials as never, providers as never);

    const result = await service.create('user-1', { kind: 'deepseek', apiKey: 'sk-deepseek-1234', visionModelIds: [] });

    expect(providers.listModels).toHaveBeenCalledWith(expect.objectContaining({ kind: 'deepseek', baseUrl: 'https://api.deepseek.com', apiKey: 'sk-deepseek-1234' }));
    expect(prisma.textProviderConfig.create).toHaveBeenCalledWith({ data: expect.objectContaining({ apiKeyCiphertext: 'cipher', apiKeyHint: '••••1234', discoveredModels: ['deepseek-chat', 'deepseek-reasoner'], visionModelIds: [] }) });
    expect(result).not.toHaveProperty('apiKey');
    expect(result).not.toHaveProperty('apiKeyCiphertext');
    expect(result).not.toHaveProperty('supportsVision');
    expect(result.models).toEqual([
      { id: 'deepseek-chat', source: 'discovered', supportsVision: false, supportsAudio: false },
      { id: 'deepseek-reasoner', source: 'discovered', supportsVision: false, supportsAudio: false },
    ]);
  });

  it('allows manual models for an OpenAI-compatible config when discovery fails', async () => {
    const prisma = { textProviderConfig: {
      create: vi.fn(({ data }) => Promise.resolve(record(data))),
    } };
    const credentials = { encrypt: vi.fn().mockReturnValue({ ciphertext: 'cipher', iv: 'iv', authTag: 'tag' }) };
    const providers = { listModels: vi.fn().mockRejectedValue(new DomainError('TEXT_PROVIDER_MODEL_DISCOVERY_FAILED', '获取失败', HttpStatus.BAD_GATEWAY)) };
    const service = new TextProviderConfigsService(prisma as never, credentials as never, providers as never);

    const result = await service.create('user-1', {
      kind: 'openai-compatible', name: '公司网关', baseUrl: 'https://llm.example.com/v1/', apiKey: 'secret', manualModelIds: ['custom-model'], visionModelIds: ['custom-model'],
    });

    expect(prisma.textProviderConfig.create).toHaveBeenCalledWith({ data: expect.objectContaining({ baseUrl: 'https://llm.example.com/v1', discoveredModels: [], manualModels: ['custom-model'], modelsFetchedAt: null }) });
    expect(result.models).toEqual([{ id: 'custom-model', source: 'manual', supportsVision: true, supportsAudio: false }]);
  });

  it('does not persist a DeepSeek config when model discovery fails', async () => {
    const prisma = { textProviderConfig: { findFirst: vi.fn().mockResolvedValue(null), create: vi.fn() } };
    const providers = { listModels: vi.fn().mockRejectedValue(new DomainError('TEXT_PROVIDER_MODEL_DISCOVERY_FAILED', '连接失败', HttpStatus.BAD_GATEWAY)) };
    const service = new TextProviderConfigsService(prisma as never, { encrypt: vi.fn() } as never, providers as never);

    await expect(service.create('user-1', { kind: 'deepseek', apiKey: 'invalid-key', visionModelIds: [] })).rejects.toMatchObject({ code: 'TEXT_PROVIDER_MODEL_DISCOVERY_FAILED' });
    expect(prisma.textProviderConfig.create).not.toHaveBeenCalled();
  });

  it('rejects image-input selections that are not in the fetched model list', async () => {
    const prisma = { textProviderConfig: { findFirst: vi.fn().mockResolvedValue(null), create: vi.fn() } };
    const credentials = { encrypt: vi.fn().mockReturnValue({ ciphertext: 'cipher', iv: 'iv', authTag: 'tag' }) };
    const providers = { listModels: vi.fn().mockResolvedValue(['deepseek-v4-pro']) };
    const service = new TextProviderConfigsService(prisma as never, credentials as never, providers as never);

    await expect(service.create('user-1', {
      kind: 'deepseek', apiKey: 'sk-deepseek-1234', visionModelIds: ['missing-model'],
    })).rejects.toMatchObject({ code: 'TEXT_PROVIDER_VISION_MODEL_UNAVAILABLE' });
    expect(prisma.textProviderConfig.create).not.toHaveBeenCalled();
  });

  it('keeps image-input selections only for models that still exist after refresh', async () => {
    const config = record({
      name: 'DeepSeek', kind: 'deepseek', baseUrl: 'https://api.deepseek.com',
      apiKeyCiphertext: 'cipher', apiKeyIv: 'iv', apiKeyAuthTag: 'tag', apiKeyHint: '••••1234',
      discoveredModels: ['deepseek-v4-flash', 'deepseek-v4-pro'], manualModels: [],
      visionModelIds: ['deepseek-v4-flash', 'deepseek-v4-pro'], modelsFetchedAt: now,
    });
    const prisma = { textProviderConfig: {
      findFirst: vi.fn().mockResolvedValue(config),
      update: vi.fn(({ data }) => Promise.resolve({ ...config, ...data })),
    } };
    const providers = {
      connection: vi.fn().mockReturnValue({ kind: 'deepseek', name: 'DeepSeek', baseUrl: 'https://api.deepseek.com', apiKey: 'secret' }),
      listModels: vi.fn().mockResolvedValue(['deepseek-v4-pro']),
    };
    const service = new TextProviderConfigsService(prisma as never, {} as never, providers as never);

    await expect(service.refreshModels('user-1', 'text-config-1')).resolves.toMatchObject({
      models: [{ id: 'deepseek-v4-pro', source: 'discovered', supportsVision: true }],
    });
    expect(prisma.textProviderConfig.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ visionModelIds: ['deepseek-v4-pro'] }),
    }));
  });

  it('scopes listing and hard deletion to the current user', async () => {
    const prisma = { textProviderConfig: {
      findMany: vi.fn().mockResolvedValue([]),
      deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
    } };
    const service = new TextProviderConfigsService(prisma as never, {} as never, {} as never);

    await service.list('user-2');
    await service.remove('user-2', 'config-1');

    expect(prisma.textProviderConfig.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { userId: 'user-2' } }));
    expect(prisma.textProviderConfig.deleteMany).toHaveBeenCalledWith({ where: { id: 'config-1', userId: 'user-2' } });
  });

  it('stores audio capability per model, preserves it on unrelated edits and removes stale selections', async () => {
    let current = record({ name: 'Audio', kind: 'openai-compatible', baseUrl: 'https://audio.example.test/v1', discoveredModels: ['audio-model', 'text-model'], manualModels: [], visionModelIds: [], audioModelIds: [] });
    const prisma = { textProviderConfig: {
      findFirst: vi.fn(async () => current),
      update: vi.fn(async ({ data }) => { current = { ...current, ...data }; return current; }),
    } };
    const providers = { connection: () => ({ apiKey: 'test-only' }), listModels: vi.fn().mockResolvedValue(['audio-model', 'text-model']) };
    const service = new TextProviderConfigsService(prisma as never, {} as never, providers as never);
    const input = { kind: 'openai-compatible' as const, name: 'Audio', baseUrl: 'https://audio.example.test/v1', manualModelIds: [] };
    const result = await service.update('user-1', 'text-config-1', { ...input, audioModelIds: ['audio-model'] });
    expect(result.models).toEqual([
      { id: 'audio-model', source: 'discovered', supportsVision: false, supportsAudio: true },
      { id: 'text-model', source: 'discovered', supportsVision: false, supportsAudio: false },
    ]);
    await service.update('user-1', 'text-config-1', input);
    expect(current).toMatchObject({ audioModelIds: ['audio-model'] });
    await expect(service.update('user-1', 'text-config-1', { ...input, audioModelIds: ['missing'] })).rejects.toMatchObject({ code: 'TEXT_PROVIDER_AUDIO_MODEL_UNAVAILABLE' });
    providers.listModels.mockResolvedValue(['text-model']);
    expect((await service.refreshModels('user-1', 'text-config-1')).models).toEqual([{ id: 'text-model', source: 'discovered', supportsVision: false, supportsAudio: false }]);
    expect(current).toMatchObject({ audioModelIds: [] });
  });

  it('stores a user-selected media naming model from an owned provider config', async () => {
    const prisma = {
      user: {
        findUnique: vi.fn().mockResolvedValue({ mediaNamingTextProviderConfigId: 'config-1', mediaNamingTextModelId: 'small-model' }),
        update: vi.fn().mockResolvedValue({}),
      },
      textProviderConfig: {
        findFirst: vi.fn().mockResolvedValue({ discoveredModels: ['small-model'], manualModels: [] }),
      },
    };
    const service = new TextProviderConfigsService(prisma as never, {} as never, {} as never);

    await expect(service.mediaNamingPreference('user-1')).resolves.toEqual({ textProviderConfigId: 'config-1', textModelId: 'small-model' });
    await expect(service.updateMediaNamingPreference('user-1', { textProviderConfigId: 'config-1', textModelId: 'small-model' })).resolves.toEqual({ textProviderConfigId: 'config-1', textModelId: 'small-model' });

    expect(prisma.textProviderConfig.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'config-1', userId: 'user-1' } }));
    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: 'user-1' },
      data: { mediaNamingTextProviderConfigId: 'config-1', mediaNamingTextModelId: 'small-model' },
    });
  });

  it('falls back to automatic selection when a saved naming model is no longer available', async () => {
    const prisma = {
      user: { findUnique: vi.fn().mockResolvedValue({ mediaNamingTextProviderConfigId: 'deleted-config', mediaNamingTextModelId: 'deleted-model' }) },
      textProviderConfig: { findFirst: vi.fn().mockResolvedValue(null) },
    };
    const service = new TextProviderConfigsService(prisma as never, {} as never, {} as never);

    await expect(service.mediaNamingPreference('user-1')).resolves.toEqual({ textProviderConfigId: null, textModelId: null });
  });
});
