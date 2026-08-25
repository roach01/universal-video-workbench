import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import CanvasPage from '../pages/CanvasPage';

const { apiJsonMock } = vi.hoisted(() => ({ apiJsonMock: vi.fn() }));

vi.mock('../lib/api', () => ({
  apiJson: apiJsonMock,
  ApiClientError: class ApiClientError extends Error { status = 500; },
}));

vi.mock('../lib/assets', () => ({
  fetchMediaAssets: vi.fn().mockResolvedValue([]),
  uploadMediaFiles: vi.fn().mockResolvedValue([]),
}));

vi.mock('../store/session', () => ({
  useSessionStore: (selector: (state: { setCurrentProjectId: () => void }) => unknown) => selector({ setCurrentProjectId: vi.fn() }),
}));

vi.mock('../components/WorkflowCanvas', () => ({
  default: () => {
    const [selected, setSelected] = useState(false);
    return <button type="button" onClick={() => setSelected(true)}>{selected ? '测试节点已选中' : '选择测试节点'}</button>;
  },
}));

const graph = {
  nodes: [{ id: 'node-1', name: '测试节点', type: 'input.text' as const, position: { x: 0, y: 0 }, disabled: false, config: { text: 'hello' } }],
  edges: [],
  viewport: { x: 0, y: 0, zoom: 1 },
};

describe('CanvasPage state continuity', () => {
  beforeEach(() => {
    apiJsonMock.mockReset();
    apiJsonMock.mockImplementation((path: string) => {
      if (path === 'projects?includeDeleted=true') return Promise.resolve([{ id: 'project-1', name: '测试项目', deletedAt: null, createdAt: '2026-08-25T00:00:00.000Z', updatedAt: '2026-08-25T00:00:00.000Z' }]);
      if (path === 'projects/project-1/canvas') return Promise.resolve({ id: 'canvas-1', projectId: 'project-1', revision: 1, graph, updatedAt: '2026-08-25T00:00:00.000Z' });
      if (path === 'skills' || path.startsWith('runs?')) return Promise.resolve([]);
      throw new Error(`Unexpected request: ${path}`);
    });
  });

  it('keeps the selected node when a focus refetch updates canvas metadata', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/projects/project-1/canvas']}>
          <Routes><Route path="/projects/:projectId/canvas" element={<CanvasPage />} /></Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    fireEvent.click(await screen.findByRole('button', { name: '选择测试节点' }));
    expect(screen.getByRole('button', { name: '测试节点已选中' })).toBeVisible();

    await act(async () => {
      queryClient.setQueryData(['canvas', 'project-1'], {
        id: 'canvas-1', projectId: 'project-1', revision: 2, graph, updatedAt: '2026-08-25T00:01:00.000Z',
      });
      await new Promise((resolve) => window.setTimeout(resolve, 20));
    });

    expect(screen.getByRole('button', { name: '测试节点已选中' })).toBeVisible();
  });
});
