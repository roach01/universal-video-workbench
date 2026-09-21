import { ReactFlowProvider } from '@xyflow/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import WorkbenchNode from '../components/WorkbenchNode';
import VideoPlayer from '../components/VideoPlayer';
import MediaPreview from '../components/MediaPreview';

const assetUrlMocks = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock('../lib/asset-url', () => ({ refreshAssetAccessUrl: assetUrlMocks.refresh }));

afterEach(() => { cleanup(); assetUrlMocks.refresh.mockReset(); });

const baseProps = {
  id: 'image-node',
  type: 'workbench',
  selected: false,
  isConnectable: true,
  zIndex: 0,
  dragging: false,
  draggable: true,
  selectable: true,
  deletable: true,
  positionAbsoluteX: 0,
  positionAbsoluteY: 0,
};

function renderNode(data: Record<string, unknown>, selected = false, dimensions: { width?: number; height?: number } = {}) {
  const props = { ...baseProps, ...dimensions, selected, data } as unknown as ComponentProps<typeof WorkbenchNode>;
  return render(<ReactFlowProvider><WorkbenchNode {...props} /></ReactFlowProvider>);
}

describe('WorkbenchNode runtime result', () => {
  it('offers abandonment directly on a selected uncertain node, including a partial result', () => {
    const data = { name: '待处理视频', kind: 'VIDEO', nodeType: 'generate.video', config: { provider: 'autodl' },
      runtime: { id: 'nr', runId: 'run', nodeId: 'image-node', status: 'NEEDS_REVIEW', attempt: 1, provider: 'autodl', providerTaskId: null,
        errorCategory: 'AMBIGUOUS_SUBMISSION', artifacts: [] },
    };
    const props = { ...baseProps, data } as unknown as ComponentProps<typeof WorkbenchNode>;
    const client = new QueryClient();
    const view = render(<QueryClientProvider client={client}><ReactFlowProvider><WorkbenchNode {...props} /></ReactFlowProvider></QueryClientProvider>);
    expect(screen.queryByRole('button', { name: '放弃本次提交' })).not.toBeInTheDocument();
    view.rerender(<QueryClientProvider client={client}><ReactFlowProvider><WorkbenchNode {...props} selected /></ReactFlowProvider></QueryClientProvider>);
    expect(screen.getByRole('button', { name: '放弃本次提交' })).toBeVisible();
    expect(screen.queryByRole('textbox', { name: '核对说明' })).not.toBeInTheDocument();
    const partial = { ...props, data: { ...props.data, runtime: { ...data.runtime, artifacts: [{ id: 'video', kind: 'VIDEO', name: '已有视频', url: '/partial.mp4' }] } } } as unknown as ComponentProps<typeof WorkbenchNode>;
    view.rerender(<QueryClientProvider client={client}><ReactFlowProvider><WorkbenchNode {...partial} selected /></ReactFlowProvider></QueryClientProvider>);
    expect(screen.getByRole('button', { name: '放弃本次提交' })).toBeVisible();
    expect(view.container.querySelector('video')).toBeInTheDocument();
  });

  it.each([
    { status: 'SUBMITTING', output: {}, expected: '提交中' },
    { status: 'RUNNING', output: { providerCompletedAt: '2026-09-16T09:00:00.000Z' }, expected: '等待视频返回' },
    { status: 'NEEDS_REVIEW', output: {}, expected: '提交结果待确认' },
  ])('shows $expected without labelling a delayed AutoDL request as failed', ({ status, output, expected }) => {
    renderNode({ name: '视频', kind: 'VIDEO', nodeType: 'generate.video', config: { provider: 'autodl', generationCount: 1 }, summary: '',
      runtime: { status, provider: 'autodl', artifacts: [], output, errorMessage: status === 'NEEDS_REVIEW' ? '提交结果不确定' : null },
    });
    expect(screen.getByText(new RegExp(expected))).toBeVisible();
    expect(screen.queryByText('生成失败')).not.toBeInTheDocument();
  });
  it.each(['IMAGE', 'VIDEO'])('keeps %s results draggable with a persistent header and selection-only overlays', kind => {
    const data = { name: '镜头预览', kind, nodeType: kind === 'IMAGE' ? 'generate.image' : 'generate.video',
      config: { provider: 'autodl', generationCount: 2 }, summary: '', onRun: vi.fn(),
      runtime: { status: 'SUCCEEDED', artifacts: [
        { id: 'first', kind, assetId: 'first', name: '预览素材', url: kind === 'IMAGE' ? '/first.png' : '/first.mp4' },
        { id: 'second', kind, assetId: 'second', name: '另一个素材', url: kind === 'IMAGE' ? '/second.png' : '/second.mp4' },
      ] },
    };
    const props = { ...baseProps, data } as unknown as ComponentProps<typeof WorkbenchNode>;
    const view = render(<ReactFlowProvider><WorkbenchNode {...props} /></ReactFlowProvider>);
    const media = view.container.querySelector(kind === 'IMAGE' ? 'img' : 'video');
    expect(media).toBeInTheDocument();
    fireEvent.mouseEnter(view.container.querySelector('.flow-card')!);
    expect(screen.getByRole('button', { name: '镜头预览' })).toBeVisible();
    expect(screen.getByText('已生成')).toBeVisible();
    expect(screen.queryByLabelText('2 个生成结果')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '运行' })).toBeVisible();
    view.rerender(<ReactFlowProvider><WorkbenchNode {...props} selected /></ReactFlowProvider>);
    expect(screen.getByRole('button', { name: '镜头预览' })).toBeVisible();
    expect(screen.getAllByText('已生成')).toHaveLength(1);
    expect(screen.getByLabelText('2 个生成结果')).toBeVisible();
    expect(screen.getByRole('button', { name: '运行' })).toBeVisible();
    expect(view.container.querySelector(kind === 'IMAGE' ? 'img' : 'video')).toBe(media);
    view.rerender(<ReactFlowProvider><WorkbenchNode {...props} selected={false} /></ReactFlowProvider>);
    fireEvent.mouseEnter(view.container.querySelector('.flow-card')!);
    expect(view.container.querySelector('.flow-media-node-title')).toBeInTheDocument();
    expect(view.container.querySelector('.flow-media-actions')).not.toBeInTheDocument();
    expect(screen.getByText('已生成')).toBeVisible();
    expect(screen.getByRole('button', { name: '镜头预览' })).toBeVisible();
    expect(view.container.querySelector(kind === 'IMAGE' ? 'img' : 'video')).toBe(media);
  });
  it('shows missing master audio explicitly instead of a completed text result', () => {
    const { container } = renderNode({ name: '原曲音频', kind: 'MEDIA', nodeType: 'asset.reference', summary: '首次获取记录',
      config: { assetIds: [], mediaRole: 'master-audio', content: { template: '音源不可下载，歌词已保存。', mentions: [] } },
      runtime: { status: 'SUCCEEDED', artifacts: [], output: { kind: 'assets', assetIds: [], text: '音源不可下载，歌词已保存。' } },
    });
    expect(screen.getByText('原曲待导入')).toBeVisible();
    expect(screen.getByText('尚未获取音频文件')).toBeVisible();
    expect(screen.queryByText('完成')).not.toBeInTheDocument();
    expect(container.querySelector('.flow-node-text-result')).not.toBeInTheDocument();
    expect(container.querySelector('audio')).not.toBeInTheDocument();
  });

  it('keeps an imported audio player visible when the reference has a text acquisition record', () => {
    renderNode({ name: '原曲音频', kind: 'MEDIA', nodeType: 'asset.reference', summary: '已导入',
      config: { assetIds: ['audio'], mediaRole: 'master-audio' },
      previewAsset: { id: 'audio', kind: 'audio', name: '原曲', url: '/original.mp3', mimeType: 'audio/mpeg' },
      runtime: { status: 'SUCCEEDED', artifacts: [], output: { kind: 'assets', assetIds: ['audio'], text: '首次获取记录：已导入原曲' } },
    });
    expect(screen.getByLabelText('原曲 音频预览')).toHaveAttribute('src', '/original.mp3');
    expect(screen.queryByText('首次获取记录：已导入原曲')).not.toBeInTheDocument();
    expect(screen.queryByText('原曲待导入')).not.toBeInTheDocument();
  });

  it('previews the selected cover while retaining all generated candidates', () => {
    renderNode({ name: '多抽', kind: 'IMAGE API', nodeType: 'generate.image', config: {}, summary: '', coverAssetId: 'second',
      runtime: { status: 'SUCCEEDED', artifacts: [
        { id: 'first', kind: 'IMAGE', assetId: 'first', name: '第一张', url: '/first.png' },
        { id: 'second', kind: 'IMAGE', assetId: 'second', name: '第二张', url: '/second.png' },
      ] },
    }, true);
    expect(screen.getByRole('img', { name: '第二张' })).toHaveAttribute('src', '/second.png');
    expect(screen.queryByRole('img', { name: '第一张' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('2 个生成结果')).toBeVisible();
  });

  it('keeps a manually disabled video disabled without displaying legacy production stages', () => {
    const data = { name: '镜头 01 · 视频', kind: 'VIDEO API', glyph: 'VIDEO', nodeType: 'generate.video', disabled: true,
      config: { provider: 'autodl', resolution: '768p', durationSeconds: 5, productionReadiness: { status: 'PLANNED', missing: ['摄影方案', '视频提示词'] } }, summary: '',
    };
    renderNode(data, true);
    expect(screen.getByText('视频占位')).toBeVisible();
    expect(screen.queryByText('摄影方案；视频提示词')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '运行到此节点' })).toBeDisabled();
  });
  it.each(['PLANNED', 'AWAITING_PROMPT', 'NEEDS_REPAIR', 'AWAITING_REFERENCE', 'READY'])('allows manual generation despite legacy production status %s', status => {
    const onRun = vi.fn();
    renderNode({ name: '视频占位', kind: 'VIDEO API', nodeType: 'generate.video', disabled: false, onRun,
      config: { provider: 'autodl', autoDlModel: 'minimax_h3_lightx2v_v5_15s', productionReadiness: { status, missing: [] } }, summary: '' }, true);
    const button = screen.getByRole('button', { name: '运行到此节点' });
    expect(button).toBeEnabled();
    fireEvent.click(button);
    expect(onRun).toHaveBeenCalledOnce();
  });
  it.each(['accepted', 'rejected'])('shows generated media without a legacy %s review status', (status) => {
    const data = { name: '试拍', kind: 'IMAGE API', glyph: 'T2I', nodeType: 'generate.image', config: {}, summary: 'generate.image',
      mediaReview: { status, assetId: 'new-candidate', note: '旧图审核' },
      runtime: { status: 'SUCCEEDED', artifacts: [{ id: 'result', kind: 'IMAGE', assetId: 'new-candidate', name: '新候选', url: '/new.png' }] },
    };
    renderNode(data, true);
    expect(screen.getByText('已生成')).toBeVisible();
    expect(screen.queryByText('待初审')).not.toBeInTheDocument();
    expect(screen.queryByText('审片通过')).not.toBeInTheDocument();
    expect(screen.queryByText('需修复')).not.toBeInTheDocument();
  });
  it('refreshes failed audio URLs once without restarting playback when asset URLs rotate', async () => {
    const asset = { id: 'master-audio', kind: 'audio' as const, name: '原曲', meta: 'audio/mpeg', url: '/expired', sourceType: 'UPLOAD' as const, folderId: null, mimeType: 'audio/mpeg', size: '1000' };
    assetUrlMocks.refresh.mockResolvedValueOnce('/renewed');
    const view = render(<MediaPreview asset={asset} />);
    const player = screen.getByLabelText('原曲 音频预览');
    fireEvent.error(player);
    await waitFor(() => expect(player).toHaveAttribute('src', '/renewed'));
    view.rerender(<MediaPreview asset={{ ...asset, url: '/rotated' }} />);
    expect(player).toHaveAttribute('src', '/renewed');
    fireEvent.error(player);
    expect(player).toHaveAttribute('src', '/rotated');
    fireEvent.error(player);
    expect(screen.getByText('音频加载失败，请刷新后重试')).toBeVisible();
    expect(assetUrlMocks.refresh).toHaveBeenCalledTimes(1);
  });

  it('keeps the active video source stable when only its signed URL rotates', () => {
    const { container, rerender } = render(<VideoPlayer src="https://r2.example/first.mp4" resourceKey="asset-1" title="成片" />);
    const initialPlayer = container.querySelector('.video-player-shell');
    expect(initialPlayer).toHaveAttribute('data-source', 'https://r2.example/first.mp4');

    rerender(<VideoPlayer src="https://r2.example/renewed.mp4" resourceKey="asset-1" title="成片" />);
    expect(container.querySelector('.video-player-shell')).toHaveAttribute('data-source', 'https://r2.example/first.mp4');
  });

  it('replaces an expired signed video source with the refreshed URL for the same asset', () => {
    const expired = 'https://r2.example/result.mp4?X-Amz-Date=20200101T000000Z&X-Amz-Expires=900&X-Amz-Signature=old';
    const renewed = 'https://r2.example/result.mp4?X-Amz-Date=20990101T000000Z&X-Amz-Expires=900&X-Amz-Signature=new';
    const { container, rerender } = render(<VideoPlayer src={expired} resourceKey="asset-1" title="成片" />);

    rerender(<VideoPlayer src={renewed} resourceKey="asset-1" title="成片" />);

    expect(container.querySelector('.video-player-shell')).toHaveAttribute('data-source', renewed);
  });

  it('requests a fresh persistent asset URL when video loading fails', async () => {
    assetUrlMocks.refresh.mockResolvedValueOnce('/api/v1/storage/local/new-token');
    const { container } = render(<VideoPlayer src="/api/v1/storage/local/expired-token" resourceKey="asset-1" title="成片" hoverPreview />);

    fireEvent.error(container.querySelector('video.video-player')!);

    await waitFor(() => expect(container.querySelector('.video-player-shell')).toHaveAttribute('data-source', '/api/v1/storage/local/new-token'));
    expect(assetUrlMocks.refresh).toHaveBeenCalledWith('asset-1');
  });

  it('plays a bare video preview on hover and pauses and resets it on leave', () => {
    const { container } = render(<VideoPlayer src="https://r2.example/result.mp4" resourceKey="asset-1" title="成片" hoverPreview />);
    const shell = container.querySelector('.video-player-shell')!;
    const player = container.querySelector('video.video-player') as HTMLVideoElement;
    const play = vi.spyOn(player, 'play').mockResolvedValue(undefined);
    const pause = vi.spyOn(player, 'pause').mockImplementation(() => undefined);
    Object.defineProperty(player, 'currentTime', { value: 7, writable: true });

    fireEvent.pointerEnter(shell);
    expect(play).toHaveBeenCalledOnce();
    fireEvent.pointerLeave(shell);

    expect(pause).toHaveBeenCalledOnce();
    expect(player.currentTime).toBe(0);
    expect(player).not.toHaveAttribute('controls');
    expect(container.querySelector('.vds-controls')).not.toBeInTheDocument();
  });

  it('adds top and bottom resize controls while keeping left and right free for connections', () => {
    const data = {
      name: '原始需求', kind: 'INPUT', glyph: 'TXT', nodeType: 'input.text',
      config: { text: '15 秒视频需求' }, summary: 'input.text', onRename: vi.fn(),
    };
    const { container, unmount } = renderNode(data, true);

    const handles = container.querySelectorAll('.flow-node-resize-handle');
    expect(handles).toHaveLength(6);
    expect(container.querySelector('.flow-node-resize-handle.handle.top.left')).toBeInTheDocument();
    expect(container.querySelector('.flow-node-resize-handle.handle.top.right')).toBeInTheDocument();
    expect(container.querySelector('.flow-node-resize-handle.handle.bottom.right')).toBeInTheDocument();
    expect(container.querySelector('.flow-node-resize-handle.handle.bottom.left')).toBeInTheDocument();
    expect(container.querySelector('.flow-node-resize-handle.line.top')).toBeInTheDocument();
    expect(container.querySelector('.flow-node-resize-handle.line.bottom')).toBeInTheDocument();
    expect(container.querySelector('.flow-node-resize-handle.line.left')).not.toBeInTheDocument();
    expect(container.querySelector('.flow-node-resize-handle.line.right')).not.toBeInTheDocument();
    unmount();

    const unselected = renderNode(data, false);
    expect(unselected.container.querySelectorAll('.flow-node-resize-handle')).toHaveLength(0);
  });

  it('renders only the text body while keeping both reference handles', () => {
    const { container } = renderNode({
      name: '旁白文稿', kind: 'INPUT', glyph: 'TXT', nodeType: 'input.text',
      config: { text: '镜头从雨后的街道缓慢推进。' }, summary: 'input.text', onRename: vi.fn(),
    });

    expect(container.querySelector('header')).not.toBeInTheDocument();
    expect(screen.getByText('镜头从雨后的街道缓慢推进。')).toBeInTheDocument();
    expect(container.querySelector('footer')).not.toBeInTheDocument();
    expect(container.querySelector('.flow-text-input-preview')).toHaveAttribute('data-empty', 'false');
    expect(container.querySelector('.react-flow__handle.target')).toBeInTheDocument();
    expect(container.querySelector('.react-flow__handle.source')).toBeInTheDocument();
  });

  it('renders text input references with the same token treatment as the editor', () => {
    renderNode({
      name: '原始需求', kind: 'INPUT', glyph: 'TXT', nodeType: 'input.text',
      config: {
        text: '15秒视频，{{node:source-node}}和女孩一起打篮球',
        content: { html: '<p></p>', template: '15秒视频，{{node:source-node}}和女孩一起打篮球', mentions: ['source-node'] },
      },
      mentionNames: { 'source-node': '白白1.png' },
      summary: 'input.text', onRename: vi.fn(),
    });

    expect(screen.getByLabelText('15秒视频，@白白1.png和女孩一起打篮球')).toBeInTheDocument();
    expect(screen.getByText('@白白1.png')).toHaveClass('node-reference-token', 'flow-reference-token');
  });

  it('fits reference images inside the node viewport without intrinsic overflow', () => {
    const { container } = renderNode({
      name: '人物参考', kind: 'MEDIA', glyph: 'REF', nodeType: 'asset.reference', config: {}, summary: 'asset.reference',
      previewAsset: { id: 'asset-1', kind: 'image', name: '人物.jpg', folderId: null, meta: '900 × 1600', mimeType: 'image/jpeg', size: '1 MB', url: 'https://r2.example/person.jpg' },
      onRename: vi.fn(),
    });

    expect(container.querySelector('.progressive-image')).not.toHaveAttribute('data-layout');
    expect(screen.getByRole('img', { name: '人物.jpg' })).toHaveStyle({ objectFit: 'contain', maxWidth: '100%', maxHeight: '100%' });
  });

  it('uses the same bare hover preview for a video reference on the canvas', () => {
    const { container } = renderNode({
      name: '动作参考', kind: 'MEDIA', glyph: 'REF', nodeType: 'asset.reference', config: { assetIds: ['asset-video'] }, summary: 'asset.reference',
      previewAsset: { id: 'asset-video', kind: 'video', name: '动作.mp4', folderId: null, meta: '15 秒', mimeType: 'video/mp4', size: '2 MB', url: 'https://r2.example/motion.mp4' },
      onRename: vi.fn(),
    });

    expect(container.querySelector('.video-player-shell')).toHaveAttribute('data-hover-preview', 'true');
    expect(container.querySelector('video.video-player')).toBeInTheDocument();
    expect(container.querySelector('.vds-controls')).not.toBeInTheDocument();
  });

  it('runs an executable node through its upstream dependencies from the card', () => {
    const onRun = vi.fn();
    renderNode({
      name: '图生图', kind: 'IMAGE API', glyph: 'T2I', nodeType: 'generate.image',
      config: { prompt: '西装定妆照', size: '1:1', resolution: '1k', imageAssetIds: [] }, summary: 'generate.image',
      onRun,
    }, true);

    fireEvent.click(screen.getByRole('button', { name: '运行到此节点' }));

    expect(onRun).toHaveBeenCalledWith('image-node');
    expect(screen.getByRole('button', { name: /^图生图$/ })).toBeInTheDocument();
  });

  it('runs an AutoDL video from the canvas card without requiring a ComfyUI config', () => {
    const onRun = vi.fn();
    renderNode({
      name: 'AutoDL 视频', kind: 'VIDEO API', glyph: 'VID', nodeType: 'generate.video',
      config: {
        provider: 'autodl', autoDlModel: 'minimax_h3_lightx2v_v5_15s', prompt: '人物缓慢转身',
        aspectRatio: '16:9', resolution: '768p', durationSeconds: 12, generationCount: 1,
      },
      summary: 'generate.video', onRun,
    }, true);

    const runButton = screen.getByRole('button', { name: '运行到此节点' });
    expect(runButton).toBeEnabled();
    fireEvent.click(runButton);

    expect(onRun).toHaveBeenCalledWith('image-node');
    expect(screen.getByText(/AutoDL/)).toBeInTheDocument();
  });

  it('blocks an unconfigured text node without falling back to DeepSeek', () => {
    renderNode({
      name: '文案生成', kind: 'TEXT API', glyph: 'LLM', nodeType: 'generate.text',
      config: { prompt: '扩写镜头描述' }, summary: 'generate.text', onRun: vi.fn(),
    });

    expect(screen.getByRole('button', { name: '运行到此节点' })).toBeDisabled();
    expect(screen.queryByText('DeepSeek')).not.toBeInTheDocument();
    expect(screen.queryByText('待选择生文模型')).not.toBeInTheDocument();
  });

  it('does not show the quick run control on source nodes', () => {
    renderNode({
      name: '文本输入', kind: 'INPUT', glyph: 'TXT', nodeType: 'input.text',
      config: { text: '镜头描述' }, summary: 'input.text', onRun: vi.fn(),
    });

    expect(screen.queryByRole('button', { name: '运行到此节点' })).not.toBeInTheDocument();
  });

  it('keeps a stable media placeholder instead of rendering the prompt while a node is running', () => {
    renderNode({
      name: '图生图', kind: 'IMAGE API', glyph: 'T2I', nodeType: 'generate.image',
      config: {
        prompt: '{{node:source-node}} 西装定妆照',
        content: { html: '<p></p>', template: '{{node:source-node}} 西装定妆照', mentions: ['source-node'] },
        size: '1:1', resolution: '1k', generationCount: 4, imageAssetIds: [],
      },
      mentionNames: { 'source-node': '人物参考' },
      summary: 'generate.image',
      runtime: {
        status: 'RUNNING', input: { prompt: '{"kind":"assets","assetIds":["private-id"]} 西装定妆照' }, output: null,
        errorCategory: null, errorMessage: null, diagnostic: null, mediaProgress: { completed: 0, requested: 4, remaining: 4 }, artifacts: [],
      },
    }, true);

    expect(screen.getByText('运行中 · 0 / 4')).toBeInTheDocument();
    expect(screen.getByLabelText('生成进度 0 / 4')).toBeInTheDocument();
    expect(screen.getByText('1:1 · 1k · 4 抽')).toBeInTheDocument();
    expect(screen.queryByText('@人物参考')).not.toBeInTheDocument();
    expect(screen.queryByText('西装定妆照')).not.toBeInTheDocument();
    expect(screen.queryByText(/private-id/)).not.toBeInTheDocument();
  });

  it('shows only the preview body on a configurable node without a right-hand meta line', () => {
    const { container } = renderNode({
      name: '文案生成', kind: 'TEXT API', glyph: 'LLM', nodeType: 'generate.text',
      config: { prompt: '扩写镜头描述', textModelId: 'deepseek-v4-flash' }, summary: 'generate.text', onRun: vi.fn(),
    });

    expect(screen.getByText('扩写镜头描述')).toBeVisible();
    expect(container.querySelector('.flow-node-preview small')).not.toBeInTheDocument();
    expect(screen.queryByText('deepseek-v4-flash')).not.toBeInTheDocument();
  });

  it('keeps the node body draggable instead of marking preview text as a no-drag zone', () => {
    const { container } = renderNode({
      name: '文案生成', kind: 'TEXT API', glyph: 'LLM', nodeType: 'generate.text',
      config: { prompt: '扩写镜头描述' }, summary: 'generate.text', onRun: vi.fn(),
    }, true);

    expect(container.querySelector('.flow-node-preview p')).not.toHaveClass('nodrag');
    expect(container.querySelector('.flow-node-preview p')).not.toHaveClass('nopan');
    expect(screen.queryByRole('button', { name: '运行到此节点' })).not.toBeInTheDocument();
  });

  it.each(['hoverPreview', 'interactive'] as const)('keeps the %s video surface draggable or interactive as needed', mode => {
    const { container } = render(mode === 'hoverPreview'
      ? <VideoPlayer src="https://r2.example/result.mp4" resourceKey="asset-1" title="成片" compact hoverPreview />
      : <VideoPlayer src="https://r2.example/result.mp4" resourceKey="asset-1" title="成片" />);
    const shell = container.querySelector('.video-player-shell')!;

    expect(shell).toHaveClass('nopan');
    if (mode === 'hoverPreview') expect(shell).not.toHaveClass('nodrag');
    else expect(shell).toHaveClass('nodrag');
  });

  it('shows a dependency-bound media node as waiting without exposing a failure', () => {
    renderNode({
      name: '下游视频', kind: 'VIDEO API', glyph: 'VID', nodeType: 'generate.video',
      config: { provider: 'autodl', autoDlModel: 'minimax_h3_lightx2v_v5_15s', prompt: '人物起身', aspectRatio: '16:9', resolution: '768p', durationSeconds: 12 },
      summary: 'generate.video',
      runtime: {
        status: 'WAITING', input: null, output: null, errorCategory: null, errorMessage: null, diagnostic: null, artifacts: [],
      },
    }, true);

    expect(screen.getByText('等待中 · 0 / 1')).toBeInTheDocument();
    expect(screen.queryByText('生成失败')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '运行到此节点' })).toBeDisabled();
  });

  it('shows the generated image with an editable title after an image node succeeds', () => {
    const { container } = renderNode({
          name: '图生图', kind: 'IMAGE API', glyph: 'T2I', nodeType: 'generate.image',
          config: { prompt: '西装定妆照', size: '1:1', resolution: '1k', imageAssetIds: [] }, summary: 'generate.image',
          runtime: {
            status: 'SUCCEEDED',
            input: { prompt: '西装定妆照' },
            output: { kind: 'assets', assetIds: ['asset-output'] },
            errorCategory: null,
            errorMessage: null,
            diagnostic: null,
            artifacts: [{ id: 'artifact-1', kind: 'IMAGE', name: '定妆图.png', mimeType: 'image/png', assetId: 'asset-output', url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=' }],
          },
          onRename: vi.fn(),
    }, true);

    expect(screen.getByRole('img', { name: '定妆图.png' })).toHaveStyle({ objectFit: 'contain', maxWidth: '100%', maxHeight: '100%' });
    expect(container.querySelector('.flow-card')).toHaveClass('media-only-result');
    expect(container.querySelector('.flow-node-title')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '图生图' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '修改节点名称' })).toBeInTheDocument();
    expect(container.querySelector('.flow-node-prompt')).not.toBeInTheDocument();
    expect(container.querySelector('.flow-node-image-result footer')).not.toBeInTheDocument();
    expect(screen.queryByText('完成')).not.toBeInTheDocument();
    expect(screen.queryByText('西装定妆照')).not.toBeInTheDocument();
    expect(screen.queryByText('定妆图.png')).not.toBeInTheDocument();
  });

  it('renders multiple media results as one stacked canvas node', () => {
    const { container } = renderNode({
      name: '四连抽', kind: 'IMAGE API', glyph: 'T2I', nodeType: 'generate.image',
      config: { prompt: '定妆照', size: '9:16', resolution: '2k', generationCount: 2, imageAssetIds: [] }, summary: 'generate.image',
      runtime: {
        status: 'SUCCEEDED', input: { prompt: '定妆照' }, output: { kind: 'assets', assetIds: ['asset-1', 'asset-2'] },
        errorCategory: null, errorMessage: null, diagnostic: null,
        artifacts: [
          { id: 'artifact-1', kind: 'IMAGE', name: '定妆图-01.png', mimeType: 'image/png', assetId: 'asset-1', url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=' },
          { id: 'artifact-2', kind: 'IMAGE', name: '定妆图-02.png', mimeType: 'image/png', assetId: 'asset-2', url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=' },
        ],
      },
    }, true);

    expect(container.querySelector('.flow-node-shell')).toHaveClass('media-stack');
    expect(screen.getByLabelText('2 个生成结果')).toHaveTextContent('×2');
    expect(screen.getAllByRole('img')).toHaveLength(1);
  });

  it('restores stable node references inside generated text output', () => {
    renderNode({
      name: '优化后', kind: 'TEXT API', glyph: 'LLM', nodeType: 'generate.text',
      config: { prompt: '输出最终视频提示词', model: 'deepseek-v4-flash' }, summary: 'generate.text',
      mentionNames: { 'image-node': '白白1.png' },
      runtime: {
        status: 'SUCCEEDED', input: { prompt: '输出最终视频提示词' },
        output: { kind: 'text', text: '最终提示词：{{node:image-node}} <Picture 1> 在篮球场运球。' },
        errorCategory: null, errorMessage: null, diagnostic: null,
        artifacts: [{
          id: 'artifact-text', kind: 'TEXT', name: '优化后.txt', mimeType: 'text/plain', assetId: null,
          textContent: '最终提示词：{{node:image-node}} <Picture 1> 在篮球场运球。', jsonContent: null,
        }],
      },
      onRename: vi.fn(),
    });

    expect(screen.getByText('@白白1.png')).toHaveClass('flow-reference-token');
    expect(screen.queryByText(/\{\{node:image-node\}\}/)).not.toBeInTheDocument();
  });

  it('marks completed text input and output for multiline truncation', () => {
    const longText = Array.from({ length: 20 }, (_, index) => `第 ${index + 1} 段镜头描述`).join('\n');
    const { container } = renderNode({
      name: '最终视频提示词', kind: 'TEXT API', glyph: 'LLM', nodeType: 'generate.text',
      config: { prompt: longText, model: 'deepseek-v4-flash' }, summary: 'generate.text',
      runtime: {
        status: 'SUCCEEDED', input: { prompt: longText }, output: { kind: 'text', text: longText },
        errorCategory: null, errorMessage: null, diagnostic: null,
        artifacts: [{ id: 'artifact-text', kind: 'TEXT', name: '最终视频提示词.txt', mimeType: 'text/plain', assetId: null, textContent: longText, jsonContent: null }],
      },
    }, false, { width: 520, height: 360 });

    expect(container.querySelectorAll('.flow-node-text-result .flow-node-text-clamp')).toHaveLength(2);
    expect(Number((container.querySelector('.flow-card') as HTMLElement).style.getPropertyValue('--node-output-lines'))).toBeGreaterThan(7);
  });

  it('offers a large-image action only after the generated image node is selected', () => {
    const data = {
      name: '图生图', kind: 'IMAGE API', glyph: 'T2I', nodeType: 'generate.image',
      config: { prompt: '西装定妆照', size: '1:1', resolution: '1k', imageAssetIds: [] }, summary: 'generate.image',
      runtime: {
        status: 'SUCCEEDED', input: { prompt: '西装定妆照' }, output: { kind: 'assets', assetIds: ['asset-output'] },
        errorCategory: null, errorMessage: null, diagnostic: null,
        artifacts: [{ id: 'artifact-1', kind: 'IMAGE', name: '定妆图.png', mimeType: 'image/png', assetId: 'asset-output', url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=' }],
      },
      onRename: vi.fn(),
    };
    const { unmount } = renderNode(data);
    expect(screen.queryByRole('button', { name: '查看大图：定妆图.png' })).not.toBeInTheDocument();
    unmount();

    renderNode(data, true);
    expect(screen.getByRole('button', { name: '查看大图：定妆图.png' })).toBeInTheDocument();
  });

  it('shows an editable title when a generated video is selected', () => {
    const { container } = renderNode({
      name: '视频生成', kind: 'VIDEO API', glyph: 'VID', nodeType: 'generate.video',
      config: { prompt: '镜头缓慢推进', provider: 'comfyui', comfyUiConfigId: 'cfg-1' }, summary: 'generate.video',
      runtime: {
        status: 'SUCCEEDED', input: { prompt: '镜头缓慢推进' }, output: { kind: 'assets', assetIds: ['video-output'] },
        errorCategory: null, errorMessage: null, diagnostic: null,
        artifacts: [{ id: 'artifact-video', kind: 'VIDEO', name: '镜头.mp4', mimeType: 'video/mp4', assetId: 'video-output', url: 'https://r2.example/result.mp4' }],
      },
      onRename: vi.fn(),
    }, true);

    expect(container.querySelector('.video-player-shell')).toBeInTheDocument();
    expect(container.querySelector('.video-player-shell')).toHaveAttribute('data-fit', 'contain');
    expect(container.querySelector('.video-player-shell')).toHaveAttribute('data-hover-preview', 'true');
    expect(container.querySelector('video.video-player')).toBeInTheDocument();
    expect(container.querySelector('.vds-controls')).not.toBeInTheDocument();
    expect(container.querySelector('.flow-card')).toHaveClass('media-only-result');
    expect(container.querySelector('.flow-node-title')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '视频生成' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '修改节点名称' })).toBeInTheDocument();
    expect(container.querySelector('.flow-node-prompt')).not.toBeInTheDocument();
    expect(container.querySelector('.flow-node-video-result footer')).not.toBeInTheDocument();
    expect(screen.queryByText('镜头缓慢推进')).not.toBeInTheDocument();
    expect(screen.queryByText('镜头.mp4')).not.toBeInTheDocument();
  });

  it('keeps a completed partial video visible while showing the later draw failure', () => {
    const { container } = renderNode({
      name: '两抽成片', kind: 'VIDEO API', glyph: 'VID', nodeType: 'generate.video',
      config: { prompt: '镜头缓慢推进', provider: 'comfyui', comfyUiConfigId: 'cfg-1', generationCount: 2 }, summary: 'generate.video',
      runtime: {
        status: 'FAILED', input: { prompt: '镜头缓慢推进' }, output: { kind: 'assets', assetIds: ['video-output'], _completedDraws: 1 },
        errorCategory: 'COMFYUI_STATUS_FAILED', errorMessage: '第二抽状态查询失败', diagnostic: null,
        artifacts: [{ id: 'artifact-video', kind: 'VIDEO', name: '两抽成片-01.mp4', mimeType: 'video/mp4', assetId: 'video-output', url: 'https://r2.example/result.mp4' }],
      },
    }, true);

    expect(container.querySelector('video.video-player')).toBeInTheDocument();
    expect(screen.getByText(/已完成 1 \/ 2/)).toBeInTheDocument();
    expect(screen.getByText(/已完成 1 \/ 2/).closest('[title]')).toHaveAttribute('title', '第二抽状态查询失败');
  });

  it('shows the concrete failure reason on the failed node', () => {
    renderNode({
          name: '图生图', kind: 'IMAGE API', glyph: 'T2I', nodeType: 'generate.image',
          config: { prompt: '西装定妆照', size: '1:1', resolution: '1k', imageAssetIds: [] }, summary: 'generate.image',
          runtime: {
            status: 'FAILED', input: { prompt: '西装定妆照' }, output: null,
            errorCategory: 'APIMART_NOT_CONFIGURED', errorMessage: 'APIMart 尚未配置',
            diagnostic: { reason: 'APIMart 尚未配置', suggestion: '在系统设置中添加并启用 APIMart 生图服务，然后在节点中选择服务和模型。', retryable: true },
            artifacts: [],
          },
          onRename: vi.fn(),
    });

    expect(screen.getByText('生成失败')).toBeInTheDocument();
    expect(screen.getByText('APIMart 尚未配置')).toBeInTheDocument();
  });
});
