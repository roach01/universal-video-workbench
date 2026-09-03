import { describe, expect, it } from 'vitest';
import {
  AUTO_DL_MODEL_CAPABILITIES,
  autoDlResolutionLabel,
  autoDlVideoDimensions,
  autoDlConfigSchema,
  canvasGraphSchema,
  generationDefaultsSchema,
} from '../src/index.js';

describe('AutoDL contracts', () => {
  it('accepts only the three supported AutoDL video workflows', () => {
    expect(Object.keys(AUTO_DL_MODEL_CAPABILITIES)).toEqual([
      'minimax_h3_image_audio_to_video_v2_15s',
      'minimax_h3_lightx2v_v5_15s',
      'minimax_h3_lightx2v_v5',
    ]);
    const parsed = autoDlConfigSchema.parse({
      id: 'autodl-1', apiTokenHint: '••••1234', enabled: true,
      models: Object.keys(AUTO_DL_MODEL_CAPABILITIES),
      createdAt: '2026-09-02T00:00:00.000Z', updatedAt: '2026-09-02T00:00:00.000Z',
    });
    expect(parsed.models).toHaveLength(3);
    expect(parsed.tokenCount).toBe(1);
    expect(parsed.apiTokenHints).toEqual([]);

    const multiTokenConfig = autoDlConfigSchema.parse({
      id: 'autodl-2', apiTokenHint: '••••1234 (+2)', tokenCount: 3, apiTokenHints: ['••••1234', '••••5678', '••••9999'],
      enabled: true, models: Object.keys(AUTO_DL_MODEL_CAPABILITIES),
      createdAt: '2026-09-02T00:00:00.000Z', updatedAt: '2026-09-02T00:00:00.000Z',
    });
    expect(multiTokenConfig.tokenCount).toBe(3);
    expect(multiTokenConfig.apiTokenHints).toHaveLength(3);
  });

  it('maps workbench video settings to the official AutoDL resolution labels', () => {
    expect(autoDlResolutionLabel('16:9', '768p')).toBe('768p横');
    expect(autoDlResolutionLabel('9:16', '480p')).toBe('480p竖');
    expect(autoDlResolutionLabel('1:1', '1080p')).toBe('1080p(1:1)');
    expect(autoDlVideoDimensions('16:9', '768p')).toEqual({ width: 1344, height: 768 });
    expect(() => autoDlResolutionLabel('4:3', '768p')).toThrow('AutoDL 不支持 4:3');
  });

  it('stores an AutoDL model on video nodes and generation defaults', () => {
    const graph = canvasGraphSchema.parse({
      nodes: [{
        id: 'video-1', type: 'generate.video', name: 'AutoDL 视频', position: { x: 0, y: 0 },
        config: { provider: 'autodl', autoDlModel: 'minimax_h3_lightx2v_v5_15s', prompt: '人物向镜头走来', resolution: '768p' },
      }],
      edges: [], viewport: { x: 0, y: 0, zoom: 1 },
    });
    expect(graph.nodes[0]).toMatchObject({ type: 'generate.video', config: { provider: 'autodl', resolution: '768p' } });
    expect(generationDefaultsSchema.parse({
      text: null, image: null,
      video: { provider: 'autodl', autoDlModel: 'minimax_h3_lightx2v_v5_15s' },
    }).video).toEqual({ provider: 'autodl', autoDlModel: 'minimax_h3_lightx2v_v5_15s' });
  });
});
