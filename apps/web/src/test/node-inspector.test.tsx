import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render as rtlRender, screen, waitFor, within } from '@testing-library/react';
import { canvasNodeSchema, compileComfyUiWorkflowTemplate } from '@uvb/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import NodeInspector from '../components/NodeInspector';
import { toWorkflowNode } from '../components/WorkflowCanvas';
import type { WorkflowNode } from '../types';

const node = {
  id: 'node-1',
  type: 'workbench',
  parentId: 'group-1',
  position: { x: 20, y: 20 },
  data: {
    name: '旧名称',
    kind: 'INPUT',
    glyph: 'TXT',
    nodeType: 'input.text',
    config: { text: '节点正文' },
    summary: 'input.text',
    output: { port: 'output', kind: 'text', file: '旧名称.txt' },
  },
} as WorkflowNode;

const textProviderConfig = {
  id: 'text-config-1', name: 'DeepSeek', kind: 'deepseek' as const, baseUrl: 'https://api.deepseek.com', apiKeyHint: '••••1234',
  models: [{ id: 'deepseek-v4-flash', source: 'discovered' as const, supportsVision: false }], modelsFetchedAt: '2026-08-27T00:00:00Z',
  createdAt: '2026-08-27T00:00:00Z', updatedAt: '2026-08-27T00:00:00Z',
};

afterEach(cleanup);

