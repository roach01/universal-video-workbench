import { describe, expect, it } from 'vitest';
import { CapabilitiesController } from '../src/capabilities/capabilities.controller.js';

function controller(driver: 'r2' | 'local', apiKey = 'api-key') {
  return new CapabilitiesController({
    getOrThrow: (key: string) => key === 'ASSET_STORAGE_DRIVER' ? driver : key === 'APIMART_API_KEY' ? apiKey : ['deepseek-v4-flash'],
  } as never);
}

describe('CapabilitiesController', () => {
  it('disables image generation with a reason for local storage', () => {
    expect(controller('local').getCapabilities().image).toEqual({
      model: 'gpt-image-2',
      maxReferenceImages: 16,
      enabled: false,
      reason: '本地素材无法被外部 Provider 抓取，请切回 R2 或不挂参考图。',
    });
  });

  it('reports image generation enabled when R2 and APIMart are configured', () => {
    expect(controller('r2').getCapabilities()).toMatchObject({
      storage: { driver: 'r2' },
      image: { enabled: true, reason: null },
    });
  });
});
