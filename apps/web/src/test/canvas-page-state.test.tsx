import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyCanvasChanges, type CanvasChange, type CanvasGraph, type NodeRuntimeDto, type RunDetailDto, type RunDto } from '@uvb/contracts';
import CanvasPage from '../pages/CanvasPage';
import { ApiClientError } from '../lib/api';
import { fetchMediaAssets } from '../lib/assets';

const { apiJsonMock, requestCanvasArtifactArchiveMock } = vi.hoisted(() => ({
  apiJsonMock: vi.fn(),
  requestCanvasArtifactArchiveMock: vi.fn(),
}));

vi.mock('../lib/api', () => ({
  apiJson: apiJsonMock,
  ApiClientError: class ApiClientError extends Error { constructor(public error: { message: string }, public status: number) { super(error.message); } },
}));

vi.mock('../lib/assets', () => ({
  fetchMediaAssets: vi.fn().mockResolvedValue([]),
  requestCanvasArtifactArchive: requestCanvasArtifactArchiveMock,
  uploadMediaFiles: vi.fn().mockResolvedValue([]),
}));

vi.mock('../store/session', () => ({
  useSessionStore: (selector: (state: { setCurrentProjectId: () => void }) => unknown) => selector({ setCurrentProjectId: vi.fn() }),
}));


vi.mock('../components/WorkflowCanvas', () => ({
  default: (props: { initialGraph: CanvasGraph; runs?: Array<{ id: string }>; nodeRuntimes?: Array<{ id: string }>; onRun: (mode: 'GROUP', id: string) => void; onGraphChange: (graph: CanvasGraph) => void; graphSnapshotRef?: { current: (() => CanvasGraph) | null } }) => {
    const [selected, setSelected] = useState(false);
    const runtimeRuns = props.runs ?? [];
    return <>
      <button type="button" onClick={() => setSelected(true)}>{selected ? '测试节点已选中' : '选择测试节点'}</button>
      <button type="button" onClick={() => props.onGraphChange({ ...graph, nodes: graph.nodes.map((node) => ({ ...node, config: { text: 'changed' } })) })}>修改测试画布</button>
      <button type="button" onClick={() => props.onGraphChange({ ...graph, nodes: graph.nodes.map((node) => ({ ...node, config: { text: 'changed again' } })) })}>继续编辑画布</button>
      <button type="button" onClick={() => { if (props.graphSnapshotRef) props.graphSnapshotRef.current = () => ({ ...graph, nodes: graph.nodes.map(node => ({ ...node, config: { text: 'changed' } })) }); }}>只更新编辑器草稿</button>
      <button type="button" onClick={() => props.onGraphChange(props.initialGraph)}>上报当前画布</button>
      <button type="button" onClick={() => props.onRun('GROUP', 'shots')}>运行测试组</button>
      <output aria-label="画布运行">{runtimeRuns.map((run) => run.id).join(',')}</output>
      <output aria-label="画布节点运行">{(props.nodeRuntimes ?? []).map((runtime) => runtime.id).join(',')}</output>
    </>;
  },
}));

const graph = {
  nodes: [{ id: 'node-1', name: '测试节点', type: 'input.text' as const, position: { x: 0, y: 0 }, disabled: false, config: { text: 'hello' } }],
  edges: [],
  viewport: { x: 0, y: 0, zoom: 1 },
};

