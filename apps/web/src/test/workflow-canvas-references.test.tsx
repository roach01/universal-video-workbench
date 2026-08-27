import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ReactFlowProvider } from '@xyflow/react';
import { canvasGraphSchema, runDetailSchema } from '@uvb/contracts';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import WorkflowCanvas from '../components/WorkflowCanvas';

describe('WorkflowCanvas node reference context', () => {
  it('applies the user generation defaults to newly added nodes', async () => {
    const onGraphChange = vi.fn();
    render(
      <MemoryRouter>
        <ReactFlowProvider>
          <div style={{ width: 1200, height: 800 }}>
            <WorkflowCanvas
            assets={[]}
            initialGraph={canvasGraphSchema.parse({ nodes: [], edges: [], viewport: { x: 0, y: 0, zoom: 1 } })}
            generationDefaults={{
              text: { textProviderConfigId: 'text-config', textModelId: 'text-model' },
              image: { imageProviderConfigId: 'image-config', imageModelId: 'image-model' },
              video: { provider: 'comfyui', comfyUiConfigId: 'video-config' },
            }}
            onGraphChange={onGraphChange}
            onUpload={vi.fn(async () => [])}
            onRenameAsset={vi.fn(async () => undefined)}
            onRun={vi.fn()}
            onToast={vi.fn()}
            />
          </div>
        </ReactFlowProvider>
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole('button', { name: /文字生成/ }));
    fireEvent.click(screen.getByRole('button', { name: /文生图/ }));
    fireEvent.click(screen.getByRole('button', { name: /视频生成/ }));

    await waitFor(() => {
      const graph = onGraphChange.mock.calls.at(-1)?.[0];
      expect(graph.nodes).toHaveLength(3);
      expect(graph.nodes.find((node: { type: string }) => node.type === 'generate.text')?.config).toMatchObject({ textProviderConfigId: 'text-config', textModelId: 'text-model' });
      expect(graph.nodes.find((node: { type: string }) => node.type === 'generate.image')?.config).toMatchObject({ imageProviderConfigId: 'image-config', imageModelId: 'image-model' });
      expect(graph.nodes.find((node: { type: string }) => node.type === 'generate.video')?.config).toMatchObject({
        provider: 'comfyui',
        comfyUiConfigId: 'video-config',
        promptOptimization: { textProviderConfigId: 'text-config', textModelId: 'text-model' },
      });
    });
  });

  it('resolves generated artifact references in the selected-node inspector', async () => {
    const graph = canvasGraphSchema.parse({
      nodes: [
        { id: 'image-node', name: '白白1.png', type: 'asset.reference', position: { x: 0, y: 0 }, config: { assetIds: [] } },
        {
          id: 'input-node', name: '原始需求', type: 'input.text', position: { x: 260, y: 0 },
          config: { text: '15 秒视频', content: { html: '<p></p>', template: '15 秒视频，{{node:image-node}} 打篮球', mentions: ['image-node'], skillVersionIds: [] } },
        },
        {
          id: 'text-node', name: '优化后', type: 'generate.text', position: { x: 520, y: 0 },
          config: { model: 'deepseek-v4-flash', prompt: '优化提示词', content: { html: '<p></p>', template: '优化 {{node:input-node}}', mentions: ['input-node'], skillVersionIds: [] } },
        },
      ],
      edges: [
        { id: 'image-input', source: 'image-node', target: 'input-node' },
        { id: 'input-text', source: 'input-node', target: 'text-node' },
      ],
      viewport: { x: 0, y: 0, zoom: 1 },
    });
    const run = runDetailSchema.parse({
      id: 'run-1', projectId: 'project-1', mode: 'NODE', targetNodeId: 'text-node', status: 'SUCCEEDED', progress: 100, attempt: 1,
      errorCategory: null, errorMessage: null, diagnostic: null, createdAt: '2026-08-26T00:00:00Z', updatedAt: '2026-08-26T00:00:01Z',
      nodeRuns: [{
        id: 'node-run-1', nodeId: 'text-node', nodeType: 'generate.text', status: 'SUCCEEDED', attempt: 1, provider: 'deepseek',
        input: { prompt: '优化提示词' }, output: { kind: 'text', text: '使用 {{node:image-node}} <Picture 1>。' },
        errorCategory: null, errorMessage: null, diagnostic: null, startedAt: '2026-08-26T00:00:00Z', finishedAt: '2026-08-26T00:00:01Z', updatedAt: '2026-08-26T00:00:01Z',
      }],
      artifacts: [{
        id: 'artifact-1', nodeRunId: 'node-run-1', assetId: null, kind: 'TEXT', name: '优化后.txt', mimeType: 'text/plain',
        textContent: '使用 {{node:image-node}} <Picture 1>。', jsonContent: null, createdAt: '2026-08-26T00:00:01Z',
      }],
    });

    const { container } = render(
      <ReactFlowProvider>
        <div style={{ width: 1200, height: 800 }}>
          <WorkflowCanvas
            assets={[]}
            initialGraph={graph}
            runs={[run]}
            onGraphChange={vi.fn()}
            onUpload={vi.fn(async () => [])}
            onRenameAsset={vi.fn(async () => undefined)}
            onRun={vi.fn()}
            onToast={vi.fn()}
          />
        </div>
      </ReactFlowProvider>,
    );

    const outputNode = [...container.querySelectorAll('.react-flow__node')].find((element) => element.textContent?.includes('优化后'));
    expect(outputNode).toBeTruthy();
    fireEvent.click(outputNode!);

    const artifacts = await waitFor(() => {
      const section = container.querySelector<HTMLElement>('.inspector-artifacts');
      expect(section).toBeTruthy();
      return section!;
    });
    expect(within(artifacts).getByText('@白白1.png')).toHaveClass('flow-reference-token');
    expect(within(artifacts).queryByText('@已删除节点')).not.toBeInTheDocument();
  });

  it('persists the first successful result snapshot and synchronizes an automatic media name', async () => {
    const graph = canvasGraphSchema.parse({
      nodes: [{
        id: 'image-node', name: '图生图', nameMode: 'auto', type: 'generate.image', position: { x: 0, y: 0 },
        config: { prompt: '篮球少年', size: '1:1', resolution: '1k', imageAssetIds: [] },
      }],
      edges: [], viewport: { x: 0, y: 0, zoom: 1 },
    });
    const run = runDetailSchema.parse({
      id: 'run-image', projectId: 'project-1', mode: 'NODE', targetNodeId: 'image-node', status: 'SUCCEEDED', progress: 100, attempt: 1,
      errorCategory: null, errorMessage: null, diagnostic: null, createdAt: '2026-08-27T01:00:00Z', updatedAt: '2026-08-27T01:00:01Z',
      nodeRuns: [{
        id: 'image-run', nodeId: 'image-node', nodeType: 'generate.image', status: 'SUCCEEDED', attempt: 1, provider: 'apimart',
        input: { prompt: '篮球少年' }, output: { kind: 'assets', assetIds: ['asset-image'] },
        errorCategory: null, errorMessage: null, diagnostic: null, startedAt: '2026-08-27T01:00:00Z', finishedAt: '2026-08-27T01:00:01Z', updatedAt: '2026-08-27T01:00:01Z',
      }],
      artifacts: [{
        id: 'artifact-image', nodeRunId: 'image-run', assetId: 'asset-image', kind: 'IMAGE', name: '街头篮球少年.png', mimeType: 'image/png',
        textContent: null, jsonContent: null, createdAt: '2026-08-27T01:00:01Z', url: 'https://signed.example/image.png',
      }],
    });
    const onGraphChange = vi.fn();

    render(
      <ReactFlowProvider>
        <div style={{ width: 1200, height: 800 }}>
          <WorkflowCanvas
            assets={[]}
            initialGraph={graph}
            runs={[run]}
            onGraphChange={onGraphChange}
            onUpload={vi.fn(async () => [])}
            onRenameAsset={vi.fn(async () => undefined)}
            onRun={vi.fn()}
            onToast={vi.fn()}
          />
        </div>
      </ReactFlowProvider>,
    );

    await waitFor(() => {
      const savedNode = onGraphChange.mock.calls.map(([savedGraph]) => savedGraph.nodes[0]).find((savedNode) => savedNode?.resultSnapshot);
      expect(savedNode).toMatchObject({
        name: '街头篮球少年',
        nameMode: 'auto',
        resultSnapshot: {
          output: { kind: 'assets', assetIds: ['asset-image'] },
          artifacts: [{ assetId: 'asset-image', name: '街头篮球少年.png', kind: 'IMAGE' }],
        },
      });
      expect(savedNode?.resultSnapshot?.artifacts[0]).not.toHaveProperty('url');
    });
  });

  it('expands a completed video node so its prompt, player, and footer do not overlap', async () => {
    const graph = canvasGraphSchema.parse({
      nodes: [{
        id: 'video-node', name: '视频生成', nameMode: 'auto', type: 'generate.video', position: { x: 0, y: 0 },
        config: { prompt: '镜头缓慢推进', provider: 'comfyui', comfyUiConfigId: 'cfg-1', aspectRatio: '16:9', resolution: '480p', durationSeconds: 5 },
      }],
      edges: [], viewport: { x: 0, y: 0, zoom: 1 },
    });
    const run = runDetailSchema.parse({
      id: 'run-video', projectId: 'project-1', mode: 'NODE', targetNodeId: 'video-node', status: 'SUCCEEDED', progress: 100, attempt: 1,
      errorCategory: null, errorMessage: null, diagnostic: null, createdAt: '2026-08-27T02:00:00Z', updatedAt: '2026-08-27T02:00:01Z',
      nodeRuns: [{
        id: 'video-run', nodeId: 'video-node', nodeType: 'generate.video', status: 'SUCCEEDED', attempt: 1, provider: 'comfyui',
        input: { prompt: '镜头缓慢推进' }, output: { kind: 'assets', assetIds: ['asset-video'] },
        errorCategory: null, errorMessage: null, diagnostic: null, startedAt: '2026-08-27T02:00:00Z', finishedAt: '2026-08-27T02:00:01Z', updatedAt: '2026-08-27T02:00:01Z',
      }],
      artifacts: [{
        id: 'artifact-video', nodeRunId: 'video-run', assetId: 'asset-video', kind: 'VIDEO', name: '镜头推进.mp4', mimeType: 'video/mp4',
        textContent: null, jsonContent: null, createdAt: '2026-08-27T02:00:01Z',
      }],
    });
    const onGraphChange = vi.fn();

    render(
      <ReactFlowProvider>
        <div style={{ width: 1200, height: 800 }}>
          <WorkflowCanvas
            assets={[]}
            initialGraph={graph}
            runs={[run]}
            onGraphChange={onGraphChange}
            onUpload={vi.fn(async () => [])}
            onRenameAsset={vi.fn(async () => undefined)}
            onRun={vi.fn()}
            onToast={vi.fn()}
          />
        </div>
      </ReactFlowProvider>,
    );

    await waitFor(() => {
      const savedNode = onGraphChange.mock.calls.map(([savedGraph]) => savedGraph.nodes[0]).find((node) => node?.resultSnapshot);
      expect(savedNode).toMatchObject({ width: 320, height: 288 });
    });
  });

  it('upgrades an older saved video result that still has compact text-node dimensions', async () => {
    const capturedAt = '2026-08-27T02:00:01Z';
    const graph = canvasGraphSchema.parse({
      nodes: [{
        id: 'video-node', name: '镜头推进', type: 'generate.video', position: { x: 0, y: 0 }, width: 216, height: 210,
        config: { prompt: '镜头缓慢推进', provider: 'comfyui', comfyUiConfigId: 'cfg-1', aspectRatio: '16:9', resolution: '480p', durationSeconds: 5 },
        resultSnapshot: {
          output: { kind: 'assets', assetIds: ['asset-video'] },
          artifacts: [{
            assetId: 'asset-video', kind: 'VIDEO', name: '镜头推进.mp4', mimeType: 'video/mp4',
            textContent: null, jsonContent: null, createdAt: capturedAt,
          }],
          capturedAt,
        },
      }],
      edges: [], viewport: { x: 0, y: 0, zoom: 1 },
    });
    const onGraphChange = vi.fn();

    render(
      <ReactFlowProvider>
        <div style={{ width: 1200, height: 800 }}>
          <WorkflowCanvas
            assets={[]}
            initialGraph={graph}
            runs={[]}
            onGraphChange={onGraphChange}
            onUpload={vi.fn(async () => [])}
            onRenameAsset={vi.fn(async () => undefined)}
            onRun={vi.fn()}
            onToast={vi.fn()}
          />
        </div>
      </ReactFlowProvider>,
    );

    await waitFor(() => {
      expect(onGraphChange.mock.calls.at(-1)?.[0].nodes[0]).toMatchObject({ width: 320, height: 288 });
    });
  });
});
