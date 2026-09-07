import { describe, expect, it } from 'vitest';
import { productionProviderCapabilitySchema } from '@uvb/contracts';
import { ProductionCapabilityRegistry } from '../src/agent-production/production-capability.registry.js';

describe('H3 reference frame capabilities', () => {
  it('distinguishes prompt-defined first/last frames from dedicated endpoint inputs', () => {
    const registry = new ProductionCapabilityRegistry();
    const capabilities = registry.list();
    expect(capabilities).toHaveLength(4);
    for (const capability of capabilities) {
      expect(capability).toMatchObject({ promptFirstFrame: true, promptLastFrame: true,
        strictFirstFrame: false, strictLastFrame: false });
      expect(capability.referenceRoles).toContain('keyframe');
    }
    expect(registry.find('autodl', 'minimax_h3_image_audio_to_video_v2_15s')).toMatchObject({ maxDurationMs: 15_000, maxAudio: 3, maxVideos: 0 });
  });

  it('does not add fields to historical capability snapshots on parse', () => {
    const { promptFirstFrame: _first, promptLastFrame: _last, ...historical } = new ProductionCapabilityRegistry().list()[0]!;
    expect(productionProviderCapabilitySchema.parse(historical)).toEqual(historical);
  });
});