describe('CanvasPage state continuity', () => {
  afterEach(() => cleanup());
  beforeEach(() => {
    apiJsonMock.mockReset();
    requestCanvasArtifactArchiveMock.mockReset();
    requestCanvasArtifactArchiveMock.mockResolvedValue(undefined);
    apiJsonMock.mockImplementation((path: string) => {
      if (path === 'projects?includeDeleted=true') return Promise.resolve([{ id: 'project-1', name: '测试项目', settingsRevision: 0, productionContext: {}, deletedAt: null, createdAt: '2026-08-25T00:00:00.000Z', updatedAt: '2026-08-25T00:00:00.000Z' }]);
      if (path === 'projects/project-1/canvases') return Promise.resolve([{ id: 'canvas-1', projectId: 'project-1', name: '默认场景', sortOrder: 0, revision: 1, productionContext: {}, deletedAt: null, updatedAt: '2026-08-25T00:00:00.000Z' }]);
      if (path === 'projects/project-1/canvases/canvas-1') return Promise.resolve({ id: 'canvas-1', projectId: 'project-1', name: '默认场景', sortOrder: 0, revision: 1, productionContext: {}, deletedAt: null, graph, updatedAt: '2026-08-25T00:00:00.000Z' });
      if (path === 'skills' || path === 'asset-folders' || path.startsWith('runs?') || path.startsWith('runs/node-runtimes?')) return Promise.resolve([]);
      throw new Error(`Unexpected request: ${path}`);
    });
  });

  it('downloads every canvas artifact as one archive', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/projects/project-1/canvases/canvas-1']}>
          <Routes><Route path="/projects/:projectId/canvases/:canvasId" element={<CanvasPage />} /></Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    fireEvent.click(await screen.findByRole('button', { name: '下载画布全部产物' }));

    await waitFor(() => expect(requestCanvasArtifactArchiveMock).toHaveBeenCalledWith('canvas-1', '默认场景'));
    expect(await screen.findByText('产物压缩包已开始下载')).toBeInTheDocument();
  });

  it('refreshes node outputs when a run appears after an empty canvas and then finishes', async () => {
    const base = apiJsonMock.getMockImplementation()!;
    let runtimes: Array<{ id: string; nodeId: string; status: string }> = [];
    apiJsonMock.mockImplementation((path: string, ...args: unknown[]) => {
      if (path === 'runs/node-runtimes?canvasId=canvas-1') return Promise.resolve(runtimes);
      if (path === 'runs/external-run') return Promise.resolve({ id: 'external-run', status: 'SUCCEEDED', nodeRuns: [], artifacts: [] });
      return base(path, ...args);
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    render(<QueryClientProvider client={client}><MemoryRouter initialEntries={['/projects/project-1/canvases/canvas-1']}>
      <Routes><Route path="/projects/:projectId/canvases/:canvasId" element={<CanvasPage />} /></Routes>
    </MemoryRouter></QueryClientProvider>);
    await waitFor(() => expect(client.getQueryData(['node-runtimes', 'canvas-1'])).toEqual([]));
    runtimes = [{ id: 'pending-image', nodeId: 'image', status: 'WAITING' }];
    const run = { id: 'external-run', status: 'QUEUED', attempt: 1, updatedAt: '2026-09-06T00:00:00Z' };
    await act(async () => { client.setQueryData(['runs', 'project-1', 'canvas-1'], [run]); });
    await waitFor(() => expect(screen.getByRole('status', { name: '画布节点运行' })).toHaveTextContent('pending-image'));
    runtimes = [{ id: 'completed-image', nodeId: 'image', status: 'SUCCEEDED' }];
    await act(async () => { client.setQueryData(['runs', 'project-1', 'canvas-1'], [{ ...run, status: 'SUCCEEDED', updatedAt: '2026-09-06T00:00:01Z' }]); });
    await waitFor(() => expect(screen.getByRole('status', { name: '画布节点运行' })).toHaveTextContent('completed-image'));
  });

  it('refreshes assets once per successful attempt even when active runs hide every completed detail', async () => {
    const base = apiJsonMock.getMockImplementation()!;
    const queued = Array.from({ length: 9 }, (_, i) => ({ id: `queued-${i}`, status: 'QUEUED', attempt: 1, updatedAt: '2026-09-07T00:00:00Z' }));
    const target = { id: 'new-video', status: 'RUNNING', attempt: 1, updatedAt: '2026-09-07T00:00:00Z' };
    let summaries = [...queued, target];
    apiJsonMock.mockImplementation((path: string, ...args: unknown[]) => {
      if (path === 'runs?projectId=project-1&canvasId=canvas-1') return Promise.resolve(summaries);
      // The last visible detail remains RUNNING. Completion is observed only
      // in the list, which immediately removes this run from visible details.
      if (/^runs\/(queued-\d+|new-video)$/.test(path)) return Promise.resolve({ id: path.slice(5), status: 'RUNNING', nodeRuns: [], artifacts: [] });
      return base(path, ...args);
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    render(<QueryClientProvider client={client}><MemoryRouter initialEntries={['/projects/project-1/canvases/canvas-1']}>
      <Routes><Route path="/projects/:projectId/canvases/:canvasId" element={<CanvasPage />} /></Routes>
    </MemoryRouter></QueryClientProvider>);
    await waitFor(() => expect(client.getQueryState(['assets', 'project', 'project-1'])?.status).toBe('success'));
    await waitFor(() => expect(apiJsonMock).toHaveBeenCalledWith('runs/new-video'));
    vi.mocked(fetchMediaAssets).mockClear();
    summaries = [...queued, { ...target, status: 'SUCCEEDED', updatedAt: '2026-09-07T00:01:00Z' }];
    await act(async () => { client.setQueryData(['runs', 'project-1', 'canvas-1'], summaries); });
    await waitFor(() => expect(fetchMediaAssets).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('status', { name: '画布运行' })).not.toHaveTextContent('new-video');
    summaries = [...queued, { ...target, status: 'SUCCEEDED', updatedAt: '2026-09-07T00:01:01Z' }];
    await act(async () => { client.setQueryData(['runs', 'project-1', 'canvas-1'], summaries); });
    expect(fetchMediaAssets).toHaveBeenCalledTimes(1);
    summaries = [...queued, { ...target, status: 'SUCCEEDED', attempt: 2, updatedAt: '2026-09-07T00:02:00Z' }];
    await act(async () => { client.setQueryData(['runs', 'project-1', 'canvas-1'], summaries); });
    await waitFor(() => expect(fetchMediaAssets).toHaveBeenCalledTimes(2));
  });

  it('keeps the selected node when a focus refetch updates canvas metadata', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/projects/project-1/canvases/canvas-1']}>
          <Routes><Route path="/projects/:projectId/canvases/:canvasId" element={<CanvasPage />} /></Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    fireEvent.click(await screen.findByRole('button', { name: '选择测试节点' }));
    expect(screen.getByRole('button', { name: '测试节点已选中' })).toBeVisible();

    await act(async () => {
      queryClient.setQueryData(['canvas', 'project-1', 'canvas-1'], {
        id: 'canvas-1', projectId: 'project-1', name: '默认场景', sortOrder: 0, revision: 2, productionContext: {}, deletedAt: null, graph, updatedAt: '2026-08-25T00:01:00.000Z',
      });
      await new Promise((resolve) => window.setTimeout(resolve, 20));
    });

    expect(screen.getByRole('button', { name: '测试节点已选中' })).toBeVisible();
  });

  it('pauses and resumes only the selected queued run while other generation continues', async () => {
    const now = '2026-08-25T00:00:00.000Z';
    const summaries = [
      { id: 'run-new', projectId: 'project-1', canvasId: 'canvas-1', mode: 'NODE', targetNodeId: 'node-2', status: 'QUEUED', progress: 0, attempt: 1, errorCategory: null, errorMessage: null, diagnostic: null, createdAt: '2026-08-25T00:01:00.000Z', updatedAt: '2026-08-25T00:01:00.000Z' },
      { id: 'run-old', projectId: 'project-1', canvasId: 'canvas-1', mode: 'NODE', targetNodeId: 'node-1', status: 'RUNNING', stopScheduling: false, progress: 40, attempt: 1, errorCategory: null, errorMessage: null, diagnostic: null, createdAt: now, updatedAt: now },
    ];
    apiJsonMock.mockImplementation((path: string, options?: { method?: string }) => {
      if (path === 'runs/run-old/stop-scheduling' && options?.method === 'post') {
        summaries[1] = { ...summaries[1]!, stopScheduling: true };
        return Promise.resolve({ ...summaries[1], nodeRuns: [], artifacts: [] });
      }
      if (['runs/run-new/pause', 'runs/run-new/resume'].includes(path) && options?.method === 'post') {
        summaries[0] = { ...summaries[0]!, status: path.endsWith('/pause') ? 'PAUSED' : 'QUEUED' };
        return Promise.resolve({ ...summaries[0], nodeRuns: [], artifacts: [] });
      }
      if (path === 'projects?includeDeleted=true') return Promise.resolve([{ id: 'project-1', name: '测试项目', settingsRevision: 0, productionContext: {}, deletedAt: null, createdAt: now, updatedAt: now }]);
      if (path === 'projects/project-1/canvases') return Promise.resolve([{ id: 'canvas-1', projectId: 'project-1', name: '默认场景', sortOrder: 0, revision: 1, productionContext: {}, deletedAt: null, updatedAt: now }]);
      if (path === 'projects/project-1/canvases/canvas-1') return Promise.resolve({ id: 'canvas-1', projectId: 'project-1', name: '默认场景', sortOrder: 0, revision: 1, productionContext: {}, deletedAt: null, graph, updatedAt: now });
      if (path === 'skills' || path === 'asset-folders') return Promise.resolve([]);
      if (path === 'runs?projectId=project-1&canvasId=canvas-1') return Promise.resolve(summaries);
      if (path === 'runs/node-runtimes?canvasId=canvas-1') return Promise.resolve([]);
      if (path === 'runs/run-new') return Promise.resolve({ ...summaries[0], nodeRuns: [], artifacts: [] });
      if (path === 'runs/run-old') return Promise.resolve({ ...summaries[1], nodeRuns: [], artifacts: [] });
      throw new Error(`Unexpected request: ${path}`);
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    const view = render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/projects/project-1/canvases/canvas-1']}>
          <Routes><Route path="/projects/:projectId/canvases/:canvasId" element={<CanvasPage />} /></Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await waitFor(() => expect(within(view.container).getByRole('status', { name: '画布运行' })).toHaveTextContent('run-new,run-old'));
    expect(screen.getByRole('button', { name: /运行中 1 · 等待 1/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /运行中 1 · 等待 1/ }));
    expect(screen.queryByRole('button', { name: '暂停排队' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /· 等待运行$/ }));
    fireEvent.click(screen.getByRole('button', { name: '暂停排队' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '恢复排队' })).toBeEnabled());
    expect(apiJsonMock).toHaveBeenCalledWith('runs/run-new/pause', { method: 'post' });
    expect(summaries[1]?.status).toBe('RUNNING');
    fireEvent.click(screen.getByRole('button', { name: '恢复排队' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '暂停排队' })).toBeEnabled());
    expect(apiJsonMock).toHaveBeenCalledWith('runs/run-new/resume', { method: 'post' });
    expect(apiJsonMock.mock.calls.some(([path]) => path === 'runs/run-old/pause' || path === 'runs/run-old/resume')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: /· 运行中$/ }));
    fireEvent.click(screen.getByRole('button', { name: '停止后续提交' }));
    await waitFor(() => expect(apiJsonMock).toHaveBeenCalledWith('runs/run-old/stop-scheduling', { method: 'post' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '停止后续提交' })).toBeDisabled());
  });

  it('refreshes the durable node runtime when retry starts a new attempt', async () => {
    const now = '2026-09-04T02:00:00.000Z';
    const diagnostic = { reason: '生成失败', suggestion: '请重试', retryable: true };
    let retried = false;
    let summary: RunDto = {
      id: 'run-retry', projectId: 'project-1', canvasId: 'canvas-1', mode: 'NODE', targetNodeId: 'node-1',
      status: 'FAILED', progress: 100, attempt: 1, errorCategory: 'PROVIDER_ERROR', errorMessage: '生成失败', diagnostic,
      createdAt: now, updatedAt: now,
    };
    const failedNodeRun: NodeRuntimeDto = {
      id: 'node-run-failed', nodeId: 'node-1', nodeType: 'input.text', status: 'FAILED', attempt: 1, provider: 'test',
      input: null, output: null, errorCategory: 'PROVIDER_ERROR', errorMessage: '生成失败', diagnostic,
      startedAt: now, finishedAt: now, updatedAt: now, artifacts: [],
    };
    const waitingNodeRun: NodeRuntimeDto = {
      ...failedNodeRun, id: 'node-run-retry', status: 'WAITING', attempt: 2, errorCategory: null, errorMessage: null,
      diagnostic: null, startedAt: null, finishedAt: null,
    };
    let detail: RunDetailDto = { ...summary, nodeRuns: [failedNodeRun], artifacts: [] };

    apiJsonMock.mockImplementation((path: string, options?: { method?: string }) => {
      if (path === 'projects?includeDeleted=true') return Promise.resolve([{ id: 'project-1', name: '测试项目', settingsRevision: 0, productionContext: {}, deletedAt: null, createdAt: now, updatedAt: now }]);
      if (path === 'projects/project-1/canvases') return Promise.resolve([{ id: 'canvas-1', projectId: 'project-1', name: '默认场景', sortOrder: 0, revision: 1, productionContext: {}, deletedAt: null, updatedAt: now }]);
      if (path === 'projects/project-1/canvases/canvas-1') return Promise.resolve({ id: 'canvas-1', projectId: 'project-1', name: '默认场景', sortOrder: 0, revision: 1, productionContext: {}, deletedAt: null, graph, updatedAt: now });
      if (path === 'runs?projectId=project-1&canvasId=canvas-1') return Promise.resolve([summary]);
      if (path === 'runs/node-runtimes?canvasId=canvas-1') return Promise.resolve([retried ? waitingNodeRun : failedNodeRun]);
      if (path === 'runs/run-retry' && !options?.method) return Promise.resolve(detail);
      if (path === 'runs/run-retry/retry' && options?.method === 'post') {
        retried = true;
        summary = { ...summary, status: 'QUEUED', progress: 0, attempt: 2, errorCategory: null, errorMessage: null, diagnostic: null };
        detail = { ...summary, nodeRuns: [waitingNodeRun], artifacts: [] };
        return Promise.resolve(detail);
      }
      if (path === 'skills' || path === 'asset-folders' || path === 'comfyui-configs' || path === 'text-provider-configs' || path === 'image-provider-configs') return Promise.resolve([]);
      if (path === 'autodl-config') return Promise.resolve(null);
      if (path === 'generation-defaults') return Promise.resolve({ text: null, image: null, video: null });
      throw new Error(`Unexpected request: ${path}`);
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    const view = render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/projects/project-1/canvases/canvas-1']}>
          <Routes><Route path="/projects/:projectId/canvases/:canvasId" element={<CanvasPage />} /></Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await waitFor(() => expect(within(view.container).getByRole('status', { name: '画布节点运行' })).toHaveTextContent('node-run-failed'));
    fireEvent.click(await screen.findByRole('button', { name: /运行失败/ }));
    fireEvent.click(await screen.findByRole('button', { name: '继续未完成项' }));

    await waitFor(() => expect(within(view.container).getByRole('status', { name: '画布节点运行' })).toHaveTextContent('node-run-retry'));
  });

  it('keeps an older successful node result visible after it falls outside the recent run window', async () => {
    const now = '2026-09-03T11:30:00.000Z';
    const summaries = Array.from({ length: 9 }, (_, index) => ({
      id: `run-${9 - index}`,
      projectId: 'project-1', canvasId: 'canvas-1', mode: 'NODE', targetNodeId: `node-${9 - index}`,
      status: 'SUCCEEDED', progress: 100, attempt: 1, errorCategory: null, errorMessage: null, diagnostic: null,
      createdAt: `2026-09-03T11:${String(30 - index).padStart(2, '0')}:00.000Z`, updatedAt: now,
    }));
    const durableRuntime = {
      id: 'node-run-old', nodeId: 'node-1', nodeType: 'generate.image', status: 'SUCCEEDED', attempt: 1, provider: 'apimart',
      input: null, output: { assetIds: ['asset-old'] }, errorCategory: null, errorMessage: null, diagnostic: null,
      startedAt: now, finishedAt: now, updatedAt: now,
      artifacts: [{ id: 'artifact-old', nodeRunId: 'node-run-old', assetId: 'asset-old', kind: 'IMAGE', name: '已生成图片.png', mimeType: 'image/png', textContent: null, jsonContent: null, createdAt: now }],
    };
    apiJsonMock.mockImplementation((path: string) => {
      if (path === 'projects?includeDeleted=true') return Promise.resolve([{ id: 'project-1', name: '测试项目', settingsRevision: 0, productionContext: {}, deletedAt: null, createdAt: now, updatedAt: now }]);
      if (path === 'projects/project-1/canvases') return Promise.resolve([{ id: 'canvas-1', projectId: 'project-1', name: '默认场景', sortOrder: 0, revision: 20, productionContext: {}, deletedAt: null, updatedAt: now }]);
      if (path === 'projects/project-1/canvases/canvas-1') return Promise.resolve({ id: 'canvas-1', projectId: 'project-1', name: '默认场景', sortOrder: 0, revision: 20, productionContext: {}, deletedAt: null, graph, updatedAt: now });
      if (path === 'runs?projectId=project-1&canvasId=canvas-1') return Promise.resolve(summaries);
      if (path === 'runs/node-runtimes?canvasId=canvas-1') return Promise.resolve([durableRuntime]);
      if (/^runs\/run-[4-9]$/.test(path)) {
        const run = summaries.find((item) => path === `runs/${item.id}`)!;
        return Promise.resolve({ ...run, nodeRuns: [], artifacts: [] });
      }
      if (path === 'skills' || path === 'asset-folders') return Promise.resolve([]);
      throw new Error(`Unexpected request: ${path}`);
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    const view = render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/projects/project-1/canvases/canvas-1']}>
          <Routes><Route path="/projects/:projectId/canvases/:canvasId" element={<CanvasPage />} /></Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await waitFor(() => expect(within(view.container).getByRole('status', { name: '画布节点运行' })).toHaveTextContent('node-run-old'));
  });

  it.each(['修改测试画布', '只更新编辑器草稿'])('saves the latest local graph immediately after %s', async editButton => {
    const now = '2026-08-25T00:00:00.000Z';
    let savedGraph: CanvasGraph = graph, revision = 1;
    apiJsonMock.mockImplementation((path: string, options?: { method?: string; json?: { changes: CanvasChange[]; requestId: string } }) => {
      if (path === 'projects?includeDeleted=true') return Promise.resolve([{ id: 'project-1', name: '测试项目', settingsRevision: 0, productionContext: {}, deletedAt: null, createdAt: now, updatedAt: now }]);
      if (path === 'projects/project-1/canvases') return Promise.resolve([{ id: 'canvas-1', projectId: 'project-1', name: '默认场景', sortOrder: 0, revision: 1, productionContext: {}, deletedAt: null, updatedAt: now }]);
      if (path === 'projects/project-1/canvases/canvas-1/operations' && options?.method === 'post') {
        savedGraph = applyCanvasChanges(savedGraph, options.json!.changes); revision++;
        return Promise.resolve({ requestId: options.json!.requestId, baseRevision: revision - 1, revision, changes: options.json!.changes, idMap: {}, diagnostics: [] });
      }
      if (path === 'projects/project-1/canvases/canvas-1') return Promise.resolve({ id: 'canvas-1', projectId: 'project-1', name: '默认场景', sortOrder: 0, revision, productionContext: {}, deletedAt: null, graph: savedGraph, updatedAt: now });
      if (path === 'skills' || path === 'asset-folders' || path.startsWith('runs?') || path.startsWith('runs/node-runtimes?')) return Promise.resolve([]);
      throw new Error(`Unexpected request: ${path}`);
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    const view = render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/projects/project-1/canvases/canvas-1']}>
          <Routes><Route path="/projects/:projectId/canvases/:canvasId" element={<CanvasPage />} /></Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    fireEvent.click(await within(view.container).findByRole('button', { name: editButton }));
    fireEvent.click(within(view.container).getByRole('button', { name: '立即保存' }));

    await waitFor(() => expect(apiJsonMock).toHaveBeenCalledWith('projects/project-1/canvases/canvas-1/operations', expect.objectContaining({
      method: 'post',
      json: expect.objectContaining({ baseRevision: 1, changes: expect.arrayContaining([expect.objectContaining({ id: 'node-1', path: ['config', 'text'], before: 'hello', after: 'changed' })]) }),
    })));
    expect(within(view.container).getByText('已自动保存')).toBeVisible();
  });


  it.each([
    { mode: 'ALL', button: '运行画布', failSave: false },
    { mode: 'ALL', button: '运行画布', failSave: true },
    { mode: 'GROUP', button: '运行测试组', failSave: false },
    { mode: 'GROUP', button: '运行测试组', failSave: true },
  ])('saves the editor snapshot before $mode and blocks a failed save ($failSave)', async ({ mode, button, failSave }) => {
    const base = apiJsonMock.getMockImplementation()!;
    const saved = structuredClone(await base('projects/project-1/canvases/canvas-1'));
    const submitted: CanvasGraph[] = [];
    let saveAttempted = false;
    apiJsonMock.mockImplementation(async (path: string, options?: { json?: { requestId: string; changes: CanvasChange[] } }) => {
      if (path.endsWith('/operations')) {
        saveAttempted = true;
        if (failSave) throw new ApiClientError({ message: '保存发生冲突' } as never, 409);
        saved.graph = applyCanvasChanges(saved.graph, options!.json!.changes);
        return { requestId: options!.json!.requestId, baseRevision: saved.revision, revision: ++saved.revision, changes: options!.json!.changes, idMap: {}, diagnostics: [] };
      }
      if (path === 'projects/project-1/canvases/canvas-1') return structuredClone(saved);
      if (path === 'runs') { submitted.push(structuredClone(saved.graph)); return { id: 'new-run' }; }
      return base(path, options);
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><MemoryRouter initialEntries={['/projects/project-1/canvases/canvas-1']}>
      <Routes><Route path="/projects/:projectId/canvases/:canvasId" element={<CanvasPage />} /></Routes>
    </MemoryRouter></QueryClientProvider>);
    fireEvent.click(await screen.findByRole('button', { name: '只更新编辑器草稿' }));
    fireEvent.click(screen.getByRole('button', { name: button }));
    if (failSave) {
      await screen.findByText('画布保存失败，未创建运行');
      expect(submitted).toEqual([]);
    } else {
      await waitFor(() => expect(submitted).toHaveLength(1));
      expect(submitted[0]!.nodes[0]).toMatchObject({ config: { text: 'changed' } });
      expect(apiJsonMock).toHaveBeenCalledWith('runs', { method: 'post', json: { projectId: 'project-1', canvasId: 'canvas-1', mode, ...(mode === 'GROUP' ? { targetGroupId: 'shots' } : {}) } });
    }
    expect(saveAttempted).toBe(true);
  });

  it('asks once before generating when the API reports confirmable H3 prompt warnings', async () => {
    const base = apiJsonMock.getMockImplementation()!;
    const saved = structuredClone(await base('projects/project-1/canvases/canvas-1'));
    const submissions: Array<Record<string, unknown>> = [];
    apiJsonMock.mockImplementation(async (path: string, options?: { json?: Record<string, unknown> }) => {
      if (path.endsWith('/operations')) return { requestId: options!.json!.requestId, baseRevision: saved.revision, revision: ++saved.revision, changes: options!.json!.changes, idMap: {}, diagnostics: [] };
      if (path === 'projects/project-1/canvases/canvas-1') return structuredClone(saved);
      if (path === 'runs') {
        submissions.push(options!.json as Record<string, unknown>);
        if (!(options!.json as { acknowledgeH3Warnings?: boolean }).acknowledgeH3Warnings) {
          throw new ApiClientError({
            code: 'H3_PREFLIGHT_WARNING_CONFIRMATION_REQUIRED',
            message: '镜头“视频生成”：成年女主 的画布 token 只能出现一次（确认后可继续生成）',
            requestId: 'request-1',
            details: { warnings: [{ nodeId: 'video', nodeName: '视频生成', code: 'H3_PROMPT_AUDIT_FAILED', message: '提示词必须包含顺序正确的六个 H3 字段，且不能有额外前缀', path: 'config.prompt.body' }] },
          } as never, 409);
        }
        return { id: 'new-run' };
      }
      return base(path, options);
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><MemoryRouter initialEntries={['/projects/project-1/canvases/canvas-1']}>
      <Routes><Route path="/projects/:projectId/canvases/:canvasId" element={<CanvasPage />} /></Routes>
    </MemoryRouter></QueryClientProvider>);

    fireEvent.click(await screen.findByRole('button', { name: '运行画布' }));

    expect(await screen.findByRole('heading', { name: '提示词存在提示项' })).toBeVisible();
    expect(screen.getByText('提示词必须包含顺序正确的六个 H3 字段，且不能有额外前缀')).toBeVisible();
    expect(submissions).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: '仍然生成' }));

    await waitFor(() => expect(submissions).toHaveLength(2));
    expect(submissions[1]).toMatchObject({ projectId: 'project-1', canvasId: 'canvas-1', mode: 'ALL', acknowledgeH3Warnings: true });
  });

  it('keeps an editor change that has not reached debounced autosave when a remote move arrives', async () => {
    const base = apiJsonMock.getMockImplementation()!;
    const saved = await base('projects/project-1/canvases/canvas-1');
    let remote = false;
    const move = { entity: 'node' as const, id: 'node-1', path: ['position', 'x'], before: 0, after: 420 };
    apiJsonMock.mockImplementation(async (path: string, options?: { json?: { requestId: string; changes: CanvasChange[] } }) => {
      if (path.includes('/changes?after=')) return remote && path.endsWith('after=1') ? [{ requestId: 'remote-move', baseRevision: 1, revision: 2, changes: [move], idMap: {}, diagnostics: [] }] : [];
      if (path.endsWith('/operations')) {
        saved.graph = applyCanvasChanges(saved.graph, options!.json!.changes);
        return { requestId: options!.json!.requestId, baseRevision: saved.revision, revision: ++saved.revision, changes: options!.json!.changes, idMap: {}, diagnostics: [] };
      }
      if (path === 'projects/project-1/canvases/canvas-1') return structuredClone(saved);
      return base(path, options);
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><MemoryRouter initialEntries={['/projects/project-1/canvases/canvas-1']}>
      <Routes><Route path="/projects/:projectId/canvases/:canvasId" element={<CanvasPage />} /></Routes>
    </MemoryRouter></QueryClientProvider>);
    fireEvent.click(await screen.findByRole('button', { name: '只更新编辑器草稿' }));
    saved.graph = applyCanvasChanges(saved.graph, [move]); saved.revision = 2; remote = true;
    await waitFor(() => expect(client.getQueryData<{ revision: number }>(['canvas', 'project-1', 'canvas-1'])?.revision).toBe(2), { timeout: 2500 });
    // Let the existing autosave debounce commit the preserved draft.
    fireEvent.click(screen.getByRole('button', { name: '上报当前画布' }));
    await waitFor(() => expect(saved.graph.nodes[0]).toMatchObject({ position: { x: 420 }, config: { text: 'changed' } }));
  });

  it('opens the node canvas even when the retired MV view was saved', async () => {
    localStorage.setItem('uvb-view:project-1', 'mv');
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><MemoryRouter initialEntries={['/projects/project-1/canvases/canvas-1']}>
      <Routes><Route path="/projects/:projectId/canvases/:canvasId" element={<CanvasPage />} /></Routes>
    </MemoryRouter></QueryClientProvider>);
    expect(await screen.findByRole('button', { name: '运行画布' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: '制作设置' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'MV 工作台' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '停止 Agent' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'MV 生成额度' })).not.toBeInTheDocument();
    expect(apiJsonMock.mock.calls.some(([path]) => /agent-sessions|agent-providers|mv-execution/.test(path))).toBe(false);
  });

  it.each(['commit response', 'snapshot response'])('retries a lost %s without overwriting newer local text or a remote move', async failureAt => {
    const base = apiJsonMock.getMockImplementation()!;
    const saved = await base('projects/project-1/canvases/canvas-1');
    const committed = new Map<string, unknown>();
    const bodies: Array<{ requestId: string; changes: CanvasChange[] }> = [];
    let rejectResponse!: (reason: Error) => void;
    let first = true, loseSnapshot = false;
    apiJsonMock.mockImplementation(async (path: string, options?: { json?: { requestId: string; changes: CanvasChange[] } }) => {
      if (path.endsWith('/changes?after=1') || path.includes('/changes?after=')) return [];
      if (path === 'projects/project-1/canvases/canvas-1/operations') {
        const input = options!.json!;
        bodies.push(input);
        if (committed.has(input.requestId)) return committed.get(input.requestId);
        saved.graph = applyCanvasChanges(saved.graph, input.changes);
        const result = { requestId: input.requestId, baseRevision: saved.revision, revision: ++saved.revision, changes: input.changes, idMap: {}, diagnostics: [] };
        committed.set(input.requestId, result);
        if (first) {
          first = false;
          saved.graph.nodes[0].position = { x: 420, y: 100 };
          saved.revision++;
          if (failureAt === 'commit response') return new Promise((_resolve, reject) => { rejectResponse = reject; });
          loseSnapshot = true;
        }
        return result;
      }
      if (path === 'projects/project-1/canvases/canvas-1') {
        if (loseSnapshot) { loseSnapshot = false; return new Promise((_resolve, reject) => { rejectResponse = reject; }); }
        return structuredClone(saved);
      }
      return base(path, options);
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><MemoryRouter initialEntries={['/projects/project-1/canvases/canvas-1']}>
      <Routes><Route path="/projects/:projectId/canvases/:canvasId" element={<CanvasPage />} /></Routes>
    </MemoryRouter></QueryClientProvider>);
    fireEvent.click(await screen.findByRole('button', { name: '修改测试画布' }));
    fireEvent.click(screen.getByRole('button', { name: '立即保存' }));
    await waitFor(() => expect(rejectResponse).toBeTypeOf('function'));
    fireEvent.click(screen.getByRole('button', { name: '继续编辑画布' }));
    await act(async () => { rejectResponse(new Error('连接中断')); });
    await screen.findByText('保存失败');
    fireEvent.click(screen.getByRole('button', { name: '立即保存' }));
    await waitFor(() => expect(saved.graph.nodes[0].config.text).toBe('changed again'));
    expect(saved.graph.nodes[0].position).toEqual({ x: 420, y: 100 });
    expect(bodies[1]).toEqual(bodies[0]);
    expect(committed.size).toBe(2);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await screen.findByText('已自动保存');
  });
});
