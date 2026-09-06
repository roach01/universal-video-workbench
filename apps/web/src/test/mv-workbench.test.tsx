import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { canvasGraphSchema, type NodeRuntimeDto, type ProductionScriptSummary } from '@uvb/contracts';
import MvWorkbench from '../components/MvWorkbench';

const apiJsonMock = vi.hoisted(() => vi.fn().mockResolvedValue(null));
vi.mock('../lib/api', () => ({ apiJson: apiJsonMock }));

vi.mock('../components/AudioRangeEditor', () => ({ default: () => <div>音频选区</div> }));
afterEach(() => { cleanup(); vi.restoreAllMocks(); apiJsonMock.mockReset().mockResolvedValue(null); });
const graph = canvasGraphSchema.parse({ nodes: [{ id: 'T1', name: '开场', type: 'generate.video', position: { x: 0, y: 0 }, disabled: true, config: { provider: 'autodl', prompt: '', mv: { takeId: 'T1', event: '女主来到长凳旁' }, editMapping: { timelineStartMs: 0, timelineEndMs: 5000, sourceStartMs: 0, sourceEndMs: 5000 } } }], edges: [], viewport: { x: 0, y: 0, zoom: 1 } });
function setup(initialGraph = graph) {
  const props = { initialGraph, assets: [], runtimes: [], canvasId: 'canvas', projectId: 'project', onAssetsChanged: vi.fn(), readOnly: false, onChange: vi.fn(), onRun: vi.fn(), onSave: vi.fn(), onUpload: vi.fn(), onToast: vi.fn(), directorPanel: <div>导演对话</div> };
  return { ...render(<MvWorkbench {...props} />), props };
}
describe('MV shared-graph workbench', () => {
  it('blocks a new generation for an ambiguous submission and exposes the shared manual verification entry', () => {
    const { props, unmount } = setup(); unmount();
    const runtimes = [{ id: 'node-run', runId: 'run', nodeId: 'T1', status: 'NEEDS_REVIEW', attempt: 1, provider: 'autodl', providerTaskId: null,
      errorCategory: 'AMBIGUOUS_SUBMISSION', startedAt: null, finishedAt: null, artifacts: [] }] as unknown as NodeRuntimeDto[];
    render(<QueryClientProvider client={new QueryClient()}><MvWorkbench {...props} initialGraph={{ ...graph, nodes: graph.nodes.map(node => ({ ...node, disabled: false })) }} runtimes={runtimes} /></QueryClientProvider>);
    const button = screen.getByRole('button', { name: '生成此镜头' });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('title', '提交结果尚未核实，请先核对服务商任务，避免重复计费');
    fireEvent.click(button);
    expect(props.onRun).not.toHaveBeenCalled();
    expect(screen.getByRole('textbox', { name: '核对说明' })).toBeEnabled();
  });

  it('preserves the linked master song while preview metadata is unavailable', () => {
    const current = canvasGraphSchema.parse({ ...graph, nodes: [...graph.nodes,
      { id: 'mv-master-audio', type: 'asset.reference', name: '原曲 · 夜行', position: { x: 0, y: 0 }, config: { assetIds: ['master-song'] } },
    ] });
    const { props, container, rerender } = setup(current);
    expect(container.querySelector('.mv-timeline')).toHaveTextContent('原曲 · 夜行 · 预览暂不可用');
    expect(screen.queryByText('尚未导入原曲')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '预览剪辑' })).toBeDisabled();
    rerender(<MvWorkbench {...props} assets={[{ id: 'master-song', name: '夜行.wav', kind: 'audio', url: '/original-song.wav' }] as never} />);
    expect(container.querySelector('.mv-timeline audio')).toHaveAttribute('src', '/original-song.wav');
    expect(screen.getByRole('button', { name: '预览剪辑' })).toBeEnabled();
    expect(screen.queryByText(/预览暂不可用/)).not.toBeInTheDocument();
  });

  it('keeps unselected saved video candidates when live runtimes are temporarily absent', async () => {
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
    const current = structuredClone(graph);
    current.nodes[0]!.resultSnapshot = { capturedAt: '2026-09-06T00:00:00Z', output: { assetIds: ['saved-video'] }, artifacts: [
      { assetId: 'saved-video', kind: 'VIDEO', name: '已生成开场.mp4', mimeType: 'video/mp4', textContent: null, jsonContent: null, createdAt: '2026-09-06T00:00:00Z' },
    ] };
    const { props, container, rerender } = setup(current);
    expect(screen.getByLabelText('采纳候选').querySelectorAll('option')).toHaveLength(2);
    expect(screen.getByLabelText('采纳候选')).toHaveValue('');
    expect(screen.getByText('已保存候选，预览暂不可用')).toBeVisible();
    expect(screen.queryByText('生成后在这里审片')).not.toBeInTheDocument();
    const assets = [{ id: 'saved-video', name: '已生成开场.mp4', kind: 'video', url: '/saved-opening.mp4' }] as never;
    rerender(<MvWorkbench {...props} assets={assets} />);
    await waitFor(() => expect(container.querySelector('.mv-preview video')).toHaveAttribute('src', '/saved-opening.mp4'));
    const runtimes = [{ nodeId: current.nodes[0]!.id, candidateAssetIds: ['saved-video', 'new-video'], output: null, artifacts: [{ assetId: 'saved-video', kind: 'VIDEO', name: '已生成开场.mp4', url: '/runtime-opening.mp4' }, { assetId: 'new-video', kind: 'VIDEO', name: '新候选.mp4', url: '/new-opening.mp4' }] }] as never;
    rerender(<MvWorkbench {...props} runtimes={runtimes} />);
    expect(screen.getByLabelText('采纳候选').querySelectorAll('option')).toHaveLength(3);
    expect(container.querySelector('.mv-preview video')).toHaveAttribute('src', '/saved-opening.mp4');
    expect(props.onChange).not.toHaveBeenCalled();
  });

  it('blocks manual generation while the director owns the canvas', () => {
    const current = structuredClone(graph);
    current.nodes[0]!.disabled = false;
    const { props, rerender } = setup(current);
    expect(screen.getByRole('button', { name: '生成此镜头' })).toBeEnabled();
    rerender(<MvWorkbench {...props} readOnly />);
    expect(screen.getByRole('button', { name: '生成此镜头' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '生成此镜头' }));
    expect(props.onRun).not.toHaveBeenCalled();
  });

  it('keeps a deferred tail reference visible before extraction and after its runtime result arrives', () => {
    const current = canvasGraphSchema.parse({ ...graph, nodes: [...graph.nodes,
      { id: 'source', type: 'generate.video', name: '上一镜', position: { x: 0, y: 0 }, config: { prompt: 'previous', durationSeconds: 5 } },
      { id: 'frame', type: 'asset.reference', name: '上一镜尾帧', position: { x: 0, y: 0 }, config: { assetIds: [], videoFrame: { sourceNodeId: 'source', selection: { position: 'last' } } } },
    ], edges: [{ id: 'source-frame', source: 'source', target: 'frame', referenceRole: 'motion' }, { id: 'frame-next', source: 'frame', target: 'T1', referenceRole: 'keyframe' }] });
    const { props, rerender } = setup(current);
    expect(screen.getByText('上一镜尾帧')).toBeInTheDocument();
    expect(screen.getByText('等待来源视频就绪，生成时自动提取')).toBeInTheDocument();
    const runtimes = [{ nodeId: 'frame', output: { assetIds: ['tail-image'] }, artifacts: [{ assetId: 'tail-image', kind: 'IMAGE', name: '尾帧.png', url: '/tail.png' }] }] as never;
    rerender(<MvWorkbench {...props} runtimes={runtimes} />);
    expect(screen.getByAltText('上一镜尾帧')).toHaveAttribute('src', '/tail.png');
    expect(screen.getByLabelText('上一镜尾帧参考候选')).toHaveValue('tail-image');
    expect(props.onChange).not.toHaveBeenCalled();
    const saved = structuredClone(current);
    saved.nodes.find(n => n.id === 'frame')!.selectedOutputAssetId = 'tail-image';
    rerender(<MvWorkbench {...props} initialGraph={saved} />);
    expect(screen.getByText('上一镜尾帧')).toBeInTheDocument();
    expect(screen.getByText('参考已保留，预览暂不可用')).toBeInTheDocument();
  });
  it('allows scoped candidate review while the director owns creative edits', async () => {
    const { props, rerender } = setup();
    const candidate = structuredClone(graph); candidate.nodes[0]!.selectedOutputAssetId = 'video-candidate';
    const onReview = vi.fn().mockResolvedValue(undefined);
    rerender(<MvWorkbench {...props} initialGraph={candidate} readOnly onReview={onReview} />);
    expect(screen.getByLabelText('发生的事件')).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '审片通过' }));
    await waitFor(() => expect(onReview).toHaveBeenCalledWith('T1', 'video-candidate', 'accepted', ''));
    expect(props.onChange).not.toHaveBeenCalled();
  });
  it('loads candidate-specific frozen audio and ignores later node edits or latest-run inputs', async () => {
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
    const candidateGraph = structuredClone(graph);
    candidateGraph.nodes[0]!.selectedOutputAssetId = 'candidate-a';
    const first = candidateGraph.nodes[0]!;
    if (first.type === 'generate.video') first.config.audioSlice = { assetId: 'current-master', startMs: 1000, endMs: 6000 };
    apiJsonMock.mockImplementation(async (url: string) => {
      const id = url.includes('candidate-b') ? 'candidate-b' : 'candidate-a';
      return { assetId: id, nodeRunId: `run-${id}`, generationInputSnapshot: { providerPrompt: `prompt-${id}`, inputHash: `hash-${id}`, promptAudit: { passed: true } },
        audioPreview: { assetId: `wav-${id}`, url: `/frozen-${id}.wav`, sourceAssetId: 'original', sourceStartMs: id === 'candidate-a' ? 97000 : 104000, sourceEndMs: id === 'candidate-a' ? 105000 : 112000, durationMs: 8000 }, audioUnavailableReason: null };
    });
    const { props, rerender, container } = setup(candidateGraph);
    const assets = ['candidate-a', 'candidate-b'].map(id => ({ id, name: id, kind: 'video', url: `/${id}.mp4` })) as never;
    const runtimes = [{ nodeId: first.id, artifacts: [], candidateAssetIds: ['candidate-a', 'candidate-b'], input: { generationInputSnapshot: { providerPrompt: 'wrong latest prompt', audioSlice: { startMs: 0 } } } }] as never;
    rerender(<MvWorkbench {...props} initialGraph={candidateGraph} assets={assets} runtimes={runtimes} />);
    await waitFor(() => expect(container.querySelector('audio[aria-label]')).toHaveAttribute('src', '/frozen-candidate-a.wav'));
    const edited = structuredClone(candidateGraph);
    if (edited.nodes[0]!.type === 'generate.video') edited.nodes[0]!.config.audioSlice = { assetId: 'new-master', startMs: 15000, endMs: 20000 };
    rerender(<MvWorkbench {...props} initialGraph={edited} assets={assets} runtimes={runtimes} />);
    expect(container.querySelector('audio[aria-label]')).toHaveAttribute('src', '/frozen-candidate-a.wav');
    expect(screen.queryByText('wrong latest prompt')).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('查看候选'), { target: { value: 'candidate-b' } });
    await waitFor(() => expect(container.querySelector('audio[aria-label]')).toHaveAttribute('src', '/frozen-candidate-b.wav'));
    expect(screen.getByText('prompt-candidate-b')).toBeInTheDocument();
    expect(props.onChange).not.toHaveBeenCalled();
  });
  it('keeps disabled drafts visible and blocks enabling incomplete prompts', () => {
    const { props } = setup();
    expect(screen.getByRole('button', { name: '生成此镜头' })).toBeDisabled();
    fireEvent.click(screen.getByLabelText('启用本镜生成'));
    expect(props.onToast).toHaveBeenCalledWith(expect.stringContaining('六段 H3'));
    expect(props.onChange).not.toHaveBeenCalled();
  });
  it.each(['PLANNED', 'AWAITING_PROMPT', 'NEEDS_REPAIR', 'AWAITING_REFERENCE'] as const)('uses the same production run gate in MV mode for %s', (status) => {
    const planned = structuredClone(graph);
    planned.nodes[0]!.disabled = false;
    if (planned.nodes[0]!.type === 'generate.video') planned.nodes[0]!.config.productionReadiness = { status, missing: [] };
    const { props } = setup(planned);
    const button = screen.getByRole('button', { name: '生成此镜头' });
    if (status === 'AWAITING_REFERENCE') expect(button).toBeEnabled();
    else { expect(button).toBeDisabled(); expect(button.title).not.toBe(''); }
    fireEvent.click(button);
    expect(props.onRun).toHaveBeenCalledTimes(status === 'AWAITING_REFERENCE' ? 1 : 0);
  });
  it('shows legacy edit-only placeholders as unknown instead of assuming story and present day', () => {
    const planned = structuredClone(graph);
    if (planned.nodes[0]!.type !== 'generate.video') throw new Error('fixture');
    planned.nodes[0]!.config.productionReadiness = { status: 'PLANNED', missing: ['摄影方案'] };
    planned.nodes[0]!.productionContext = { purpose: 'performance in the past', characterIds: [], locationId: null, characterStates: '', firstFrameBlocking: '', timing: '', action: '', camera: '', performance: '', dialogue: '', audio: '' };
    setup(planned);
    expect(screen.getByText('作用待确定 · 年代待确定')).toBeInTheDocument();
    expect(screen.getByLabelText('镜头作用')).toHaveValue('');
    expect(screen.getByText(/待定义 100%/)).toBeInTheDocument();
    expect(screen.queryByText(/剧情 100%/)).not.toBeInTheDocument();
  });
  it('uses accepted edit duration metadata for the ratio before photography is complete', () => {
    const planned = canvasGraphSchema.parse({ ...graph, nodes: [
      { ...graph.nodes[0], id: 'S12', name: '十二镜', config: { productionReadiness: { status: 'PLANNED', missing: [] }, mv: { takeId: 'S12' }, editMapping: { timelineStartMs: 0, timelineEndMs: 6000, sourceStartMs: 0, sourceEndMs: 6000 } } },
      { ...graph.nodes[0], id: 'S13', name: '十三镜', config: { productionReadiness: { status: 'PLANNED', missing: [] }, mv: { takeId: 'S13' }, editMapping: { timelineStartMs: 6000, timelineEndMs: 20000, sourceStartMs: 0, sourceEndMs: 14000 } } },
    ] });
    const summary: ProductionScriptSummary = {
      documentCount: 2, plannedSegments: 2, writtenSegments: 0, staleSegments: 0, imagePlans: 0, videoPrompts: 0, durationMs: 20000, generationDurationMs: 0, minGenerationDurationMs: 5000,
      acceptedMvPlan: { editArtifactId: 'accepted-edit', totalDurationMs: 20000, slots: [
        { shotId: 'S12', startMs: 0, endMs: 6000, mode: 'performance', storyTime: '十一年前' },
        { shotId: 'S13', startMs: 6000, endMs: 20000, mode: 'story', storyTime: '十一年后' },
      ] },
    };
    const { props, rerender } = setup(planned);
    rerender(<MvWorkbench {...props} productionSummary={summary} />);
    expect(screen.getByText(/已采纳规划 · 对口型 30% \/ 剧情 70%/)).toBeInTheDocument();
    expect(screen.getByText('对口型 · 十一年前')).toBeInTheDocument();
    expect(screen.getByText('剧情 · 十一年后')).toBeInTheDocument();
  });
  it.each(['WAITING', 'SUBMITTING', 'RUNNING'] as const)('prioritizes live %s state and prevents another submission', (status) => {
    const current = structuredClone(graph);
    current.nodes[0]!.disabled = false;
    if (current.nodes[0]!.type !== 'generate.video') throw new Error('fixture');
    current.nodes[0]!.config.productionReadiness = { status: 'AWAITING_REFERENCE', missing: ['参考图'] };
    const { props, rerender } = setup(current);
    const runtimes = [{ nodeId: 'T1', status, artifacts: [] }] as unknown as NodeRuntimeDto[];
    rerender(<MvWorkbench {...props} runtimes={runtimes} />);
    expect(screen.queryByText('等待参考')).not.toBeInTheDocument();
    expect(screen.getByText({ WAITING: '等待执行', SUBMITTING: '提交中', RUNNING: '生成中' }[status])).toBeInTheDocument();
    const button = screen.getByRole('button', { name: '生成此镜头' });
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(props.onRun).not.toHaveBeenCalled();
  });
  it('shows a finished result over old reference readiness and respects the director edit lock', () => {
    const current = structuredClone(graph);
    current.nodes[0]!.disabled = false;
    if (current.nodes[0]!.type !== 'generate.video') throw new Error('fixture');
    current.nodes[0]!.config.productionReadiness = { status: 'AWAITING_REFERENCE', missing: ['参考图'] };
    const { props, rerender } = setup(current);
    const runtimes = [{ nodeId: 'T1', status: 'SUCCEEDED', artifacts: [] }] as unknown as NodeRuntimeDto[];
    rerender(<MvWorkbench {...props} runtimes={runtimes} readOnly />);
    expect(screen.getByText('生成完成 · 待初审')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '生成此镜头' })).toBeDisabled();
  });
  it('writes narrative edits into the same graph and clears stale approval', () => {
    const accepted = structuredClone(graph);
    accepted.nodes[0]!.mediaReview = { assetId: 'old-video', status: 'accepted', findings: [], note: 'old', reviewedAt: '2026-09-05T00:00:00Z' };
    const { props } = setup(accepted);
    fireEvent.change(screen.getByLabelText('发生的事件'), { target: { value: '女主坐下并望向男主' } });
    const updated = props.onChange.mock.calls[0]![0];
    expect(updated.nodes[0].config.mv.event).toBe('女主坐下并望向男主');
    expect(updated.nodes[0].mediaReview).toBeUndefined();
  });
  it('shows the director within MV mode and accepts later graph revisions', () => {
    const { props, rerender } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'MV 导演' }));
    expect(screen.getByText('导演对话')).toBeInTheDocument();
    const next = structuredClone(graph); next.nodes[0]!.name = '已更新的开场';
    rerender(<MvWorkbench {...props} initialGraph={next} />);
    expect(screen.getAllByText(/已更新的开场/).length).toBeGreaterThan(0);
  });
});
