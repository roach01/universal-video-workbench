import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState, type ReactNode } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { projectProductionContextSchema, type CanvasGraph, type NodeRuntimeDto, type ProjectDto, type RunDetailDto, type RunDto } from '@uvb/contracts';
import CanvasPage from '../pages/CanvasPage';
import { ApiClientError } from '../lib/api';
import { fetchMediaAssets } from '../lib/assets';

const { apiJsonMock, openAgentEventStreamMock, requestCanvasArtifactArchiveMock } = vi.hoisted(() => ({
  apiJsonMock: vi.fn(),
  openAgentEventStreamMock: vi.fn(),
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

vi.mock('../lib/agent-events', () => ({
  openAgentEventStream: openAgentEventStreamMock,
}));

vi.mock('../components/AgentPanel', () => ({
  default: (props: { session?: { id: string } | null; onMessage: (input: { message: string; referencedNodeIds: string[] }) => void }) => props.session
    ? <button type="button" onClick={() => props.onMessage({ message: '按我的调整继续', referencedNodeIds: [] })}>继续测试对话</button>
    : null,
}));

vi.mock('../components/WorkflowCanvas', () => ({
  default: (props: { runs?: Array<{ id: string }>; nodeRuntimes?: Array<{ id: string }>; onGraphChange: (graph: CanvasGraph) => void; agentPanel?: ReactNode }) => {
    const [selected, setSelected] = useState(false);
    const runtimeRuns = props.runs ?? [];
    return <>
      <button type="button" onClick={() => setSelected(true)}>{selected ? '测试节点已选中' : '选择测试节点'}</button>
      <button type="button" onClick={() => props.onGraphChange({ ...graph, nodes: graph.nodes.map((node) => ({ ...node, config: { text: 'changed' } })) })}>修改测试画布</button>
      <output aria-label="画布运行">{runtimeRuns.map((run) => run.id).join(',')}</output>
      <output aria-label="画布节点运行">{(props.nodeRuntimes ?? []).map((runtime) => runtime.id).join(',')}</output>
      {props.agentPanel}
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
    openAgentEventStreamMock.mockReset();
    requestCanvasArtifactArchiveMock.mockReset();
    requestCanvasArtifactArchiveMock.mockResolvedValue(undefined);
    openAgentEventStreamMock.mockImplementation((_sessionId: string, _after: number, signal: AbortSignal) => new Promise<void>((resolve) => {
      if (signal.aborted) resolve();
      else signal.addEventListener('abort', () => resolve(), { once: true });
    }));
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

  it('refreshes node outputs when an Agent run appears after an empty canvas and then finishes', async () => {
    const base = apiJsonMock.getMockImplementation()!;
    let runtimes: Array<{ id: string; nodeId: string; status: string }> = [];
    apiJsonMock.mockImplementation((path: string, ...args: unknown[]) => {
      if (path === 'runs/node-runtimes?canvasId=canvas-1') return Promise.resolve(runtimes);
      if (path === 'runs/agent-run') return Promise.resolve({ id: 'agent-run', status: 'SUCCEEDED', nodeRuns: [], artifacts: [] });
      return base(path, ...args);
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    render(<QueryClientProvider client={client}><MemoryRouter initialEntries={['/projects/project-1/canvases/canvas-1']}>
      <Routes><Route path="/projects/:projectId/canvases/:canvasId" element={<CanvasPage />} /></Routes>
    </MemoryRouter></QueryClientProvider>);
    await waitFor(() => expect(client.getQueryData(['node-runtimes', 'canvas-1'])).toEqual([]));
    runtimes = [{ id: 'pending-image', nodeId: 'image', status: 'WAITING' }];
    const run = { id: 'agent-run', status: 'QUEUED', attempt: 1, updatedAt: '2026-09-06T00:00:00Z' };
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
      if (path === 'projects/project-1/canvases/canvas-1/agent-sessions/active') return Promise.resolve(null);
      if (path === 'projects/project-1/canvases/canvas-1/agent-sessions') return Promise.resolve([]);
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
      if (path === 'autodl-config' || path === 'agent-providers/codex') return Promise.resolve(null);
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

  it('saves the latest local graph immediately when requested', async () => {
    const now = '2026-08-25T00:00:00.000Z';
    apiJsonMock.mockImplementation((path: string, options?: { method?: string; json?: { graph: CanvasGraph } }) => {
      if (path === 'projects?includeDeleted=true') return Promise.resolve([{ id: 'project-1', name: '测试项目', settingsRevision: 0, productionContext: {}, deletedAt: null, createdAt: now, updatedAt: now }]);
      if (path === 'projects/project-1/canvases') return Promise.resolve([{ id: 'canvas-1', projectId: 'project-1', name: '默认场景', sortOrder: 0, revision: 1, productionContext: {}, deletedAt: null, updatedAt: now }]);
      if (path === 'projects/project-1/canvases/canvas-1' && options?.method === 'put') {
        return Promise.resolve({ id: 'canvas-1', projectId: 'project-1', name: '默认场景', sortOrder: 0, revision: 2, productionContext: {}, deletedAt: null, graph: options.json?.graph, updatedAt: now });
      }
      if (path === 'projects/project-1/canvases/canvas-1') return Promise.resolve({ id: 'canvas-1', projectId: 'project-1', name: '默认场景', sortOrder: 0, revision: 1, productionContext: {}, deletedAt: null, graph, updatedAt: now });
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

    fireEvent.click(await within(view.container).findByRole('button', { name: '修改测试画布' }));
    fireEvent.click(within(view.container).getByRole('button', { name: '立即保存' }));

    await waitFor(() => expect(apiJsonMock).toHaveBeenCalledWith('projects/project-1/canvases/canvas-1', expect.objectContaining({
      method: 'put',
      json: expect.objectContaining({ revision: 1, graph: expect.objectContaining({ nodes: [expect.objectContaining({ config: { text: 'changed' } })] }) }),
    })));
    expect(within(view.container).getByText('已自动保存')).toBeVisible();
  });

  it('saves manual canvas edits before continuing a finished Agent conversation', async () => {
    const now = '2026-09-01T02:00:00.000Z';
    const order: string[] = [];
    const stopped = {
      id: 'session-1', projectId: 'project-1', canvasId: 'canvas-1', title: '短剧编排', status: 'STOPPED', prompt: '制作短剧',
      brainType: 'text', textProviderConfigId: 'provider-1', startRevision: 1, startSettingsRevision: 0, finalRevision: 2, finalSettingsRevision: 0, lease: 2,
      modelId: 'deepseek-v4-pro', reasoningEffort: 'high', warnings: [], errorCode: null, errorMessage: null,
      startedAt: now, finishedAt: now, undoneAt: null, createdAt: now, updatedAt: now,
    };
    const resumed = { ...stopped, status: 'QUEUED', startRevision: 2, finalRevision: null, lease: 3, startedAt: null, finishedAt: null };
    apiJsonMock.mockImplementation((path: string, options?: { method?: string; json?: { graph?: CanvasGraph } }) => {
      if (path === 'projects?includeDeleted=true') return Promise.resolve([{ id: 'project-1', name: '测试项目', settingsRevision: 0, productionContext: {}, deletedAt: null, createdAt: now, updatedAt: now }]);
      if (path === 'projects/project-1/canvases') return Promise.resolve([{ id: 'canvas-1', projectId: 'project-1', name: '默认场景', sortOrder: 0, revision: 1, productionContext: {}, deletedAt: null, updatedAt: now }]);
      if (path === 'projects/project-1/canvases/canvas-1' && options?.method === 'put') {
        order.push('save');
        return Promise.resolve({ id: 'canvas-1', projectId: 'project-1', name: '默认场景', sortOrder: 0, revision: 2, productionContext: {}, deletedAt: null, graph: options.json?.graph, updatedAt: now });
      }
      if (path === 'projects/project-1/canvases/canvas-1') return Promise.resolve({ id: 'canvas-1', projectId: 'project-1', name: '默认场景', sortOrder: 0, revision: 1, productionContext: {}, deletedAt: null, graph, updatedAt: now });
      if (path === 'projects/project-1/canvases/canvas-1/agent-sessions/active') return Promise.resolve(null);
      if (path === 'projects/project-1/canvases/canvas-1/agent-sessions') return Promise.resolve([stopped]);
      if (path === 'agent-sessions/session-1/messages') { order.push('message'); return Promise.resolve(resumed); }
      if (path === 'agent-sessions/session-1') return Promise.resolve(stopped);
      if (path === 'skills' || path === 'asset-folders' || path === 'comfyui-configs' || path === 'text-provider-configs' || path === 'image-provider-configs' || path.startsWith('runs?') || path.startsWith('runs/node-runtimes?')) return Promise.resolve([]);
      if (path === 'generation-defaults' || path === 'agent-providers/codex') return Promise.resolve(null);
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

    fireEvent.click(await within(view.container).findByRole('button', { name: '修改测试画布' }));
    fireEvent.click(await within(view.container).findByRole('button', { name: '继续测试对话' }));

    await waitFor(() => expect(order).toHaveLength(2));
    expect(order).toEqual(['save', 'message']);
  });

  it('authorizes only the generation budget while other production settings remain locked', async () => {
    const now = '2026-09-02T08:00:00.000Z';
    const activeSession = {
      id: 'session-active', projectId: 'project-1', canvasId: 'canvas-1', title: '正在编排', status: 'RUNNING', prompt: '制作 MV',
      brainType: 'codex', textProviderConfigId: null, startRevision: 1, startSettingsRevision: 0, finalRevision: null, finalSettingsRevision: null, lease: 1,
      modelId: 'gpt-5.6-sol', reasoningEffort: 'high', warnings: [], errorCode: null, errorMessage: null,
      startedAt: now, finishedAt: null, undoneAt: null, createdAt: now, updatedAt: now,
    };
    let project: ProjectDto = { id: 'project-1', name: '测试项目', settingsRevision: 0, productionContext: projectProductionContextSchema.parse({ visualStyle: '初始风格' }), deletedAt: null, createdAt: now, updatedAt: now };
    apiJsonMock.mockImplementation((path: string, options?: { method?: string; json?: { settingsRevision: number; mvExecution: NonNullable<ProjectDto['productionContext']['mvExecution']> } }) => {
      if (path === 'projects?includeDeleted=true') return Promise.resolve([project]);
      if (path === 'projects/project-1/mv-execution') {
        project = { ...project, settingsRevision: project.settingsRevision + 1, productionContext: { ...project.productionContext, mvExecution: options!.json!.mvExecution } };
        return Promise.resolve(project);
      }
      if (path === 'projects/project-1/canvases') return Promise.resolve([{ id: 'canvas-1', projectId: 'project-1', name: '默认场景', sortOrder: 0, revision: 1, productionContext: {}, deletedAt: null, updatedAt: now }]);
      if (path === 'projects/project-1/canvases/canvas-1') return Promise.resolve({ id: 'canvas-1', projectId: 'project-1', name: '默认场景', sortOrder: 0, revision: 1, productionContext: {}, deletedAt: null, graph, updatedAt: now });
      if (path === 'projects/project-1/canvases/canvas-1/agent-sessions/active') return Promise.resolve(activeSession);
      if (path === 'projects/project-1/canvases/canvas-1/agent-sessions') return Promise.resolve([activeSession]);
      if (path === 'agent-sessions/session-active') return Promise.resolve(activeSession);
      if (path === 'skills' || path === 'asset-folders' || path === 'comfyui-configs' || path === 'text-provider-configs' || path === 'image-provider-configs' || path.startsWith('runs?') || path.startsWith('runs/node-runtimes?')) return Promise.resolve([]);
      if (path === 'generation-defaults' || path === 'agent-providers/codex') return Promise.resolve(null);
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

    const settingsButton = await within(view.container).findByRole('button', { name: '制作设置' });
    expect(settingsButton).toBeEnabled();
    fireEvent.click(settingsButton);
    expect(await screen.findByText('Agent 正在修改制作设置，当前为只读模式。')).toBeVisible();
    expect(screen.getByLabelText('视觉风格')).toHaveAttribute('readonly');
    expect(screen.queryByRole('button', { name: '保存项目设置' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('MV 制作与生成'));
    expect(screen.getByRole('combobox', { name: '质量把关' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '调整生成额度' }));
    expect(screen.queryByRole('dialog', { name: '制作设置' })).not.toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'MV 生成额度' })).toBeVisible();
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.change(screen.getByRole('spinbutton', { name: /视频总秒数/ }), { target: { value: '600' } });
    fireEvent.change(screen.getByRole('spinbutton', { name: /图片总张数/ }), { target: { value: '36' } });

    // Agent changes unrelated production settings while the budget editor is open.
    project = { ...project, settingsRevision: 8, productionContext: { ...project.productionContext, visualStyle: 'Agent 最新风格', mvReviewMode: 'agent', mvLipSyncPilotNodeIds: ['pilot-a', 'pilot-b'] } };
    await act(async () => { queryClient.setQueryData(['projects'], [project]); });
    fireEvent.click(screen.getByRole('button', { name: '保存生成额度' }));
    await waitFor(() => expect(apiJsonMock).toHaveBeenCalledWith('projects/project-1/mv-execution', {
      method: 'patch', retry: 0, json: { settingsRevision: 8, mvExecution: { enabled: true, maxVideoSeconds: 600, maxImageCount: 36 } },
    }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'MV 生成额度' })).not.toBeInTheDocument());
    expect(queryClient.getQueryData<ProjectDto[]>(['projects'])?.[0]?.productionContext).toMatchObject({ visualStyle: 'Agent 最新风格', mvReviewMode: 'agent', mvLipSyncPilotNodeIds: ['pilot-a', 'pilot-b'], mvExecution: { enabled: true, maxVideoSeconds: 600, maxImageCount: 36 } });
    expect(apiJsonMock.mock.calls.some(([path, options]) => path === 'projects/project-1' && options?.method === 'patch')).toBe(false);
    expect(screen.getByRole('button', { name: '停止 Agent' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'MV 生成额度' }));
    expect(screen.getByRole('checkbox')).toBeChecked();
    expect(screen.getByRole('spinbutton', { name: /视频总秒数/ })).toHaveValue(600);
  });

  it('refreshes a conflicting revision and preserves the budget draft for an explicit retry', async () => {
    const base = apiJsonMock.getMockImplementation()!;
    const now = '2026-09-07T08:00:00.000Z';
    let project: ProjectDto = { id: 'project-1', name: '测试项目', settingsRevision: 1, productionContext: projectProductionContextSchema.parse({}), deletedAt: null, createdAt: now, updatedAt: now };
    let budgetRequests = 0;
    apiJsonMock.mockImplementation((path: string, options?: { method?: string; json?: { settingsRevision: number; mvExecution: NonNullable<ProjectDto['productionContext']['mvExecution']> } }) => {
      if (path === 'projects?includeDeleted=true') return Promise.resolve([project]);
      if (path === 'projects/project-1/mv-execution') {
        budgetRequests++;
        if (budgetRequests === 1) {
          project = { ...project, settingsRevision: 2, productionContext: { ...project.productionContext, visualStyle: '刚更新的风格' } };
          return Promise.reject(new ApiClientError({ code: 'PROJECT_SETTINGS_REVISION_CONFLICT', message: '项目已更新', requestId: 'test' }, 409));
        }
        project = { ...project, settingsRevision: 3, productionContext: { ...project.productionContext, mvExecution: options!.json!.mvExecution } };
        return Promise.resolve(project);
      }
      return base(path, options);
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={queryClient}><MemoryRouter initialEntries={['/projects/project-1/canvases/canvas-1']}>
      <Routes><Route path="/projects/:projectId/canvases/:canvasId" element={<CanvasPage />} /></Routes>
    </MemoryRouter></QueryClientProvider>);
    fireEvent.click(await screen.findByRole('button', { name: 'MV 生成额度' }));
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.change(screen.getByRole('spinbutton', { name: /视频总秒数/ }), { target: { value: '400' } });
    fireEvent.click(screen.getByRole('button', { name: '保存生成额度' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('你填写的额度已保留，请再次保存');
    expect(budgetRequests).toBe(1);
    expect(screen.getByRole('checkbox')).toBeChecked();
    expect(screen.getByRole('spinbutton', { name: /视频总秒数/ })).toHaveValue(400);
    fireEvent.click(screen.getByRole('button', { name: '保存生成额度' }));
    await waitFor(() => expect(apiJsonMock).toHaveBeenCalledWith('projects/project-1/mv-execution', {
      method: 'patch', retry: 0, json: { settingsRevision: 2, mvExecution: { enabled: true, maxVideoSeconds: 400, maxImageCount: 0 } },
    }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'MV 生成额度' })).not.toBeInTheDocument());
    expect(project.productionContext.visualStyle).toBe('刚更新的风格');
    expect(budgetRequests).toBe(2);
  });
});
