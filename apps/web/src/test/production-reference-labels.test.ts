import type { CanvasNode, ProductionArtifactV1 } from '@uvb/contracts';
import { describe, expect, it } from 'vitest';
import { productionCanvasReferences, productionReferenceNames, readableReferenceText } from '../lib/production-reference-labels';

describe('production reference names', () => {
  it('resolves a selected extracted tail frame for both canvas-node and compiled-artifact references', () => {
    const nodes = [{
      id: 'tail-frame-node', stableKey: 'shot-1-tail', name: '第一镜尾帧', type: 'asset.reference',
      config: { assetIds: [], videoFrame: { sourceNodeId: 'shot-1-video', selection: { position: 'last' } } },
      selectedOutputAssetId: 'selected-tail-image',
      resultSnapshot: { output: { assetIds: ['older-tail-image'] }, artifacts: [{ kind: 'IMAGE', assetId: 'older-tail-image' }] },
    }] as unknown as CanvasNode[];
    const artifacts = [{ id: 'tail-artifact', kind: 'PROMPT_PACKAGE', content: { nodeStableKey: 'shot-1-tail' } }] as unknown as ProductionArtifactV1[];
    expect(productionCanvasReferences(nodes, artifacts)).toEqual({
      names: { 'tail-frame-node': '第一镜尾帧', 'shot-1-tail': '第一镜尾帧', 'tail-artifact': '第一镜尾帧' },
      assetIds: { 'tail-frame-node': ['selected-tail-image'], 'shot-1-tail': ['selected-tail-image'], 'tail-artifact': ['selected-tail-image'] },
    });
  });

  it('uses the single extracted snapshot result when a tail frame has not been explicitly selected', () => {
    const nodes = [{
      id: 'tail-frame-node', stableKey: 'shot-1-tail', name: '第一镜尾帧', type: 'asset.reference',
      config: { assetIds: [], videoFrame: { sourceNodeId: 'shot-1-video', selection: { position: 'last' } } },
      resultSnapshot: { output: { assetIds: ['extracted-tail'] }, artifacts: [{ kind: 'IMAGE', assetId: 'extracted-tail' }] },
    }] as unknown as CanvasNode[];
    const artifacts = [{ id: 'tail-artifact', kind: 'PROMPT_PACKAGE', content: { nodeStableKey: 'shot-1-tail' } }] as unknown as ProductionArtifactV1[];
    expect(productionCanvasReferences(nodes, artifacts).assetIds).toEqual({
      'tail-frame-node': ['extracted-tail'], 'shot-1-tail': ['extracted-tail'], 'tail-artifact': ['extracted-tail'],
    });
  });

  it('keeps explicit uploaded references and single outputs, but does not bind unselected generated candidates', () => {
    const nodes = [
      { id: 'uploaded', name: '用户参考', type: 'asset.reference', config: { assetIds: ['upload-a', 'upload-b'] } },
      { id: 'selected-upload', name: '已选参考', type: 'asset.reference', selectedOutputAssetId: 'chosen-reference', config: { assetIds: ['old-reference'] } },
      { id: 'single', name: '单个结果', type: 'generate.image', resultSnapshot: { output: { assetIds: ['single-image'] }, artifacts: [] } },
      { id: 'unselected', stableKey: 'unselected-stable', name: '未选候选', type: 'generate.image', resultSnapshot: { output: {}, artifacts: [{ kind: 'IMAGE', assetId: 'candidate-a' }, { kind: 'IMAGE', assetId: 'candidate-b' }] } },
      { id: 'partial-snapshot', name: '部分候选快照', type: 'generate.image', resultSnapshot: { output: { assetIds: ['candidate-a', 'candidate-b'] }, artifacts: [{ kind: 'IMAGE', assetId: 'candidate-a' }] } },
    ] as unknown as CanvasNode[];
    const artifacts = [{ id: 'unselected-artifact', kind: 'PROMPT_PACKAGE', content: { nodeStableKey: 'unselected-stable' } }] as unknown as ProductionArtifactV1[];
    const references = productionCanvasReferences(nodes, artifacts);
    expect(references.assetIds).toEqual({ uploaded: ['upload-a', 'upload-b'], 'selected-upload': ['chosen-reference'], single: ['single-image'] });
    expect(references.names['unselected-artifact']).toBe('未选候选');
  });

  it('maps canvas and compiled artifact references to the selected output without treating node IDs as assets', () => {
    const nodes = [
      { id: 'reference-node', name: '人物正面参考', type: 'asset.reference', config: { assetIds: ['uploaded-image'] } },
      { id: 'generated-node', stableKey: 'keyframe-stable', name: '车站重逢首帧', type: 'generate.image', selectedOutputAssetId: 'selected-image', resultSnapshot: { artifacts: [{ assetId: 'unused-image' }] } },
    ] as unknown as CanvasNode[];
    const artifacts = [{ id: 'keyframe-artifact', kind: 'PROMPT_PACKAGE', content: { nodeStableKey: 'keyframe-stable' } }] as unknown as ProductionArtifactV1[];
    expect(productionCanvasReferences(nodes, artifacts)).toEqual({
      names: { 'reference-node': '人物正面参考', 'generated-node': '车站重逢首帧', 'keyframe-stable': '车站重逢首帧', 'keyframe-artifact': '车站重逢首帧' },
      assetIds: { 'reference-node': ['uploaded-image'], 'generated-node': ['selected-image'], 'keyframe-stable': ['selected-image'], 'keyframe-artifact': ['selected-image'] },
    });
  });
  it('resolves characters, costumes, props, shots and prompt dependencies from the session artifacts', () => {
    const artifacts = [
      { id: 'bible-id', kind: 'ASSET_BIBLE', artifactVersion: 1, content: {
        characters: [{ id: 'char-1', name: '林晓', continuityKey: 'hero-identity' }],
        costumes: [{ id: 'costume-1', characterId: 'char-1', continuityKey: 'hero-coat' }],
        locations: [{ id: 'location-1', name: '旧车站', continuityKey: 'station' }], props: [{ id: 'prop-1', name: '红色行李箱', continuityKey: 'red-case' }],
      } },
      { id: 'shot-id', kind: 'SHOT_PLAN', artifactVersion: 1, content: { shotId: 'S001', order: 1 } },
      { id: 'prompt-id', kind: 'PROMPT_PACKAGE', artifactVersion: 1, content: { shotId: 'S001', mediaType: 'IMAGE', purpose: '车站重逢首帧', nodeStableKey: 'first-frame-1' } },
    ] as unknown as ProductionArtifactV1[];
    const names = productionReferenceNames(artifacts);
    expect(names).toMatchObject({ 'char-1': '林晓', 'hero-coat': '林晓的服装', 'red-case': '红色行李箱', S001: '第 1 镜', 'prompt-id': '车站重逢首帧', 'first-frame-1': '车站重逢首帧' });
    expect(readableReferenceText('char-1 手持 red-case，从 location-1 入场。', names)).toBe('林晓 手持 红色行李箱，从 旧车站 入场。');
  });

  it('only replaces complete tokens and preserves URLs and longer identifiers', () => {
    expect(readableReferenceText('asset-1 与 asset-10，https://example.com/asset-1，asset-1.png。', { 'asset-1': '主视觉', 'asset-10': '尾帧' })).toBe('主视觉 与 尾帧，https://example.com/asset-1，asset-1.png。');
  });
});
