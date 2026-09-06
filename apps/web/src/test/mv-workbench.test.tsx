import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { canvasGraphSchema } from '@uvb/contracts';
import MvWorkbench from '../components/MvWorkbench';

vi.mock('../components/AudioRangeEditor', () => ({ default: () => <div>音频选区</div> }));
afterEach(cleanup);
const graph = canvasGraphSchema.parse({ nodes: [{ id: 'T1', name: '开场', type: 'generate.video', position: { x: 0, y: 0 }, disabled: true, config: { provider: 'autodl', prompt: '', mv: { takeId: 'T1', event: '女主来到长凳旁' }, editMapping: { timelineStartMs: 0, timelineEndMs: 5000, sourceStartMs: 0, sourceEndMs: 5000 } } }], edges: [], viewport: { x: 0, y: 0, zoom: 1 } });
function setup(initialGraph = graph) {
  const props = { initialGraph, assets: [], runtimes: [], canvasId: 'canvas', projectId: 'project', onAssetsChanged: vi.fn(), readOnly: false, onChange: vi.fn(), onRun: vi.fn(), onSave: vi.fn(), onUpload: vi.fn(), onToast: vi.fn(), directorPanel: <div>导演对话</div> };
  return { ...render(<MvWorkbench {...props} />), props };
}
describe('MV shared-graph workbench', () => {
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
  it('keeps disabled drafts visible and blocks enabling incomplete prompts', () => {
    const { props } = setup();
    expect(screen.getByRole('button', { name: '生成此镜头' })).toBeDisabled();
    fireEvent.click(screen.getByLabelText('启用本镜生成'));
    expect(props.onToast).toHaveBeenCalledWith(expect.stringContaining('六段 H3'));
    expect(props.onChange).not.toHaveBeenCalled();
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
