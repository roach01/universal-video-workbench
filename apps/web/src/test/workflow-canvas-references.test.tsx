import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render as rtlRender, screen, waitFor, within } from '@testing-library/react';
import { ReactFlowProvider } from '@xyflow/react';
import { canvasGraphSchema, runDetailSchema } from '@uvb/contracts';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import WorkflowCanvas, { mediaFilesFromClipboard } from '../components/WorkflowCanvas';

afterEach(cleanup);

describe('WorkflowCanvas node reference context', () => {
  it('allows manual shortcuts and context menus despite legacy production status', async () => {
    const graph = canvasGraphSchema.parse({ nodes: [{ id: 'planned', name: '待摄影视频', type: 'generate.video', position: { x: 0, y: 0 }, config: { provider: 'autodl', autoDlModel: 'minimax_h3_lightx2v_v5_15s', productionReadiness: { status: 'PLANNED', missing: [] } } }], edges: [], viewport: { x: 0, y: 0, zoom: 1 } });
    const onRun = vi.fn(), onToast = vi.fn();
    const { container } = render(<MemoryRouter><ReactFlowProvider><div style={{ width: 1200, height: 800 }}>
      <WorkflowCanvas assets={[]} initialGraph={graph} onGraphChange={vi.fn()} onRun={onRun} onToast={onToast}
        onUpload={vi.fn(async () => [])} onRenameAsset={vi.fn(async () => undefined)} />
    </div></ReactFlowProvider></MemoryRouter>);
    const card = container.querySelector('.react-flow__node[data-id="planned"]')!;
    fireEvent.click(card);
    container.querySelector<HTMLElement>('.flow-stage')!.focus();
    await waitFor(() => expect(card).toHaveClass('selected'));
    fireEvent.keyDown(window, { key: 'Enter', metaKey: true });
    expect(onRun).toHaveBeenCalledWith('NODE', 'planned');
    expect(onToast).not.toHaveBeenCalled();
    fireEvent.contextMenu(card);
    expect(screen.getByRole('menuitem', { name: /运行当前节点/ })).toBeEnabled();
    expect(screen.getByRole('menuitem', { name: /运行到此节点.*⇧/ })).toBeEnabled();
  });


  it('gives unnamed clipboard blobs an upload-safe media filename', () => {
    const blob = new File(['image-bytes'], '', { type: 'image/png' });
    const files = mediaFilesFromClipboard({ files: [blob], items: [] } as unknown as DataTransfer);

    expect(files).toHaveLength(1);
    expect(files[0]?.name).toMatch(/^粘贴素材-\d+-1\.png$/);
  });

  it('imports clipboard files once when the browser exposes them through both files and items', () => {
    const file = new File(['image'], 'image.png', { type: 'image/png', lastModified: 1 });
    const itemFile = new File(['image'], 'image.png', { type: 'image/png', lastModified: 2 });
    expect(mediaFilesFromClipboard({ files: [file], items: [{ kind: 'file', getAsFile: () => itemFile } as DataTransferItem] })).toEqual([file]);
    expect(mediaFilesFromClipboard({ files: [], items: [{ kind: 'file', getAsFile: () => itemFile } as DataTransferItem] })).toEqual([itemFile]);
  });

  it.each([['音乐.MP3', '', 'audio/mpeg'], ['视频.mp4', 'application/octet-stream', 'video/mp4']])('recognizes copied %s files without a specific MIME type', (name, type, expectedType) => {
    const files = mediaFilesFromClipboard({ files: [new File(['media'], name!, { type })] });
    expect(files).toHaveLength(1);
    expect(files[0]).toMatchObject({ name, type: expectedType, size: 5 });
  });

  it('uploads pasted media and places it on the canvas as an asset node', async () => {
    const onGraphChange = vi.fn();
    const pasted = new File(['image-bytes'], 'clipboard.png', { type: 'image/png' });
    const onUpload = vi.fn(async () => [{
      id: 'asset-pasted', kind: 'image' as const, name: 'clipboard.png', sourceType: 'UPLOAD' as const, folderId: null,
      meta: 'image/png / 11 B', mimeType: 'image/png', size: '11', url: 'blob:pasted',
    }]);
    const { container } = render(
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

    container.querySelector<HTMLElement>('.flow-stage')!.focus();
    fireEvent.paste(window, { clipboardData: { files: [pasted], items: [] } });

    await waitFor(() => expect(onUpload).toHaveBeenCalledWith([pasted], expect.any(Function)));
    await waitFor(() => expect(onGraphChange.mock.calls.at(-1)?.[0].nodes).toEqual([
      expect.objectContaining({ name: 'clipboard.png', type: 'asset.reference', config: { assetIds: ['asset-pasted'] } }),
    ]));
  });

  it.each([
    ['picture.png', 'image/png', 'image'],
    ['music.mp3', 'audio/mpeg', 'audio'],
    ['movie.mp4', 'video/mp4', 'video'],
  ] as const)('uses the current system clipboard when nodes are replaced by %s', async (name, mimeType, kind) => {
    const onGraphChange = vi.fn();
    const onUpload = vi.fn(async () => [{ id: 'pasted-media', kind, name, sourceType: 'UPLOAD' as const, folderId: null, meta: mimeType, mimeType, size: '5' }]);
    const { container } = render(<MemoryRouter><ReactFlowProvider>
      <WorkflowCanvas assets={[]} initialGraph={canvasGraphSchema.parse({ nodes: [{ id: 'source', name: '原节点', type: 'input.text', position: { x: 0, y: 0 }, config: { text: '正文' } }], edges: [], viewport: { x: 0, y: 0, zoom: 1 } })}
        onGraphChange={onGraphChange} onRun={vi.fn()} onToast={vi.fn()} onUpload={onUpload} onRenameAsset={vi.fn(async () => undefined)} />
    </ReactFlowProvider></MemoryRouter>);
    fireEvent.click(container.querySelector('.react-flow__node[data-id="source"]')!);
    const stage = container.querySelector<HTMLElement>('.flow-stage')!;
    stage.focus();
    const strings = new Map<string, string>();
    const nodeClipboard = { files: [], items: [], setData: (type: string, value: string) => strings.set(type, value), getData: (type: string) => strings.get(type) ?? '' };
    expect(fireEvent.copy(stage, { clipboardData: nodeClipboard })).toBe(false);
    expect(JSON.parse(strings.get('text/plain')!)).toMatchObject({ format: 'uvb.canvas-selection', version: 1 });
    expect(fireEvent.paste(stage, { clipboardData: nodeClipboard })).toBe(false);
    await waitFor(() => expect(onGraphChange.mock.calls.at(-1)?.[0].nodes).toHaveLength(2));
    expect(onUpload).not.toHaveBeenCalled();

    const mediaFile = new File(['media'], name, { type: mimeType });
    const mediaClipboard = { files: [mediaFile], items: [], getData: () => '' };
    const nameInput = screen.getByRole('textbox', { name: '节点名称' });
    nameInput.focus();
    expect(fireEvent.paste(nameInput, { clipboardData: nodeClipboard })).toBe(true);
    expect(fireEvent.paste(nameInput, { clipboardData: mediaClipboard })).toBe(true);
    expect(fireEvent.copy(nameInput, { clipboardData: nodeClipboard })).toBe(true);
    const editor = container.querySelector<HTMLElement>('[contenteditable="true"]')!;
    editor.focus();
    expect(fireEvent.paste(editor, { clipboardData: mediaClipboard })).toBe(true);
    screen.getByRole('button', { name: /文字生成/ }).focus();
    expect(fireEvent.paste(window, { clipboardData: mediaClipboard })).toBe(true);
    expect(onUpload).not.toHaveBeenCalled();

    stage.focus();
    expect(fireEvent.keyDown(stage, { key: 'v', ctrlKey: true })).toBe(true);
    fireEvent.paste(stage, { clipboardData: mediaClipboard });
    await waitFor(() => expect(onUpload).toHaveBeenCalledWith([mediaFile], expect.any(Function)));
    await waitFor(() => expect(onGraphChange.mock.calls.at(-1)?.[0].nodes).toHaveLength(3));
    expect(onGraphChange.mock.calls.at(-1)?.[0].nodes.at(-1)).toMatchObject({ type: 'asset.reference', name });

    const plainClipboard = { files: [], items: [], getData: () => '普通文本，不是节点' };
    expect(fireEvent.paste(stage, { clipboardData: plainClipboard })).toBe(true);
    expect(onGraphChange.mock.calls.at(-1)?.[0].nodes).toHaveLength(3);
    fireEvent.click(container.querySelector('.react-flow__node[data-id="source"]')!);
    stage.focus();
    fireEvent.copy(stage, { clipboardData: nodeClipboard });
    fireEvent.paste(stage, { clipboardData: nodeClipboard });
    await waitFor(() => expect(onGraphChange.mock.calls.at(-1)?.[0].nodes).toHaveLength(4));
    expect(onGraphChange.mock.calls.at(-1)?.[0].nodes.at(-1)).toMatchObject({ type: 'input.text', config: { text: '正文' } });
  });

  it.each(['group', 'image'])('pastes copied %s data on another canvas while preserving results and valid relationships', async selectedId => {
    const snapshot = { output: { assetIds: ['generated-image'] }, artifacts: [], capturedAt: '2026-09-20T00:00:00.000Z' };
    const graph = canvasGraphSchema.parse({
      nodes: [
        { id: 'text', name: '文本', type: 'input.text', position: { x: 20, y: 30 }, groupId: 'group', config: { text: '画面描述' } },
        { id: 'image', name: '图片', type: 'generate.image', position: { x: 300, y: 30 }, groupId: 'group', config: { prompt: '{{node:text}}' }, resultSnapshot: snapshot, coverAssetId: 'generated-image' },
      ],
      groups: [{ id: 'group', name: '分组', position: { x: 100, y: 200 }, width: 600, height: 400 }],
      edges: [{ id: 'reference', source: 'text', target: 'image', referenceRole: 'subject' }], viewport: { x: 0, y: 0, zoom: 1 },
    });
    const props = { assets: [], onRun: vi.fn(), onToast: vi.fn(), onUpload: vi.fn(async () => []), onRenameAsset: vi.fn(async () => undefined) };
    const source = render(<MemoryRouter><ReactFlowProvider><WorkflowCanvas {...props} initialGraph={graph} onGraphChange={vi.fn()} /></ReactFlowProvider></MemoryRouter>);
    fireEvent.click(source.container.querySelector(`.react-flow__node[data-id="${selectedId}"]`)!);
    source.container.querySelector<HTMLElement>('.flow-stage')!.focus();
    let text = '';
    fireEvent.copy(window, { clipboardData: { setData: (_type: string, value: string) => { text = value; } } });
    expect(JSON.parse(text)).toMatchObject({ format: 'uvb.canvas-selection' });
    source.unmount();

    const onGraphChange = vi.fn();
    const target = render(<MemoryRouter><ReactFlowProvider><WorkflowCanvas {...props} initialGraph={canvasGraphSchema.parse({ nodes: [], edges: [], viewport: graph.viewport })} onGraphChange={onGraphChange} /></ReactFlowProvider></MemoryRouter>);
    target.container.querySelector<HTMLElement>('.flow-stage')!.focus();
    fireEvent.paste(window, { clipboardData: { files: [], items: [], getData: () => text } });
    await waitFor(() => expect(onGraphChange.mock.calls.at(-1)?.[0].nodes).toHaveLength(selectedId === 'group' ? 2 : 1));
    const pasted = canvasGraphSchema.parse(onGraphChange.mock.calls.at(-1)![0]);
    const image = pasted.nodes.find(node => node.type === 'generate.image')!;
    expect(image.id).not.toBe('image');
    expect(image.resultSnapshot).toEqual(snapshot);
    expect(image.coverAssetId).toBe('generated-image');
    if (selectedId === 'group') {
      const copiedText = pasted.nodes.find(node => node.type === 'input.text')!;
      expect(pasted.groups).toHaveLength(1);
      expect(image.groupId).toBe(pasted.groups![0]!.id);
      expect(copiedText.groupId).toBe(image.groupId);
      expect(image.config.prompt).toBe(`{{node:${copiedText.id}}}`);
      expect(pasted.edges).toEqual([expect.objectContaining({ source: copiedText.id, target: image.id, referenceRole: 'subject' })]);
    } else {
      expect(image.groupId).toBeUndefined();
      expect(image.position).toEqual({ x: 432, y: 262 });
      expect(pasted.edges).toEqual([]);
      expect(pasted.groups).toEqual([]);
    }
  });

  it('keeps concurrent prompt results, loading, errors and undo attached to their original nodes', async () => {
    const requests = new Map<string, { resolve: (result: { text: string; providerText: string }) => void; reject: (error: Error) => void }>();
    const optimize = vi.fn(({ nodeId }: { nodeId: string }) => new Promise<{ text: string; providerText: string }>((resolve, reject) => requests.set(nodeId, { resolve, reject })));
    const onGraphChange = vi.fn();
    const { container } = render(<MemoryRouter><ReactFlowProvider>
      <WorkflowCanvas assets={[]} initialGraph={canvasGraphSchema.parse({ nodes: ['A', 'B', 'C'].map((id, index) => ({ id, name: id, type: 'generate.video', position: { x: index * 260, y: 0 }, config: { provider: 'autodl', prompt: `${id} 原文`, promptOptimization: { targetModel: 'minimax-h3', textProviderConfigId: 'text', textModelId: 'model' } } })), groups: [{ id: 'group', name: '分组', position: { x: 0, y: 350 }, width: 400, height: 300 }], edges: [], viewport: { x: 0, y: 0, zoom: 1 } })}
        textProviderConfigs={[{ id: 'text', name: '生文', kind: 'deepseek', baseUrl: 'https://api.deepseek.com', apiKeyHint: 'test', models: [{ id: 'model', source: 'manual', supportsVision: false }], modelsFetchedAt: null, createdAt: '', updatedAt: '' }]}
        onOptimizeVideoPrompt={optimize} onGraphChange={onGraphChange} onRun={vi.fn()} onToast={vi.fn()} onUpload={vi.fn(async () => [])} onRenameAsset={vi.fn(async () => undefined)} />
    </ReactFlowProvider></MemoryRouter>);
    const select = (id: string) => fireEvent.click(container.querySelector(`.react-flow__node[data-id="${id}"]`)!);
    for (const id of ['A', 'B', 'C']) {
      select(id);
      fireEvent.click(screen.getByRole('button', { name: '优化提示词' }));
    }
    expect(optimize).toHaveBeenCalledTimes(3);
    select('group');
    select('B');
    expect(screen.getByRole('button', { name: '优化中…' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '优化中…' }));
    expect(optimize).toHaveBeenCalledTimes(3);
    fireEvent.change(screen.getByRole('slider', { name: '视频时长' }), { target: { value: '9' } });
    select('C');
    await act(async () => requests.get('B')!.resolve({ text: 'B 优化结果', providerText: 'B 优化结果' }));
    const graph = () => onGraphChange.mock.calls.at(-1)![0];
    await waitFor(() => expect(graph().nodes.find((node: { id: string }) => node.id === 'B').config).toMatchObject({ prompt: 'B 优化结果', durationSeconds: 9 }));
    expect(graph().nodes.find((node: { id: string }) => node.id === 'C').config.prompt).toBe('C 原文');
    expect(screen.getByRole('button', { name: '优化中…' })).toBeDisabled();
    expect(screen.queryByText('已优化')).not.toBeInTheDocument();
    await act(async () => requests.get('C')!.reject(new Error('C 优化失败')));
    expect(screen.getByText('C 优化失败')).toBeInTheDocument();
    await act(async () => requests.get('A')!.resolve({ text: 'A 优化结果', providerText: 'A 优化结果' }));
    expect(screen.queryByText('已优化')).not.toBeInTheDocument();
    select('A');
    expect(screen.getByText('已优化')).toBeInTheDocument();
    expect(screen.queryByText('C 优化失败')).not.toBeInTheDocument();
    fireEvent.click(within(container.querySelector<HTMLElement>('.optimization-success')!).getByRole('button', { name: '撤销' }));
    await waitFor(() => expect(graph().nodes.find((node: { id: string }) => node.id === 'A').config.prompt).toBe('A 原文'));
    expect(graph().nodes.find((node: { id: string }) => node.id === 'B').config.prompt).toBe('B 优化结果');
    select('B');
    expect(screen.getByText('已优化')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '优化提示词' }));
    fireEvent.click(screen.getByRole('button', { name: '删除节点' }));
    select('A');
    await act(async () => requests.get('B')!.resolve({ text: '已删除节点的结果', providerText: '已删除节点的结果' }));
    await waitFor(() => expect(graph().nodes.map((node: { id: string }) => node.id)).toEqual(['A', 'C']));
    expect(graph().nodes[0].config.prompt).toBe('A 原文');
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
    fireEvent.click(screen.getByRole('button', { name: /图片生成/ }));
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

  it('keeps selection and generation controls in read-only mode', async () => {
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
    expect(container.querySelector('.flow-node-run')).toBeNull();
    fireEvent.mouseEnter(container.querySelector('.react-flow__node')!);
    expect(container.querySelector('.flow-node-run')).toBeNull();
    fireEvent.click(container.querySelector('.react-flow__node')!);
    const nodeRunButton = container.querySelector<HTMLButtonElement>('.flow-node-run');
    expect(nodeRunButton).not.toBeNull();
    expect(nodeRunButton).toBeEnabled();
    fireEvent.click(nodeRunButton!);
    expect(onRun).toHaveBeenCalledWith('THROUGH', 'image-node');
    expect(view.getByTitle('自动整理节点')).toBeDisabled();
    expect(container.querySelector('.palette-slot')).not.toHaveAttribute('inert');
    expect([...container.querySelectorAll<HTMLButtonElement>('.palette-item')].every((button) => button.disabled)).toBe(true);
    expect(container.querySelector('.canvas-side-content:not([hidden])')).not.toHaveAttribute('inert');
    await waitFor(() => expect(container.querySelector('.inspector-scroll > .inspector-fields')).toBeDisabled());
    const inspectorRunButton = view.getByRole('button', { name: '运行此节点' });
    expect(inspectorRunButton).toBeEnabled();
    fireEvent.click(inspectorRunButton);
    expect(onRun).toHaveBeenLastCalledWith('NODE', 'image-node');

    fireEvent.keyDown(window, { key: 'Delete' });
    fireEvent.click(view.getByRole('button', { name: '适应画布' }));
    expect(onGraphChange).not.toHaveBeenCalled();
  });

  it('allows confirming regeneration of an existing image result in read-only mode', async () => {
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
    // 画布卡片上的同名按钮走“运行到此”，这里点右侧面板的单节点运行按钮。
    await waitFor(() => expect(container.querySelector('.inspector-run-button')).not.toBeNull());
    fireEvent.click(container.querySelector('.inspector-run-button')!);
    const dialog = await screen.findByRole('dialog', { name: '重新运行“分镜图”？' });
    expect(dialog).toBeVisible();

    fireEvent.click(within(dialog).getByRole('button', { name: '覆盖并运行' }));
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
