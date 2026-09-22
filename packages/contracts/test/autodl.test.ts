import { describe, expect, it } from 'vitest';
import {
  AUTO_DL_MODEL_CAPABILITIES,
  autoDlResolutionLabel,
  autoDlVideoDimensions,
  autoDlVideoOutput,
  autoDlWorkflowLabelsOutputSize,
  autoDlConfigSchema,
  canvasGraphSchema,
  generationDefaultsSchema,
} from '../src/index.js';

describe('AutoDL contracts', () => {
  it('accepts only the supported AutoDL video workflows', () => {
    expect(Object.keys(AUTO_DL_MODEL_CAPABILITIES)).toEqual([
      'minimax_h3_z0901',
      'minimax_h3_image_audio_to_video_v2_15s',
      'minimax_h3_lightx2v_v5_15s',
      'minimax_h3_lightx2v_v5',
    ]);
    const parsed = autoDlConfigSchema.parse({
      id: 'autodl-1', apiTokenHint: '••••1234', enabled: true,
      models: Object.keys(AUTO_DL_MODEL_CAPABILITIES),
      createdAt: '2026-09-02T00:00:00.000Z', updatedAt: '2026-09-02T00:00:00.000Z',
    });
    expect(parsed.models).toHaveLength(4);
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

  it('describes the text-to-video workflow from its published rules and labels every resolution with its real pixels', () => {
    const z0901 = AUTO_DL_MODEL_CAPABILITIES.minimax_h3_z0901;
    expect(z0901).toMatchObject({ maxImages: 0, maxAudio: 0, imageRequired: false, minDurationSeconds: 1, maxDurationSeconds: 15 });
    expect(z0901.resolutions).toEqual(['480p', '768p', '1080p', '1440p']);
    expect(z0901.aspectRatios).toEqual(['16:9', '9:16']);
    expect(autoDlWorkflowLabelsOutputSize('minimax_h3_z0901')).toBe(true);
    expect(autoDlWorkflowLabelsOutputSize('minimax_h3_lightx2v_v5_15s')).toBe(false);

    // AutoDL publishes the size inside the label for this workflow and rejects a bare `768p竖`.
    expect(autoDlVideoOutput(z0901, '9:16', '768p')).toEqual({
      aspectRatio: '9:16', resolution: '768p', dimensions: { width: 768, height: 1344 }, providerLabel: '768p竖', providerMegapixels: 0.98,
    });
    expect(autoDlResolutionLabel('9:16', '768p', { labelledOutputSize: true })).toBe('768p竖(768*1344)');
    expect(autoDlResolutionLabel('16:9', '1440p', { labelledOutputSize: true })).toBe('1440p横(2560*1440)');
    // 1088p is AutoDL's name for the 2 MP tier the workbench calls 1080p.
    expect(autoDlResolutionLabel('9:16', '1080p', { labelledOutputSize: true })).toBe('1088p竖(1088*1920)');
    expect(autoDlVideoOutput(z0901, '16:9', '1080p').dimensions).toEqual({ width: 1920, height: 1088 });    // The image workflows keep the bare label form.
    expect(autoDlResolutionLabel('16:9', '768p')).toBe('768p横');
    expect(autoDlVideoOutput(AUTO_DL_MODEL_CAPABILITIES.minimax_h3_lightx2v_v5_15s, '16:9', '768p')).toEqual({
      aspectRatio: '16:9', resolution: '768p', dimensions: { width: 1344, height: 768 }, providerLabel: '768p横', providerMegapixels: 0.98,
    });
    expect(() => autoDlVideoOutput(z0901, '16:9', '720p')).toThrow('AutoDL 模型不支持 720p');
    // The image workflows top out at 768p and keep the 1:1 form.
    expect(autoDlVideoOutput(AUTO_DL_MODEL_CAPABILITIES.minimax_h3_lightx2v_v5, '1:1', '768p')).toEqual({
      aspectRatio: '1:1', resolution: '768p', dimensions: { width: 768, height: 768 }, providerLabel: '768p(1:1)', providerMegapixels: 0.98,
    });
    expect(() => autoDlVideoOutput(AUTO_DL_MODEL_CAPABILITIES.minimax_h3_lightx2v_v5_15s, '16:9', '1080p')).toThrow('AutoDL 模型不支持 1080p');

    const graph = canvasGraphSchema.parse({
      nodes: [{
        id: 'text-to-video', type: 'generate.video', name: 'H3 文生视频', position: { x: 0, y: 0 },
        config: { provider: 'autodl', autoDlModel: 'minimax_h3_z0901', prompt: '雨夜霓虹街头，机械狗叼着玫瑰穿过斑马线。', durationSeconds: 5 },
      }],
      edges: [], viewport: { x: 0, y: 0, zoom: 1 },
    });
    expect(graph.nodes[0]).toMatchObject({ type: 'generate.video', config: { provider: 'autodl', autoDlModel: 'minimax_h3_z0901' } });
  });

  it('maps workbench video settings to the official AutoDL resolution labels', () => {
    expect(autoDlResolutionLabel('16:9', '768p')).toBe('768p横');
    expect(autoDlResolutionLabel('9:16', '480p')).toBe('480p竖');
    expect(autoDlResolutionLabel('1:1', '1080p')).toBe('1088p(1:1)');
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

  it('keeps rhythm-driven AutoDL clips within the allowed 5–15 second range', () => {
    expect(AUTO_DL_MODEL_CAPABILITIES.minimax_h3_lightx2v_v5_15s.minDurationSeconds).toBe(5);
    expect(canvasGraphSchema.safeParse({
      nodes: [{
        id: 'autodl-five-seconds', type: 'generate.video', name: '反应镜头', position: { x: 0, y: 0 },
        config: { provider: 'autodl', autoDlModel: 'minimax_h3_lightx2v_v5_15s', prompt: 'A brief reaction.', durationSeconds: 5 },
      }],
      edges: [], viewport: { x: 0, y: 0, zoom: 1 },
    }).success).toBe(true);
    expect(canvasGraphSchema.safeParse({
      nodes: [{
        id: 'autodl-too-short', type: 'generate.video', name: '反应镜头', position: { x: 0, y: 0 },
        config: { provider: 'autodl', autoDlModel: 'minimax_h3_lightx2v_v5_15s', prompt: 'A brief reaction.', durationSeconds: 4 },
      }],
      edges: [], viewport: { x: 0, y: 0, zoom: 1 },
    }).success).toBe(false);
  });
});
