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

    const result = await service.create('user-1', { kind: 'deepseek', apiKey: 'sk-deepseek-1234' });

    expect(providers.listModels).toHaveBeenCalledWith(expect.objectContaining({ kind: 'deepseek', baseUrl: 'https://api.deepseek.com', apiKey: 'sk-deepseek-1234' }));
    expect(prisma.textProviderConfig.create).toHaveBeenCalledWith({ data: expect.objectContaining({ apiKeyCiphertext: 'cipher', apiKeyHint: '••••1234', discoveredModels: ['deepseek-chat', 'deepseek-reasoner'] }) });
    expect(result).not.toHaveProperty('apiKey');
    expect(result).not.toHaveProperty('apiKeyCiphertext');
    expect(result.models).toEqual([{ id: 'deepseek-chat', source: 'discovered' }, { id: 'deepseek-reasoner', source: 'discovered' }]);
  });

  it('allows manual models for an OpenAI-compatible config when discovery fails', async () => {
    const prisma = { textProviderConfig: {
      create: vi.fn(({ data }) => Promise.resolve(record(data))),
    } };
    const credentials = { encrypt: vi.fn().mockReturnValue({ ciphertext: 'cipher', iv: 'iv', authTag: 'tag' }) };
    const providers = { listModels: vi.fn().mockRejectedValue(new DomainError('TEXT_PROVIDER_MODEL_DISCOVERY_FAILED', '获取失败', HttpStatus.BAD_GATEWAY)) };
    const service = new TextProviderConfigsService(prisma as never, credentials as never, providers as never);

    const result = await service.create('user-1', {
      kind: 'openai-compatible', name: '公司网关', baseUrl: 'https://llm.example.com/v1/', apiKey: 'secret', manualModelIds: ['custom-model'],
    });

    expect(prisma.textProviderConfig.create).toHaveBeenCalledWith({ data: expect.objectContaining({ baseUrl: 'https://llm.example.com/v1', discoveredModels: [], manualModels: ['custom-model'], modelsFetchedAt: null }) });
    expect(result.models).toEqual([{ id: 'custom-model', source: 'manual' }]);
  });

  it('does not persist a DeepSeek config when model discovery fails', async () => {
    const prisma = { textProviderConfig: { findFirst: vi.fn().mockResolvedValue(null), create: vi.fn() } };
    const providers = { listModels: vi.fn().mockRejectedValue(new DomainError('TEXT_PROVIDER_MODEL_DISCOVERY_FAILED', '连接失败', HttpStatus.BAD_GATEWAY)) };
    const service = new TextProviderConfigsService(prisma as never, { encrypt: vi.fn() } as never, providers as never);

    await expect(service.create('user-1', { kind: 'deepseek', apiKey: 'invalid-key' })).rejects.toMatchObject({ code: 'TEXT_PROVIDER_MODEL_DISCOVERY_FAILED' });
    expect(prisma.textProviderConfig.create).not.toHaveBeenCalled();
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
});
