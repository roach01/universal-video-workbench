import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TextProviderService } from '../src/providers/text-provider.service.js';

const openAiMocks = vi.hoisted(() => ({
  list: vi.fn(),
  create: vi.fn(),
  constructor: vi.fn(),
}));

vi.mock('openai', () => {
  class APIError extends Error { status = 500; }
  return {
    default: class OpenAI {
      static APIError = APIError;
      models = { list: openAiMocks.list };
      chat = { completions: { create: openAiMocks.create } };
      constructor(options: unknown) { openAiMocks.constructor(options); }
    },
  };
});

const config = {
  getOrThrow: (key: string) => key === 'TEXT_PROVIDER_TIMEOUT_MS' ? 12_000 : undefined,
};
const serverConfig = { getNetworkPolicies: vi.fn().mockResolvedValue({ providers: { textProviderAllowedPrivateHosts: ['127.0.0.1'] } }) };

describe('TextProviderService', () => {
  beforeEach(() => vi.clearAllMocks());

  it('discovers DeepSeek models through the fixed official base URL', async () => {
    openAiMocks.list.mockResolvedValue({ data: [{ id: 'deepseek-reasoner' }, { id: 'deepseek-chat' }] });
    const service = new TextProviderService({} as never, {} as never, config as never, serverConfig as never);

    const models = await service.listModels({ kind: 'deepseek', name: 'DeepSeek', baseUrl: 'https://api.deepseek.com', apiKey: 'secret' });

    expect(models).toEqual(['deepseek-chat', 'deepseek-reasoner']);
    expect(openAiMocks.constructor).toHaveBeenCalledWith(expect.objectContaining({ baseURL: 'https://api.deepseek.com', apiKey: 'secret', maxRetries: 0 }));
  });

  it('runs an OpenAI-compatible chat with the selected user model', async () => {
    openAiMocks.create.mockResolvedValue({ choices: [{ message: { content: '优化后的提示词' } }] });
    const prisma = { textProviderConfig: { findFirst: vi.fn().mockResolvedValue({
      id: 'cfg-1', userId: 'user-1', name: '本地网关', kind: 'openai-compatible', baseUrl: 'http://127.0.0.1:8080/v1',
      apiKeyCiphertext: 'cipher', apiKeyIv: 'iv', apiKeyAuthTag: 'tag', discoveredModels: ['model-a'], manualModels: [],
    }) } };
    const credentials = { decrypt: vi.fn().mockReturnValue('local-key') };
    const onSubmitting = vi.fn().mockResolvedValue(undefined);
    const service = new TextProviderService(prisma as never, credentials as never, config as never, serverConfig as never);

    const result = await service.generate({ userId: 'user-1', configId: 'cfg-1', model: 'model-a', prompt: '优化', onSubmitting });

    expect(onSubmitting).toHaveBeenCalledWith('openai-compatible');
    expect(openAiMocks.create).toHaveBeenCalledWith({ model: 'model-a', messages: [{ role: 'user', content: '优化' }] });
    expect(result).toEqual({ text: '优化后的提示词', provider: 'openai-compatible', configName: '本地网关' });
  });

  it('rejects an OpenAI-compatible endpoint on a protected network', async () => {
    const service = new TextProviderService({} as never, {} as never, config as never, serverConfig as never);

    await expect(service.listModels({
      kind: 'openai-compatible', name: '危险地址', baseUrl: 'http://169.254.169.254/v1', apiKey: 'secret',
    })).rejects.toMatchObject({ code: 'TEXT_PROVIDER_HOST_REJECTED' });
    expect(openAiMocks.list).not.toHaveBeenCalled();
  });
});
