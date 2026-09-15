import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render as rtlRender, screen, waitFor, within } from '@testing-library/react';
import { ReactFlowProvider } from '@xyflow/react';
import { canvasGraphSchema, runDetailSchema, summarizeProductionScript } from '@uvb/contracts';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import WorkflowCanvas, { mediaFilesFromClipboard } from '../components/WorkflowCanvas';

afterEach(cleanup);

describe('WorkflowCanvas node reference context', () => {
  it('blocks pending video runs through shortcuts and context menus', async () => {
    const graph = canvasGraphSchema.parse({ nodes: [{ id: 'planned', name: '待摄影视频', type: 'generate.video', position: { x: 0, y: 0 }, config: { provider: 'autodl', autoDlModel: 'minimax_h3_lightx2v_v5_15s', productionReadiness: { status: 'PLANNED', missing: [] } } }], edges: [], viewport: { x: 0, y: 0, zoom: 1 } });
    const onRun = vi.fn(), onToast = vi.fn();
    const { container } = render(<MemoryRouter><ReactFlowProvider><div style={{ width: 1200, height: 800 }}>
      <WorkflowCanvas assets={[]} initialGraph={graph} onGraphChange={vi.fn()} onRun={onRun} onToast={onToast}
        onUpload={vi.fn(async () => [])} onRenameAsset={vi.fn(async () => undefined)} />
    </div></ReactFlowProvider></MemoryRouter>);
    const card = container.querySelector('.react-flow__node[data-id="planned"]')!;
    fireEvent.click(card);
    await waitFor(() => expect(card).toHaveClass('selected'));
    fireEvent.keyDown(window, { key: 'Enter', metaKey: true });
    expect(onRun).not.toHaveBeenCalled();
    expect(onToast).toHaveBeenCalledWith('待摄影方案，完成后才能生成');
    fireEvent.contextMenu(card);
    expect(screen.getByRole('button', { name: /运行当前节点/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: /运行到此节点.*⇧/ })).toBeDisabled();
  });
  it('locates reused identities and era costumes without mutating an Agent-owned canvas', async () => {
    const graph = canvasGraphSchema.parse({ nodes: [
      { id: 'identity', name: '人物身份 · 小伟', type: 'asset.reference', position: { x: 80, y: 80 }, config: { assetIds: ['actor'] }, productionContext: { characterIds: ['xiaowei'] } },
      { id: 'look', name: '造型锚点 · 小伟 · 十一年后', type: 'generate.image', position: { x: 440, y: 80 }, config: { prompt: '保持人物身份', productionRole: 'character-costume.turnaround' }, productionContext: { characterIds: ['xiaowei'] } },
    ], edges: [], viewport: { x: 0, y: 0, zoom: 1 } });
    const onGraphChange = vi.fn();
    const onRun = vi.fn();
    const { container } = render(<ReactFlowProvider><div style={{ width: 1200, height: 800 }}>
      <WorkflowCanvas assets={[]} initialGraph={graph} readOnly onGraphChange={onGraphChange} onRun={onRun}
        productionSummary={summarizeProductionScript([])}
        onUpload={vi.fn(async () => [])} onRenameAsset={vi.fn(async () => undefined)} onToast={vi.fn()} />
    </div></ReactFlowProvider>);
    const locator = screen.getByRole('combobox', { name: '定位人物与造型' });
    expect(within(locator).getAllByRole('option').map(option => option.textContent)).toEqual(['人物与造型 2', '人物身份 · 小伟 · 已复用', '造型锚点 · 小伟 · 十一年后 · 待生成']);
    fireEvent.change(locator, { target: { value: 'identity' } });
    await waitFor(() => expect(container.querySelector('.react-flow__node[data-id="identity"]')).toHaveClass('selected'));
    expect(onGraphChange).not.toHaveBeenCalled();
    expect(onRun).not.toHaveBeenCalled();
  });
  it('locates a specific video at overlapping coordinates while the Agent runs without changing the graph or generating', async () => {
    const graph = canvasGraphSchema.parse({ nodes: [
      { id: 'later', name: '镜头 02 · 视频', type: 'generate.video', position: { x: 1360, y: 80 }, config: { editMapping: { timelineStartMs: 5000, timelineEndMs: 10000, sourceStartMs: 0, sourceEndMs: 5000 } } },
      { id: 'first', name: '镜头 01 · 视频', type: 'generate.video', position: { x: 1360, y: 80 }, config: { editMapping: { timelineStartMs: 0, timelineEndMs: 5000, sourceStartMs: 0, sourceEndMs: 5000 } } },
    ], edges: [], viewport: { x: 0, y: 0, zoom: 1 } });
    const onGraphChange = vi.fn();
    const onRun = vi.fn();
    const { container } = render(<ReactFlowProvider><div style={{ width: 1200, height: 800 }}>
      <WorkflowCanvas assets={[]} initialGraph={graph} readOnly onGraphChange={onGraphChange} onRun={onRun}
        productionSummary={{ ...summarizeProductionScript([]), plannedSegments: 3, writtenSegments: 3 }}
        onUpload={vi.fn(async () => [])} onRenameAsset={vi.fn(async () => undefined)} onToast={vi.fn()} />
    </div></ReactFlowProvider>);
    const locator = screen.getByRole('combobox', { name: '定位视频节点' });
    expect(locator).toBeEnabled();
    expect(within(locator).getAllByRole('option').map(option => option.textContent)).toEqual([
      '视频节点 2/3', '镜头 01 · 视频 · 待生成', '镜头 02 · 视频 · 待生成',
    ]);
    expect(within(screen.getByRole('status', { name: 'MV 制作进度' })).getByText('已生成 0')).toBeVisible();
    fireEvent.change(locator, { target: { value: 'first' } });
    await waitFor(() => expect(container.querySelector('.react-flow__node[data-id="first"]')).toHaveClass('selected'));
    expect(container.querySelector('.react-flow__node[data-id="later"]')).not.toHaveClass('selected');
    expect(onGraphChange).not.toHaveBeenCalled();
    expect(onRun).not.toHaveBeenCalled();
  });

  it('gives unnamed clipboard blobs an upload-safe media filename', () => {
    const blob = new File(['image-bytes'], '', { type: 'image/png' });
    const files = mediaFilesFromClipboard({ files: [blob], items: [] } as unknown as DataTransfer);

    expect(files).toHaveLength(1);
    expect(files[0]?.name).toMatch(/^粘贴素材-\d+-1\.png$/);
  });

  it('uploads pasted media and places it on the canvas as an asset node', async () => {
    const onGraphChange = vi.fn();
    const pasted = new File(['image-bytes'], 'clipboard.png', { type: 'image/png' });
    const onUpload = vi.fn(async () => [{
      id: 'asset-pasted', kind: 'image' as const, name: 'clipboard.png', sourceType: 'UPLOAD' as const, folderId: null,
      meta: 'image/png / 11 B', mimeType: 'image/png', size: '11', url: 'blob:pasted',
    }]);
    render(
      <MemoryRouter>
        <ReactFlowProvider>
          <div style={{ width: 1200, height: 800 }}>
            <WorkflowCanvas
              assets={[]}
              initialGraph={canvasGraphSchema.parse({ nodes: [], edges: [], viewport: { x: 0, y: 0, zoom: 1 } })}
              onGraphChange={onGraphChange}
              onUpload={onUpload}
              onRenameAsset={vi.fn(async () => undefined)}
              onRun={vi.fn()}
              onToast={vi.fn()}
            />
          </div>
        </ReactFlowProvider>
      </MemoryRouter>,
    );

    fireEvent.paste(window, { clipboardData: { files: [pasted], items: [] } });

    await waitFor(() => expect(onUpload).toHaveBeenCalledWith([pasted], expect.any(Function)));
    await waitFor(() => expect(onGraphChange.mock.calls.at(-1)?.[0].nodes).toEqual([
      expect.objectContaining({ name: 'clipboard.png', type: 'asset.reference', config: { assetIds: ['asset-pasted'] } }),
    ]));
  });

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
      expect(graph.nodes.find((node: { type: string }) => node.type === 'generate.image')?.config).toMatchObject({ imageProviderConfigId: 'image-config', imageModelId: 'image-model', resolution: '2k' });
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
      id: 'run-1', projectId: 'project-1', canvasId: 'canvas-1', mode: 'NODE', targetNodeId: 'text-node', status: 'SUCCEEDED', progress: 100, attempt: 1,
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
      id: 'run-image', projectId: 'project-1', canvasId: 'canvas-1', mode: 'NODE', targetNodeId: 'image-node', status: 'SUCCEEDED', progress: 100, attempt: 1,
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

  it('keeps a completed video inside the same aspect-ratio frame reserved before generation', async () => {
    const graph = canvasGraphSchema.parse({
      nodes: [{
        id: 'video-node', name: '视频生成', nameMode: 'auto', type: 'generate.video', position: { x: 0, y: 0 },
        config: { prompt: '镜头缓慢推进', provider: 'comfyui', comfyUiConfigId: 'cfg-1', aspectRatio: '16:9', resolution: '480p', durationSeconds: 5 },
      }],
      edges: [], viewport: { x: 0, y: 0, zoom: 1 },
    });
    const run = runDetailSchema.parse({
      id: 'run-video', projectId: 'project-1', canvasId: 'canvas-1', mode: 'NODE', targetNodeId: 'video-node', status: 'SUCCEEDED', progress: 100, attempt: 1,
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
      expect(savedNode).toMatchObject({ width: 320, height: 180 });
    });
  });

  it('upgrades an older saved video result to its configured aspect-ratio frame', async () => {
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
      expect(onGraphChange.mock.calls.at(-1)?.[0].nodes[0]).toMatchObject({ width: 320, height: 180 });
    });
  });

  it('keeps selection and generation controls while an active Agent locks canvas edits', async () => {
    const graph = canvasGraphSchema.parse({
      nodes: [{
        id: 'image-node', name: '分镜图', type: 'generate.image', position: { x: 0, y: 0 },
        config: { prompt: '城市清晨', size: '1:1', resolution: '1k', imageAssetIds: [] },
      }],
      edges: [], viewport: { x: 0, y: 0, zoom: 1 },
    });
    const onGraphChange = vi.fn();
    const onRun = vi.fn();
    const { container } = render(
      <ReactFlowProvider>
        <div style={{ width: 1200, height: 800 }}>
          <WorkflowCanvas
            assets={[]}
            initialGraph={graph}
            readOnly
            agentPanel={<div>Agent 正在编排</div>}
            onGraphChange={onGraphChange}
            onUpload={vi.fn(async () => [])}
            onRenameAsset={vi.fn(async () => undefined)}
            onRun={onRun}
            onToast={vi.fn()}
          />
        </div>
      </ReactFlowProvider>,
    );

    const view = within(container);
    expect(await view.findByText('Agent 正在编排')).toBeVisible();
    const nodeRunButton = container.querySelector<HTMLButtonElement>('.flow-node-run');
    expect(nodeRunButton).not.toBeNull();
    expect(nodeRunButton).toBeEnabled();
    fireEvent.click(nodeRunButton!);
    expect(onRun).toHaveBeenCalledWith('THROUGH', 'image-node');
    expect(view.getByTitle('自动整理节点')).toBeDisabled();
    expect(container.querySelector('.palette-slot')).not.toHaveAttribute('inert');
    const sideTabs = within(container.querySelector('.canvas-side-tabs')!);
    expect(sideTabs.getByRole('button', { name: '配置' })).toBeEnabled();
    expect([...container.querySelectorAll<HTMLButtonElement>('.palette-item')].every((button) => button.disabled)).toBe(true);
    fireEvent.click(sideTabs.getByRole('button', { name: '配置' }));
    expect(container.querySelector('.canvas-side-content:not([hidden])')).not.toHaveAttribute('inert');
    fireEvent.click(container.querySelector('.react-flow__node')!);
    await waitFor(() => expect(container.querySelector('.inspector-scroll > .inspector-fields')).toBeDisabled());
    expect(sideTabs.getByRole('button', { name: '配置' })).toHaveClass('active');
    const inspectorRunButton = view.getByRole('button', { name: '运行此节点' });
    expect(inspectorRunButton).toBeEnabled();
    fireEvent.click(inspectorRunButton);
    expect(onRun).toHaveBeenLastCalledWith('NODE', 'image-node');

    fireEvent.keyDown(window, { key: 'Delete' });
    fireEvent.click(view.getByRole('button', { name: '适应画布' }));
    expect(onGraphChange).not.toHaveBeenCalled();
  });

  it('allows confirming regeneration of an existing image result while the Agent is active', async () => {
    const capturedAt = '2026-08-31T09:00:00Z';
    const graph = canvasGraphSchema.parse({
      nodes: [{
        id: 'image-node', name: '分镜图', type: 'generate.image', position: { x: 0, y: 0 },
        config: { prompt: '城市清晨', size: '1:1', resolution: '1k', imageAssetIds: [] },
        resultSnapshot: {
          output: { kind: 'assets', assetIds: ['asset-image'] },
          artifacts: [{
            assetId: 'asset-image', kind: 'IMAGE', name: '城市清晨.png', mimeType: 'image/png',
            textContent: null, jsonContent: null, createdAt: capturedAt,
          }],
          capturedAt,
        },
      }],
      edges: [], viewport: { x: 0, y: 0, zoom: 1 },
    });
    const onRun = vi.fn();
    const { container } = render(
      <ReactFlowProvider>
        <div style={{ width: 1200, height: 800 }}>
          <WorkflowCanvas
            assets={[]}
            initialGraph={graph}
            readOnly
            agentPanel={<div>Agent 正在编排</div>}
            onGraphChange={vi.fn()}
            onUpload={vi.fn(async () => [])}
            onRenameAsset={vi.fn(async () => undefined)}
            onRun={onRun}
            onToast={vi.fn()}
          />
        </div>
      </ReactFlowProvider>,
    );

    fireEvent.click(container.querySelector('.react-flow__node')!);
    fireEvent.click(within(container.querySelector('.canvas-side-tabs')!).getByRole('button', { name: '配置' }));
    fireEvent.click(await within(container).findByRole('button', { name: '运行此节点' }));
    expect(await within(container).findByRole('dialog', { name: '重新运行“分镜图”？' })).toBeVisible();

    fireEvent.click(within(container).getByRole('button', { name: '覆盖并运行' }));
    expect(onRun).toHaveBeenCalledWith('NODE', 'image-node');
  });

  it('lets a large canvas zoom out to five percent', async () => {
    const { container } = render(
      <MemoryRouter>
        <ReactFlowProvider>
          <div style={{ width: 1200, height: 800 }}>
            <WorkflowCanvas
              assets={[]}
              initialGraph={canvasGraphSchema.parse({ nodes: [], edges: [], viewport: { x: 0, y: 0, zoom: 1 } })}
              onGraphChange={vi.fn()}
              onUpload={vi.fn(async () => [])}
              onRenameAsset={vi.fn(async () => undefined)}
              onRun={vi.fn()}
              onToast={vi.fn()}
            />
          </div>
        </ReactFlowProvider>
      </MemoryRouter>,
    );

    const zoomOut = container.querySelector<HTMLButtonElement>('.canvas-topbar .tool-group:last-child button:first-child');
    expect(zoomOut).toBeTruthy();
    for (let index = 0; index < 12; index += 1) fireEvent.click(zoomOut!);

    await waitFor(() => expect(within(container).getByText('5%')).toBeVisible());
  });
});

function render(ui: Parameters<typeof rtlRender>[0]) { return rtlRender(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>); }
