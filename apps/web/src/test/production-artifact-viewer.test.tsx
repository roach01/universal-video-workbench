import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import ProductionArtifactViewer, { ProductionArtifactContent } from '../components/ProductionArtifactViewer';
import type { CanvasNode, ProductionArtifactV1 } from '@uvb/contracts';
import { apiJson } from '../lib/api';

vi.mock('../lib/api', () => ({ apiJson: vi.fn() }));
beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe('production artifact inspection', () => {
  it('shows the current canvas node and its generated preview from a node reference', async () => {
    vi.mocked(apiJson).mockResolvedValue({ items: [{ id: 'generated-preview', originalName: '车站首帧.png', kind: 'image', sourceType: 'GENERATED', accessUrl: 'https://example.com/generated.png' }] });
    const artifact = { id: 'prompt-artifact', artifactVersion: 1, kind: 'PROMPT_PACKAGE', content: {
      mediaType: 'IMAGE', purpose: '主角关键帧', nodeStableKey: 'keyframe', shotId: null, modelId: 'image-model', resolution: '2k', size: '16:9', authoredPrompt: '延续 generated-node 的构图。',
      references: [{ sourceKind: 'CANVAS_NODE', sourceId: 'generated-node', role: 'keyframe', description: '首帧构图', continuityKey: null }],
    } } as unknown as ProductionArtifactV1;
    const nodes = [{ id: 'generated-node', name: '车站重逢首帧', type: 'generate.image', selectedOutputAssetId: 'generated-preview' }] as unknown as CanvasNode[];
    render(<ProductionArtifactContent artifact={artifact} canvasNodes={nodes} />);
    expect(await screen.findByText('车站首帧.png')).toBeVisible();
    expect(screen.getByText('来源：车站重逢首帧')).toBeVisible();
    expect(screen.getByText('延续 车站重逢首帧 的构图。')).toBeVisible();
    expect(apiJson).toHaveBeenCalledWith('assets/resolve', expect.objectContaining({ json: { assetIds: ['generated-preview'] } }));
  });
  it('resolves prompt reference names in a single batch and explains their role before the prompt', async () => {
    vi.mocked(apiJson).mockResolvedValue({ items: [{ id: 'opaque-user-asset', originalName: '林晓正面.png', kind: 'image', sourceType: 'UPLOAD', accessUrl: 'https://example.com/hero.png' }] });
    const artifact = { id: 'prompt-artifact', artifactVersion: 1, kind: 'PROMPT_PACKAGE', content: {
      mediaType: 'IMAGE', purpose: '主角关键帧', nodeStableKey: 'keyframe', shotId: null, modelId: 'image-model', resolution: '2k', size: '16:9',
      authoredPrompt: '使用 opaque-user-asset 中的人物，走入车站。',
      references: [
        { sourceKind: 'ASSET', sourceId: 'opaque-user-asset', role: 'subject', description: '保持林晓身份一致', continuityKey: null },
        { sourceKind: 'ASSET', sourceId: 'opaque-user-asset', role: 'style', description: '自然光影', continuityKey: null },
      ],
    } } as unknown as ProductionArtifactV1;
    render(<ProductionArtifactContent artifact={artifact} />);
    expect(await screen.findByText('使用 林晓正面.png 中的人物，走入车站。')).toBeVisible();
    expect(screen.getByText('人物 / 主体')).toBeVisible();
    expect(screen.getAllByText('林晓正面.png')).toHaveLength(2);
    expect(apiJson).toHaveBeenCalledOnce();
    screen.getAllByText('opaque-user-asset').forEach(item => expect(item).not.toBeVisible());
  });

  it('separates generated duration, selected range and action timing', () => {
    const artifact = { kind: 'SHOT_PLAN', content: {
      editRange: { startMs: 30_000, endMs: 32_000 }, generationDurationMs: 5_000, sourceRange: { startMs: 500, endMs: 2_500 },
      narrativePurpose: '看清人物选择', firstFrameBlocking: '左手空闲', generationTiming: [{ range: { startMs: 0, endMs: 2_500 }, action: '从凳面取垫再承托' }],
      action: '正常速度', camera: { primaryMove: '固定机位', framing: '中景', axisRule: '同侧' }, performance: '', dialogue: '', audio: '',
      startState: { characterStates: [], propStates: [], screenDirection: '' }, endState: { characterStates: [], propStates: [], screenDirection: '' },
    } } as unknown as ProductionArtifactV1;
    render(<ProductionArtifactContent artifact={artifact} />);
    expect(screen.getByText('母片 5s')).toBeVisible();
    expect(screen.getByText('取用 0.5s–2.5s')).toBeVisible();
    expect(screen.getByText('成片位置 30s–32s')).toBeVisible();
    expect(screen.getByText('从凳面取垫再承托')).toBeVisible();
  });
  it('shows read failures, allows retry, and closes without any mutation call', async () => {
    vi.mocked(apiJson).mockRejectedValueOnce(new Error('连接暂时中断')).mockResolvedValueOnce([]);
    const onClose = vi.fn();
    render(<ProductionArtifactViewer sessionId="session-1" artifactId="missing" title="S022 · 镜头方案" onClose={onClose} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('连接暂时中断');
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }));
    expect(await screen.findByText('未找到这份产物，请刷新制片进度后重试。')).toBeVisible();
    expect(apiJson).toHaveBeenCalledTimes(2);
    expect(vi.mocked(apiJson).mock.calls.every(([path, options]) => path === 'agent-sessions/session-1/artifacts' && !options?.method)).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: '关闭制片产物' }));
    expect(onClose).toHaveBeenCalledOnce();
  });
});