describe('NodeInspector', () => {
  it('shows the single Ext model and version instead of legacy APIMart quality controls', () => {
    const image = toWorkflowNode(canvasNodeSchema.parse({ id: 'image', name: '图片', type: 'generate.image', position: { x: 0, y: 0 }, config: { prompt: 'portrait', imageProviderConfigId: 'apimart', imageModelId: 'gpt-image-2.5-sunburst', quality: 'high' } }), []);
    render(<MemoryRouter><NodeInspector node={image} upstream={[]} assets={[]} onChange={vi.fn()} onRun={vi.fn()}
      imageProviderConfigs={[{ id: 'apimart', name: 'APIMart', protocol: 'apimart-async', baseUrl: 'https://api.apimart.ai/v1', apiKeyHint: 'test', enabled: true, models: ['gpt-image-2.5-ext'] }]}
      onDuplicate={vi.fn()} onRemoveFromGroup={vi.fn()} onDelete={vi.fn()} onChooseAssets={vi.fn()} onHighlight={vi.fn()} onRenameAsset={vi.fn(async () => undefined)} /></MemoryRouter>);
    expect(screen.getByRole('combobox', { name: '生图模型' })).toHaveTextContent('gpt-image-2.5-ext');
    expect(screen.getByRole('combobox', { name: '图片版本' })).toHaveTextContent('Sunburst');
    expect(screen.queryByRole('combobox', { name: '图片质量' })).not.toBeInTheDocument();
    expect(screen.queryByText('当前不可用')).not.toBeInTheDocument();
  });
  it('blocks ambiguous generation and keeps human submission verification editable outside the Agent read-only fields', () => {
    const video = { ...node, data: { ...node.data, nodeType: 'generate.video', config: { provider: 'autodl', durationSeconds: 5 }, runtime: {
      id: 'node-run', runId: 'run', nodeId: node.id, nodeType: 'generate.video', status: 'NEEDS_REVIEW', attempt: 1, provider: 'autodl', providerTaskId: null,
      errorCategory: 'AMBIGUOUS_SUBMISSION', startedAt: null, finishedAt: null, artifacts: [],
    } } } as unknown as WorkflowNode;
    const onRun = vi.fn();
    render(<MemoryRouter><NodeInspector node={video} readOnly upstream={[]} assets={[]} onChange={vi.fn()} onRun={onRun}
      onDuplicate={vi.fn()} onRemoveFromGroup={vi.fn()} onDelete={vi.fn()} onChooseAssets={vi.fn()} onHighlight={vi.fn()} onRenameAsset={vi.fn(async () => undefined)} /></MemoryRouter>);
    const run = screen.getByRole('button', { name: /运行此节点：提交结果待确认/ });
    expect(run).toBeDisabled();
    fireEvent.click(run);
    expect(onRun).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: '放弃本次提交' })).toBeEnabled();
    fireEvent.click(screen.getByText('核对服务商记录'));
    expect(screen.getByRole('textbox', { name: '核对说明' })).toBeEnabled();
    expect(screen.getByRole('checkbox', { name: '我已核实，确认服务商未创建此次任务' })).toBeEnabled();
  });

  it.each(['PLANNED', 'AWAITING_PROMPT', 'NEEDS_REPAIR', 'AWAITING_REFERENCE'])('allows manual generation despite legacy production status %s', (status) => {
    const video = { ...node, parentId: undefined, data: { ...node.data, nodeType: 'generate.video', config: { provider: 'autodl', autoDlModel: 'minimax_h3_image_audio_to_video_v2_15s', durationSeconds: 5, resolution: '768p', aspectRatio: '16:9', productionReadiness: { status, missing: [] } } } } as unknown as WorkflowNode;
    const reference = { ...node, id: 'reference', data: { ...node.data, nodeType: 'generate.image', config: { prompt: 'portrait' }, output: { kind: 'image' } } } as unknown as WorkflowNode;
    const onRun = vi.fn();
    render(<MemoryRouter><NodeInspector node={video} upstream={[reference]} directUpstream={[reference]} assets={[]}
      autoDlConfig={{ id: 'autodl', enabled: true, apiTokenHint: 'configured', models: ['minimax_h3_image_audio_to_video_v2_15s'], createdAt: '', updatedAt: '' }}
      onChange={vi.fn()} onRun={onRun} onDuplicate={vi.fn()} onRemoveFromGroup={vi.fn()} onDelete={vi.fn()} onChooseAssets={vi.fn()} onHighlight={vi.fn()} onRenameAsset={vi.fn(async () => undefined)} /></MemoryRouter>);
    const button = screen.getByRole('button', { name: /^运行此节点/ });
    expect(button).toBeEnabled();
    fireEvent.click(button);
    expect(onRun).toHaveBeenCalledOnce();
  });
  it('offers the text-to-video workflow its own resolution tiers and no reference media', () => {
    const video = { ...node, parentId: undefined, data: { ...node.data, nodeType: 'generate.video', config: { prompt: '雨夜霓虹街头', provider: 'autodl', autoDlModel: 'minimax_h3_z0901', durationSeconds: 6 } } } as unknown as WorkflowNode;
    render(<MemoryRouter><NodeInspector node={video} upstream={[]} assets={[]}
      autoDlConfig={{ id: 'autodl', enabled: true, apiTokenHint: 'configured', models: ['minimax_h3_z0901'], createdAt: '', updatedAt: '' }}
      onChange={vi.fn()} onRun={vi.fn()} onDuplicate={vi.fn()} onRemoveFromGroup={vi.fn()} onDelete={vi.fn()} onChooseAssets={vi.fn()} onHighlight={vi.fn()} onRenameAsset={vi.fn(async () => undefined)} /></MemoryRouter>);
    expect(screen.getByRole('combobox', { name: 'AutoDL 模型' })).toHaveTextContent('H3 文生视频（高质量创意直出）');
    expect(screen.getByRole('combobox', { name: '视频画幅' })).toBeEnabled();
    expect(screen.getByRole('combobox', { name: '视频分辨率' })).toBeEnabled();
    expect(screen.getByText('图片 0 / 0')).toBeVisible();
    expect(screen.getByRole('button', { name: /^运行此节点/ })).toBeEnabled();
  });

  it('counts a deferred video frame as an image and gives it the provider Picture slot before generation', () => {
    const video = { ...node, parentId: undefined, data: { ...node.data, nodeType: 'generate.video', config: { provider: 'autodl', autoDlModel: 'minimax_h3_image_audio_to_video_v2_15s', durationSeconds: 7, resolution: '768p', aspectRatio: '16:9', mv: { takeId: 'S06', mode: 'performance' } }, output: { kind: 'video' } } } as unknown as WorkflowNode;
    const scene = { ...node, id: 'scene', data: { ...node.data, name: '未来工作室', nodeType: 'generate.image', config: {}, output: undefined } } as unknown as WorkflowNode;
    const frame = { ...node, id: 'frame', data: { ...node.data, name: '上镜尾帧', nodeType: 'asset.reference', config: { assetIds: [], videoFrame: { sourceNodeId: 'previous-video', selection: { position: 'last', timeMs: 6000 } } }, output: undefined } } as unknown as WorkflowNode;
    const { container } = render(<MemoryRouter><NodeInspector node={video} upstream={[scene, frame]} directUpstream={[scene, frame]} referenceRoles={{ scene: 'scene', frame: 'keyframe' }} assets={[]} onChange={vi.fn()} onRun={vi.fn()} onDuplicate={vi.fn()} onRemoveFromGroup={vi.fn()} onDelete={vi.fn()} onChooseAssets={vi.fn()} onHighlight={vi.fn()} onRenameAsset={vi.fn(async () => undefined)} /></MemoryRouter>);
    const rows = [...container.querySelectorAll('.video-optimizer-reference-roles .optimizer-reference-role')];
    expect(rows[0]?.textContent).toContain('<Picture 1>');
    expect(rows[1]?.textContent).toContain('<Picture 2>');
    expect(rows[1]?.textContent).not.toContain('<Video');
    expect(screen.getByRole('combobox', { name: '上镜尾帧 引用用途' })).toHaveTextContent('关键帧');
    expect(screen.getByRole('combobox', { name: '表演方式' })).toHaveTextContent('跟原曲对口型');
  });

  it.each([
    ['generate.image', false], ['generate.image', true],
    ['generate.video', false], ['generate.video', true],
  ])('browses %s results without adoption or review actions (readOnly: %s)', (nodeType, readOnly) => {
    const onChange = vi.fn();
    const candidate = { ...node, data: { ...node.data, nodeType, config: { prompt: 'test', provider: 'autodl', durationSeconds: 5 }, runtime: {
      status: 'SUCCEEDED', artifacts: [1, 2].map(index => ({ id: `artifact-${index}`, assetId: `asset-${index}`, kind: nodeType === 'generate.image' ? 'IMAGE' : 'VIDEO', name: `候选 ${index}` })),
    } } } as unknown as WorkflowNode;
    render(<MemoryRouter><NodeInspector readOnly={Boolean(readOnly)} node={candidate} upstream={[]} assets={[]} onChange={onChange} onRun={vi.fn()} onDuplicate={vi.fn()} onRemoveFromGroup={vi.fn()} onDelete={vi.fn()} onChooseAssets={vi.fn()} onHighlight={vi.fn()} onRenameAsset={vi.fn(async () => undefined)} /></MemoryRouter>);
    expect(screen.queryByText('采纳候选（下游只使用这一份）')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '初审通过' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '需调整' })).not.toBeInTheDocument();
    expect(screen.getByText('候选 1')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '下一个生成结果' }));
    expect(screen.getByText('候选 2')).toBeVisible();
    expect(onChange).not.toHaveBeenCalled();
    const coverButton = screen.getByRole('button', { name: '设为封面' });
    if (readOnly) expect(coverButton).toBeDisabled();
    else {
      fireEvent.click(coverButton);
      expect(onChange).toHaveBeenCalledWith({ coverAssetId: 'asset-2' });
      expect(candidate.data.runtime?.artifacts).toHaveLength(2);
    }
  });

  it('keeps a keyboard-scrollable body and groups large settings into collapsible sections', () => {
    render(<NodeInspector
      node={node}
      upstream={[]}
      assets={[]}
      onChange={vi.fn()}
      onRun={vi.fn()}
      onDuplicate={vi.fn()}
      onRemoveFromGroup={vi.fn()}
      onDelete={vi.fn()}
      onChooseAssets={vi.fn()}
      onHighlight={vi.fn()}
      onRenameAsset={vi.fn(async () => undefined)}
    />);

    const scrollRegion = screen.getByRole('region', { name: '节点设置滚动区' });
    expect(scrollRegion).toHaveAttribute('tabindex', '0');
    expect(scrollRegion.querySelector(':scope > fieldset.inspector-fields')).toBeInTheDocument();

    const baseSection = screen.getByText('基础配置').closest('details');
    const runtimeSection = screen.getByText('运行与产物').closest('details');
    expect(baseSection).toHaveAttribute('open');
    expect(runtimeSection).not.toHaveAttribute('open');

    expect(screen.queryByText('制作变量')).not.toBeInTheDocument();
    expect(screen.queryByText('编译预览')).not.toBeInTheDocument();
  });

  it('reads recognition from the selected library asset and clears the asset-level result', async () => {
    const referenceNode = {
      ...node,
      parentId: undefined,
      data: {
        ...node.data,
        name: '白白.png', kind: 'MEDIA', glyph: 'REF', nodeType: 'asset.reference',
        assets: ['asset-output'], config: { assetIds: ['asset-output'] },
      },
    } as unknown as WorkflowNode;
    const onClearAssetImageAnalysis = vi.fn(async () => undefined);

    render(<NodeInspector
      node={referenceNode}
      upstream={[]}
      assets={[{
        id: 'asset-output', kind: 'image', name: '白白.png', sourceType: 'UPLOAD', folderId: null, meta: 'image/png', mimeType: 'image/png', size: '42',
        imageAnalysis: { text: '黑发年轻男性，红色短袖。', updatedAt: '2026-08-31T00:00:00.000Z' },
      }]}
      onChange={vi.fn()}
      onRun={vi.fn()}
      onDuplicate={vi.fn()}
      onRemoveFromGroup={vi.fn()}
      onDelete={vi.fn()}
      onChooseAssets={vi.fn()}
      onHighlight={vi.fn()}
      onRenameAsset={vi.fn(async () => undefined)}
      onClearAssetImageAnalysis={onClearAssetImageAnalysis}
    />);

    expect(screen.getByText('黑发年轻男性，红色短袖。')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '删除识图结果' }));
    await waitFor(() => expect(onClearAssetImageAnalysis).toHaveBeenCalledWith('asset-output'));
  });

  it('shows Agent image recognition separately and lets the user delete it without changing the prompt', () => {
    const imageNode = {
      ...node,
      parentId: undefined,
      data: {
        ...node.data,
        name: '人物锚点', kind: 'IMAGE API', glyph: 'IMG', nodeType: 'generate.image',
        config: {
          prompt: '红衣少年三视图',
          imageAnalysis: { assetId: 'asset-output', text: '黑发年轻男性，红色短袖，包含正侧背三视图。' },
        },
      },
    } as unknown as WorkflowNode;
    const onChange = vi.fn();

    render(<NodeInspector
      node={imageNode}
      upstream={[]}
      assets={[]}
      onChange={onChange}
      onRun={vi.fn()}
      onDuplicate={vi.fn()}
      onRemoveFromGroup={vi.fn()}
      onDelete={vi.fn()}
      onChooseAssets={vi.fn()}
      onHighlight={vi.fn()}
      onRenameAsset={vi.fn(async () => undefined)}
    />);

    expect(screen.getByText('识图结果')).toBeInTheDocument();
    expect(screen.getByText('黑发年轻男性，红色短袖，包含正侧背三视图。')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '删除识图结果' }));
    expect(onChange).toHaveBeenCalledWith({
      config: expect.objectContaining({ prompt: '红衣少年三视图', imageAnalysis: undefined }),
    });
  });

  it('keeps renaming on the canvas title and can remove a grouped node', () => {
    const onChange = vi.fn();
    const onRemoveFromGroup = vi.fn();
    render(<NodeInspector
      node={node}
      upstream={[]}
      assets={[]}
      onChange={onChange}
      onRun={vi.fn()}
      onDuplicate={vi.fn()}
      onRemoveFromGroup={onRemoveFromGroup}
      onDelete={vi.fn()}
      onChooseAssets={vi.fn()}
      onHighlight={vi.fn()}
      onRenameAsset={vi.fn(async () => undefined)}
    />);

    expect(screen.getByLabelText('节点名称')).toHaveValue(node.data.name);

    fireEvent.click(screen.getByRole('button', { name: '移出分组' }));
    expect(onRemoveFromGroup).toHaveBeenCalledOnce();
    expect(screen.queryByRole('button', { name: /运行此节点/ })).not.toBeInTheDocument();
  });

  it('enables a ComfyUI video node only after selecting a saved configuration', () => {
    const workflow = {
      '1': { class_type: 'LoadImage', inputs: { image: 'template.png' } },
      '2': { class_type: 'ReferenceVideoModel', inputs: { 'ref_images.ref_image_0': ['1', 0] } },
      '3': { class_type: 'SaveVideo', inputs: { video: ['2', 0] } },
    };
    const videoNode = {
      ...node,
      parentId: undefined,
      data: {
        ...node.data,
        name: '视频生成',
        kind: 'VIDEO API',
        glyph: 'VID',
        nodeType: 'generate.video',
        config: { prompt: '镜头缓慢推进', provider: 'comfyui', comfyUiConfigId: 'cfg-1', libtvModel: 'seedance-2.5', durationSeconds: 5, aspectRatio: '16:9', resolution: '480p' },
        output: { port: 'output', kind: 'video', file: '视频生成.mp4' },
      },
    } as unknown as WorkflowNode;
    const { container } = render(<NodeInspector
      node={videoNode}
      upstream={[]}
      directUpstream={[{ ...node, id: 'image-1', data: { ...node.data, output: { port: 'output', kind: 'image', file: '参考图.png' } } } as WorkflowNode]}
      assets={[]}
      comfyUiConfigs={[{ id: 'cfg-1', name: '4090 工作站', serverUrl: 'http://127.0.0.1:8189', workflow, template: compileComfyUiWorkflowTemplate(workflow), createdAt: '2026-08-26T00:00:00Z', updatedAt: '2026-08-26T00:00:00Z' }]}
      onChange={vi.fn()}
      onRun={vi.fn()}
      onDuplicate={vi.fn()}
      onRemoveFromGroup={vi.fn()}
      onDelete={vi.fn()}
      onChooseAssets={vi.fn()}
      onHighlight={vi.fn()}
      onRenameAsset={vi.fn(async () => undefined)}
    />);

    expect(screen.getByRole('combobox', { name: '视频 Provider' })).toHaveTextContent('ComfyUI');
    expect(screen.getByRole('combobox', { name: 'ComfyUI 配置' })).toHaveTextContent('4090 工作站');
    const runButton = screen.getByRole('button', { name: '运行此节点' });
    expect(runButton).toBeEnabled();
    expect(runButton.closest('.panel-title')).toBeInTheDocument();
    expect(runButton.closest('.inspector-scroll')).toBeNull();
    expect(screen.getByRole('button', { name: '收起优化设置' })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('图片 1 / 10')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: '视频画幅' })).toHaveTextContent('16:9 横屏');
    expect(screen.getByRole('combobox', { name: '视频分辨率' })).toHaveTextContent('864 × 480');
    expect(screen.getByRole('combobox', { name: '视频生成数量' })).toHaveTextContent('单张 / 单条');
    expect(screen.getByRole('slider', { name: '视频时长' })).toHaveValue('5');
    expect(screen.getByText('5 秒')).toBeInTheDocument();
  });

  it('configures an AutoDL node with only the three supported H3 workflows', () => {
    const referenceNode = {
      ...node,
      id: 'reference',
      parentId: undefined,
      data: {
        ...node.data,
        name: '人物参考', kind: 'MEDIA', glyph: 'REF', nodeType: 'asset.reference',
        config: { assetIds: ['image-1'] }, output: { port: 'output', kind: 'image', file: '人物参考.png' },
      },
    } as unknown as WorkflowNode;
    const videoNode = {
      ...node,
      parentId: undefined,
      data: {
        ...node.data,
        name: 'AutoDL 视频', kind: 'VIDEO API', glyph: 'VID', nodeType: 'generate.video',
        config: {
          prompt: '{{node:reference}} 人物转身', provider: 'autodl', autoDlModel: 'minimax_h3_lightx2v_v5_15s',
          durationSeconds: 15, aspectRatio: '16:9', resolution: '768p', generationCount: 1,
        },
        output: { port: 'output', kind: 'video', file: 'AutoDL 视频.mp4' },
      },
    } as unknown as WorkflowNode;

    render(<NodeInspector
      node={videoNode}
      upstream={[referenceNode]}
      directUpstream={[referenceNode]}
      assets={[{ id: 'image-1', kind: 'image', name: '人物.png', sourceType: 'UPLOAD', folderId: null, meta: 'image/png', mimeType: 'image/png', size: '42' }]}
      autoDlConfig={{
        id: 'autodl-1', apiTokenHint: '••••1234', enabled: true,
        models: ['minimax_h3_image_audio_to_video_v2_15s', 'minimax_h3_lightx2v_v5_15s', 'minimax_h3_lightx2v_v5'],
        createdAt: '2026-09-02T00:00:00.000Z', updatedAt: '2026-09-02T00:00:00.000Z',
      }}
      onChange={vi.fn()}
      onRun={vi.fn()}
      onDuplicate={vi.fn()}
      onRemoveFromGroup={vi.fn()}
      onDelete={vi.fn()}
      onChooseAssets={vi.fn()}
      onHighlight={vi.fn()}
      onRenameAsset={vi.fn(async () => undefined)}
    />);

    expect(screen.getByRole('combobox', { name: '视频 Provider' })).toHaveTextContent('AutoDL');
    expect(screen.getByRole('combobox', { name: 'AutoDL 模型' })).toHaveTextContent('H3 多图生视频 15 秒');
    expect(screen.getByRole('combobox', { name: '视频分辨率' })).toHaveTextContent('1344 × 768');
    expect(screen.getByRole('slider', { name: '视频时长' })).toHaveAttribute('min', '5');
    expect(screen.getByText('图片 1 / 9')).toBeInTheDocument();
    expect(screen.getByText('音频 0 / 0')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '运行此节点' })).toBeEnabled();
  });

  it('explains MiniMax H3 reference overflow before the user can run the node', () => {
    const assetIds = Array.from({ length: 10 }, (_, index) => `image-${index + 1}`);
    const workflow = {
      '1': { class_type: 'LoadImage', inputs: { image: 'template.png' } },
      '2': { class_type: 'MiniMaxH3ReferenceToVideo', inputs: { 'ref_images.ref_image_0': ['1', 0] } },
    };
    const referenceNode = {
      ...node,
      id: 'references',
      parentId: undefined,
      data: {
        ...node.data,
        name: '参考图组', kind: 'MEDIA', glyph: 'REF', nodeType: 'asset.reference',
        config: { assetIds }, output: { port: 'output', kind: 'image', file: '参考图组' },
      },
    } as unknown as WorkflowNode;
    const videoNode = {
      ...node,
      parentId: undefined,
      data: {
        ...node.data,
        name: '视频生成', kind: 'VIDEO API', glyph: 'VID', nodeType: 'generate.video',
        config: { prompt: '{{node:references}}', provider: 'comfyui', comfyUiConfigId: 'cfg-1', durationSeconds: 5, aspectRatio: '16:9', resolution: '480p' },
        output: { port: 'output', kind: 'video', file: '视频生成.mp4' },
      },
    } as unknown as WorkflowNode;

    render(<NodeInspector
      node={videoNode}
      upstream={[referenceNode]}
      directUpstream={[referenceNode]}
      assets={assetIds.map((id, index) => ({ id, kind: 'image' as const, name: `参考图${index + 1}.png`, sourceType: 'UPLOAD' as const, folderId: null, meta: 'image/png', mimeType: 'image/png', size: '42' }))}
      comfyUiConfigs={[{ id: 'cfg-1', name: '工作站', serverUrl: 'http://127.0.0.1:8189', workflow, template: compileComfyUiWorkflowTemplate(workflow), createdAt: '2026-09-02T00:00:00Z', updatedAt: '2026-09-02T00:00:00Z' }]}
      onChange={vi.fn()}
      onRun={vi.fn()}
      onDuplicate={vi.fn()}
      onRemoveFromGroup={vi.fn()}
      onDelete={vi.fn()}
      onChooseAssets={vi.fn()}
      onHighlight={vi.fn()}
      onRenameAsset={vi.fn(async () => undefined)}
    />);

    expect(screen.getByText('图片 10 / 9')).toHaveClass('over-limit');
    expect(screen.getByRole('alert')).toHaveTextContent('无法运行：图片引用 10 个，当前工作流最多支持 9 个');
    expect(screen.getByRole('button', { name: '运行此节点：图片引用 10 个，当前工作流最多支持 9 个' })).toBeDisabled();
  });

  it('turns the active draw candidate into a single 1080p seed replay', () => {
    const workflow = { '1': { class_type: 'RandomNoise', inputs: { noise_seed: 42 } } };
    const videoNode = {
      ...node,
      parentId: undefined,
      data: {
        ...node.data,
        name: '视频抽卡', kind: 'VIDEO API', glyph: 'VID', nodeType: 'generate.video',
        config: {
          prompt: '人物推门进入', provider: 'comfyui', comfyUiConfigId: 'cfg-1', comfyUiMode: 'draw',
          durationSeconds: 5, aspectRatio: '16:9', resolution: '480p', generationCount: 4,
        },
        output: { port: 'output', kind: 'video', file: '视频抽卡.mp4' },
        runtime: {
          status: 'SUCCEEDED', input: null,
          artifacts: [{
            id: 'artifact-3', nodeRunId: 'node-run-1', assetId: 'candidate-3', kind: 'VIDEO', name: '视频抽卡-03.mp4', mimeType: 'video/mp4',
            textContent: null,
            jsonContent: { comfyUiGeneration: { provider: 'comfyui', mode: 'draw', drawIndex: 3, seeds: [{ nodeId: '1', inputName: 'noise_seed', value: 987654321 }] } },
            createdAt: '2026-09-01T10:00:00.000Z',
          }],
        },
      },
    } as unknown as WorkflowNode;
    const onChange = vi.fn();

    render(<NodeInspector
      node={videoNode}
      upstream={[]}
      assets={[]}
      comfyUiConfigs={[{ id: 'cfg-1', name: '工作站', serverUrl: 'http://127.0.0.1:8189', workflow, template: compileComfyUiWorkflowTemplate(workflow), createdAt: '2026-09-01T00:00:00Z', updatedAt: '2026-09-01T00:00:00Z' }]}
      onChange={onChange}
      onRun={vi.fn()}
      onDuplicate={vi.fn()}
      onRemoveFromGroup={vi.fn()}
      onDelete={vi.fn()}
      onChooseAssets={vi.fn()}
      onHighlight={vi.fn()}
      onRenameAsset={vi.fn(async () => undefined)}
    />);

    expect(screen.getByRole('combobox', { name: 'ComfyUI 生成模式' })).toHaveTextContent('抽卡模式');
    fireEvent.click(screen.getByRole('button', { name: '用这条高清复现' }));
    expect(onChange).toHaveBeenCalledWith({ config: expect.objectContaining({
      comfyUiMode: 'replay', replaySourceAssetId: 'candidate-3', resolution: '1080p', generationCount: 1,
    }) });
  });

  it('edits a retired prompt optimizer as ordinary text generation with its existing inputs', () => {
    const migratedNode = toWorkflowNode(canvasNodeSchema.parse({
      id: node.id, name: '提示词优化', type: 'optimize.prompt', position: node.position,
      config: { targetModel: 'minimax-h3', textProviderConfigId: 'text-config-1', textModelId: 'deepseek-v4-flash', prompt: '生成 15 秒视频提示词', referenceRoles: {} },
    }), []);
    const imageNode = {
      ...node,
      id: 'image-node',
      parentId: undefined,
      data: {
        ...node.data,
        name: '人物定妆.png',
        kind: 'MEDIA',
        glyph: 'REF',
        nodeType: 'asset.reference',
        config: { assetIds: ['asset-1'] },
        output: { port: 'output', kind: 'image', file: '人物定妆.png' },
      },
    } as unknown as WorkflowNode;

    render(<NodeInspector
      node={migratedNode}
      upstream={[imageNode]}
      directUpstream={[imageNode]}
      referenceRoles={{ 'image-node': 'style' }}
      onChangeReferenceRole={vi.fn()}
      assets={[]}
      textProviderConfigs={[textProviderConfig]}
      onChange={vi.fn()}
      onRun={vi.fn()}
      onDuplicate={vi.fn()}
      onRemoveFromGroup={vi.fn()}
      onDelete={vi.fn()}
      onChooseAssets={vi.fn()}
      onHighlight={vi.fn()}
      onRenameAsset={vi.fn(async () => undefined)}
    />);

    expect(migratedNode.data).toMatchObject({ name: '文字生成', nodeType: 'generate.text', config: { prompt: '生成 15 秒视频提示词' } });
    expect(screen.getByRole('combobox', { name: '生文服务' })).toHaveTextContent('DeepSeek');
    expect(screen.queryByRole('combobox', { name: '提示词规范' })).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: '人物定妆.png 引用用途' })).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: '@人物定妆.png' })[0]).toHaveClass('node-reference-token', 'mention');
    expect(screen.getAllByRole('button', { name: '运行此节点' }).at(-1)).toBeEnabled();
  });

  it('marks a deleted text-provider reference as pending reconfiguration', () => {
    const generatedNode = {
      ...node,
      parentId: undefined,
      data: {
        ...node.data,
        name: '文案生成', kind: 'TEXT API', glyph: 'LLM', nodeType: 'generate.text',
        config: { textProviderConfigId: 'deleted-config', textModelId: 'old-model', prompt: '扩写文案' },
      },
    } as unknown as WorkflowNode;

    render(<NodeInspector
      node={generatedNode}
      upstream={[]}
      assets={[]}
      textProviderConfigs={[]}
      onChange={vi.fn()}
      onRun={vi.fn()}
      onDuplicate={vi.fn()}
      onRemoveFromGroup={vi.fn()}
      onDelete={vi.fn()}
      onChooseAssets={vi.fn()}
      onHighlight={vi.fn()}
      onRenameAsset={vi.fn(async () => undefined)}
    />);

    expect(screen.getByRole('combobox', { name: '生文服务' })).toHaveTextContent('待重新配置');
    const runButton = screen.getByRole('button', { name: '运行此节点：请选择生文服务和模型' });
    expect(runButton).toBeDisabled();
    expect(runButton).toHaveTextContent('运行此节点');
    expect(runButton.parentElement).toHaveAttribute('title', '请选择生文服务和模型');
  });

  it('keeps the fixed header action disabled while the node is running', () => {
    const runningNode = {
      ...node,
      parentId: undefined,
      data: {
        ...node.data,
        name: '运行中的文案', kind: 'TEXT API', glyph: 'LLM', nodeType: 'generate.text',
        config: { textProviderConfigId: 'text-config-1', textModelId: 'deepseek-v4-flash', prompt: '扩写文案' },
        runtime: { status: 'RUNNING', artifacts: [] },
      },
    } as unknown as WorkflowNode;

    render(<NodeInspector
      node={runningNode}
      upstream={[]}
      assets={[]}
      textProviderConfigs={[textProviderConfig]}
      onChange={vi.fn()}
      onRun={vi.fn()}
      onDuplicate={vi.fn()}
      onRemoveFromGroup={vi.fn()}
      onDelete={vi.fn()}
      onChooseAssets={vi.fn()}
      onHighlight={vi.fn()}
      onRenameAsset={vi.fn(async () => undefined)}
    />);

    const runButton = screen.getByRole('button', { name: '运行中' });
    expect(runButton).toBeDisabled();
    expect(runButton.closest('.panel-title')).toBeInTheDocument();
    expect(runButton.parentElement).toHaveAttribute('title', '节点正在运行');
  });

  it('requests inline optimization, keeps the compact role row, and renders the node undo action', async () => {
    const workflow = { '1': { class_type: 'SaveVideo', inputs: {} } };
    const videoNode = {
      ...node,
      parentId: undefined,
      data: {
        ...node.data,
        name: '视频生成', kind: 'VIDEO API', glyph: 'VID', nodeType: 'generate.video',
        config: {
          prompt: '让人物奔跑',
          content: { html: '<p>让人物奔跑</p>', template: '让人物奔跑', mentions: [] },
          provider: 'comfyui', comfyUiConfigId: 'cfg-1', durationSeconds: 15, aspectRatio: '9:16', resolution: '1080p',
          promptOptimization: { targetModel: 'minimax-h3', textProviderConfigId: 'text-config-1', textModelId: 'deepseek-v4-flash' },
        },
        output: { port: 'output', kind: 'video', file: '视频生成.mp4' },
      },
    } as unknown as WorkflowNode;
    const reference = {
      ...node, id: 'image-node', parentId: undefined,
      data: { ...node.data, name: '全能参考', kind: 'MEDIA', glyph: 'REF', nodeType: 'asset.reference', config: { assetIds: ['asset-1'] }, output: { port: 'output', kind: 'image', file: '全能参考.png' } },
    } as unknown as WorkflowNode;
    const unusedAncestor = {
      ...reference, id: 'unused-image',
      data: { ...reference.data, name: '未被视频引用' },
    } as unknown as WorkflowNode;
    const onChange = vi.fn();
    const onOptimizeVideoPrompt = vi.fn().mockResolvedValue(undefined);
    const onUndoPromptOptimization = vi.fn();
    const { container } = render(<NodeInspector
      node={videoNode}
      upstream={[reference, unusedAncestor]}
      directUpstream={[reference]}
      assets={[]}
      comfyUiConfigs={[{ id: 'cfg-1', name: '工作站', serverUrl: 'http://127.0.0.1:8189', workflow, template: compileComfyUiWorkflowTemplate(workflow), createdAt: '2026-08-27T00:00:00Z', updatedAt: '2026-08-27T00:00:00Z' }]}
      textProviderConfigs={[textProviderConfig]}
      onOptimizeVideoPrompt={onOptimizeVideoPrompt}
      promptOptimizationState={{ pending: false, error: '', undo: { html: '<p>让人物奔跑</p>', template: '让人物奔跑', mentions: [] }, editorRevision: 1 }}
      onUndoPromptOptimization={onUndoPromptOptimization}
      onChangeReferenceRole={vi.fn()}
      onChange={onChange}
      onRun={vi.fn()}
      onDuplicate={vi.fn()}
      onRemoveFromGroup={vi.fn()}
      onDelete={vi.fn()}
      onChooseAssets={vi.fn()}
      onHighlight={vi.fn()}
      onRenameAsset={vi.fn(async () => undefined)}
    />);

    const roleRow = container.querySelector('.video-optimizer-reference-roles .optimizer-reference-role');
    expect(roleRow?.children).toHaveLength(3);
    expect(roleRow?.querySelector('.mention')).toHaveTextContent('@全能参考');
    expect(roleRow?.querySelector('.h3-reference-tags')).toHaveTextContent('<Picture 1>');
    expect(roleRow?.querySelector('.h3-reference-tags')).toHaveTextContent('<Subject 1>');
    expect(within(container.querySelector('.video-optimizer-reference-roles') as HTMLElement).queryByText('@未被视频引用')).not.toBeInTheDocument();
    expect(screen.getByText('先连接参考并用 @ 选择；H3 标签由引用用途和工作流输入顺序确定')).toBeInTheDocument();
    expect(screen.getByText('全能参考映射')).toBeInTheDocument();
    expect(screen.getByText('可将图片指定为首帧或尾帧，并在提示词中写明连续动作；Picture 编号按实际输入顺序')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('combobox', { name: '全能参考 引用用途' }));
    expect(screen.getByText('画面 / 构图')).toBeInTheDocument();
    expect(screen.getByRole('option', { name: '首帧' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: '尾帧' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('option', { name: '画面 / 构图' }));
    expect(screen.getByText('仅改写提示词，不改变视频模型')).toBeInTheDocument();
    expect(screen.getByText('MiniMax H3 · DeepSeek / deepseek-v4-flash')).toBeInTheDocument();
    expect(screen.getByText(/15 秒 · 9:16 · \d+ × \d+/)).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: '提示词规范' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '展开优化设置' }));
    expect(screen.getByRole('combobox', { name: '提示词规范' })).toHaveTextContent('MiniMax H3');
    expect(screen.getByRole('combobox', { name: '生文服务' })).toHaveTextContent('DeepSeek');
    expect(screen.getByRole('combobox', { name: '生文模型' })).toHaveTextContent('deepseek-v4-flash');
    fireEvent.click(screen.getByRole('button', { name: '收起优化设置' }));
    expect(screen.queryByRole('combobox', { name: '提示词规范' })).not.toBeInTheDocument();
    fireEvent.click(within(container).getByRole('button', { name: '优化提示词' }));
    await waitFor(() => expect(onOptimizeVideoPrompt).toHaveBeenCalledWith(expect.objectContaining({ nodeId: 'node-1', targetModel: 'minimax-h3', textProviderConfigId: 'text-config-1', textModelId: 'deepseek-v4-flash' })));
    expect(await screen.findByText('已优化')).toBeInTheDocument();
    expect(onChange).not.toHaveBeenCalled();

    fireEvent.click(within(container.querySelector('.optimization-success') as HTMLElement).getByRole('button', { name: '撤销' }));
    expect(onUndoPromptOptimization).toHaveBeenCalledOnce();
  });

  it('renders the node optimization error without changing its prompt', async () => {
    const workflow = { '1': { class_type: 'SaveVideo', inputs: {} } };
    const videoNode = {
      ...node,
      parentId: undefined,
      data: {
        ...node.data,
        name: '视频生成', kind: 'VIDEO API', glyph: 'VID', nodeType: 'generate.video',
        config: {
          prompt: '保留原始提示词',
          content: { html: '<p>保留原始提示词</p>', template: '保留原始提示词', mentions: [] },
          provider: 'comfyui', comfyUiConfigId: 'cfg-1',
          promptOptimization: { targetModel: 'minimax-h3', textProviderConfigId: 'text-config-1', textModelId: 'deepseek-v4-flash' },
        },
        output: { port: 'output', kind: 'video', file: '视频生成.mp4' },
      },
    } as unknown as WorkflowNode;
    const onChange = vi.fn();

    render(<NodeInspector
      node={videoNode}
      upstream={[]}
      assets={[]}
      comfyUiConfigs={[{ id: 'cfg-1', name: '工作站', serverUrl: 'http://127.0.0.1:8189', workflow, template: compileComfyUiWorkflowTemplate(workflow), createdAt: '2026-08-27T00:00:00Z', updatedAt: '2026-08-27T00:00:00Z' }]}
      textProviderConfigs={[textProviderConfig]}
      onOptimizeVideoPrompt={vi.fn().mockResolvedValue(undefined)}
      promptOptimizationState={{ pending: false, error: '优化服务暂不可用', undo: null, editorRevision: 0 }}
      onChange={onChange}
      onRun={vi.fn()}
      onDuplicate={vi.fn()}
      onRemoveFromGroup={vi.fn()}
      onDelete={vi.fn()}
      onChooseAssets={vi.fn()}
      onHighlight={vi.fn()}
      onRenameAsset={vi.fn(async () => undefined)}
    />);

    fireEvent.click(screen.getByRole('button', { name: '优化提示词' }));
    expect(await screen.findByText('优化服务暂不可用')).toBeInTheDocument();
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.queryByText('已优化')).not.toBeInTheDocument();
  });

  it('enables LibTV execution and migrates legacy model selection', () => {
    const videoNode = {
      ...node,
      parentId: undefined,
      data: {
        ...node.data,
        name: 'LibTV 视频',
        kind: 'VIDEO API',
        glyph: 'VID',
        nodeType: 'generate.video',
        config: { prompt: '镜头缓慢推进', provider: 'libtv', libtvModel: 'wan-3.0' },
        output: { port: 'output', kind: 'video', file: 'LibTV 视频.mp4' },
      },
    } as unknown as WorkflowNode;
    render(<NodeInspector
      node={videoNode}
      upstream={[]}
      assets={[]}
      onChange={vi.fn()}
      onRun={vi.fn()}
      onDuplicate={vi.fn()}
      onRemoveFromGroup={vi.fn()}
      onDelete={vi.fn()}
      onChooseAssets={vi.fn()}
      onHighlight={vi.fn()}
      onRenameAsset={vi.fn(async () => undefined)}
    />);

    expect(screen.getByRole('combobox', { name: '视频服务模型' })).toHaveTextContent('wanx3.0');
    expect(screen.getByRole('button', { name: '运行此节点' })).toBeEnabled();
    expect(screen.queryByText('LibTV 当前仅保存节点配置，执行逻辑尚未开放。')).not.toBeInTheDocument();
  });

  it('resolves artifact node tokens from the frozen run reference manifest', () => {
    const generatedNode = {
      ...node,
      parentId: undefined,
      data: {
        ...node.data,
        name: '优化后',
        kind: 'TEXT API',
        glyph: 'LLM',
        nodeType: 'generate.text',
        config: { textProviderConfigId: 'text-config-1', textModelId: 'deepseek-v4-flash', prompt: '优化提示词' },
        runtime: {
          id: 'node-run-1', nodeId: 'text-node', nodeType: 'generate.text', status: 'SUCCEEDED', attempt: 1, provider: 'deepseek',
          input: { references: [{ token: '{{node:image-node}}', nodeId: 'image-node', nodeName: '白白1.png', nodeType: 'asset.reference' }] },
          output: { kind: 'text', text: '使用 {{node:image-node}} <Subject 1>。' }, errorCategory: null, errorMessage: null, diagnostic: null,
          startedAt: '2026-08-26T00:00:00Z', finishedAt: '2026-08-26T00:00:01Z', updatedAt: '2026-08-26T00:00:01Z',
          artifacts: [{
            id: 'artifact-1', nodeRunId: 'node-run-1', assetId: null, kind: 'TEXT', name: '优化后.txt', mimeType: 'text/plain',
            textContent: '使用 {{node:image-node}} <Subject 1>。', jsonContent: null, createdAt: '2026-08-26T00:00:01Z',
          }],
        },
      },
    } as unknown as WorkflowNode;

    render(<NodeInspector
      node={generatedNode}
      upstream={[]}
      assets={[]}
      textProviderConfigs={[textProviderConfig]}
      onChange={vi.fn()}
      onRun={vi.fn()}
      onDuplicate={vi.fn()}
      onRemoveFromGroup={vi.fn()}
      onDelete={vi.fn()}
      onChooseAssets={vi.fn()}
      onHighlight={vi.fn()}
      onRenameAsset={vi.fn(async () => undefined)}
    />);

    expect(screen.getByText('@白白1.png')).toHaveClass('flow-reference-token');
    expect(screen.queryByText('@已删除节点')).not.toBeInTheDocument();
  });
});

function render(ui: Parameters<typeof rtlRender>[0]) { return rtlRender(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>); }
