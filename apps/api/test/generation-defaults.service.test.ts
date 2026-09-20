import { describe, expect, it, vi } from 'vitest';
import { GenerationDefaultsService } from '../src/generation-defaults/generation-defaults.service.js';

const defaults = {
  text: { textProviderConfigId: 'text-1', textModelId: 'text-model' },
  image: { imageProviderConfigId: 'image-1', imageModelId: 'image-model' },
  video: { provider: 'comfyui' as const, comfyUiConfigId: 'video-1' },
};

describe('GenerationDefaultsService', () => {
  it('normalizes old APIMart defaults on read and write without affecting other selections', async () => {
    const saved = { text: null, image: { imageProviderConfigId: 'apimart', imageModelId: 'gpt-image-2.5-sunburst' }, video: null };
    const prisma = { user: { findUnique: vi.fn().mockResolvedValue({ generationDefaults: saved }), update: vi.fn().mockResolvedValue({}) } };
    const imageProviders = { list: vi.fn().mockResolvedValue([{ id: 'apimart', protocol: 'apimart-async', enabled: true, models: ['gpt-image-2.5-ext'] }]) };
    const service = new GenerationDefaultsService(prisma as never, imageProviders as never);
    const expected = { ...saved, image: { ...saved.image, imageModelId: 'gpt-image-2.5-ext', imageVersion: 'sunburst' } };
    await expect(service.get('user')).resolves.toEqual(expected);
    await expect(service.update('user', saved)).resolves.toEqual(expected);
    expect(prisma.user.update).toHaveBeenCalledWith({ where: { id: 'user' }, data: { generationDefaults: expected } });
  });
  it('stores valid user defaults for text, image, and video generation', async () => {
    const prisma = {
      user: { update: vi.fn().mockResolvedValue({}) },
      textProviderConfig: { findFirst: vi.fn().mockResolvedValue({ discoveredModels: ['text-model'], manualModels: [] }) },
      comfyUiConfig: { findFirst: vi.fn().mockResolvedValue({ id: 'video-1' }) },
    };
    const imageProviders = { list: vi.fn().mockResolvedValue([{ id: 'image-1', enabled: true, models: ['image-model'] }]) };
    const service = new GenerationDefaultsService(prisma as never, imageProviders as never);

    await expect(service.update('user-1', defaults)).resolves.toEqual(defaults);

    expect(prisma.textProviderConfig.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'text-1', userId: 'user-1' } }));
    expect(prisma.comfyUiConfig.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'video-1', userId: 'user-1' } }));
    expect(prisma.user.update).toHaveBeenCalledWith({ where: { id: 'user-1' }, data: { generationDefaults: defaults } });
  });

  it('rejects a text default that is not owned by the current user', async () => {
    const prisma = {
      user: { update: vi.fn() },
      textProviderConfig: { findFirst: vi.fn().mockResolvedValue(null) },
    };
    const service = new GenerationDefaultsService(prisma as never, { list: vi.fn() } as never);

    await expect(service.update('user-2', { text: defaults.text, image: null, video: null })).rejects.toMatchObject({ code: 'DEFAULT_TEXT_MODEL_UNAVAILABLE' });
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('drops deleted saved selections when defaults are read', async () => {
    const prisma = {
      user: { findUnique: vi.fn().mockResolvedValue({ generationDefaults: defaults }) },
      textProviderConfig: { findFirst: vi.fn().mockResolvedValue(null) },
      comfyUiConfig: { findFirst: vi.fn().mockResolvedValue(null) },
    };
    const imageProviders = { list: vi.fn().mockResolvedValue([]) };
    const service = new GenerationDefaultsService(prisma as never, imageProviders as never);

    await expect(service.get('user-1')).resolves.toEqual({ text: null, image: null, video: null });
  });

  it('accepts an AutoDL default only while the user configuration is enabled', async () => {
    const video = { provider: 'autodl' as const, autoDlModel: 'minimax_h3_lightx2v_v5_15s' as const };
    const prisma = {
      user: { update: vi.fn().mockResolvedValue({}) },
      autoDlConfig: { findFirst: vi.fn().mockResolvedValue({ id: 'autodl-1' }) },
    };
    const service = new GenerationDefaultsService(prisma as never, { list: vi.fn() } as never);

    await expect(service.update('user-1', { text: null, image: null, video })).resolves.toEqual({ text: null, image: null, video });
    expect(prisma.autoDlConfig.findFirst).toHaveBeenCalledWith({ where: { userId: 'user-1', enabled: true }, select: { id: true } });
  });
});
