import { fireEvent, render, screen } from '@testing-library/react';
import { compileComfyUiWorkflowTemplate } from '@uvb/contracts';
import { describe, expect, it, vi } from 'vitest';
import NodeInspector from '../components/NodeInspector';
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

describe('NodeInspector', () => {
  it('edits the selected node name from the inspector and can remove a grouped node', () => {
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

    const nameInput = screen.getByLabelText('节点名称');
    fireEvent.change(nameInput, { target: { value: '新名称' } });
    fireEvent.blur(nameInput);
    expect(onChange).toHaveBeenCalledWith({ name: '新名称' });

    fireEvent.click(screen.getByRole('button', { name: '移出分组' }));
    expect(onRemoveFromGroup).toHaveBeenCalledOnce();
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
    render(<NodeInspector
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
    expect(screen.getByRole('button', { name: '运行此节点' })).toBeEnabled();
    expect(screen.getByText('图片 1 / 10')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: '视频画幅' })).toHaveTextContent('16:9 横屏');
    expect(screen.getByRole('combobox', { name: '视频分辨率' })).toHaveTextContent('864 × 480');
    expect(screen.getByRole('slider', { name: '视频时长' })).toHaveValue('5');
    expect(screen.getByText('5 秒')).toBeInTheDocument();
  });

  it('configures MiniMax H3 reference images as subjects by default', () => {
    const optimizerNode = {
      ...node,
      parentId: undefined,
      data: {
        ...node.data,
        name: 'H3 提示词优化',
        kind: 'PROMPT',
        glyph: 'OPT',
        nodeType: 'optimize.prompt',
        config: { targetModel: 'minimax-h3', model: 'deepseek-v4-flash', prompt: '生成 15 秒视频提示词', referenceRoles: {} },
        output: { port: 'output', kind: 'text', file: 'H3 提示词优化.txt' },
      },
    } as unknown as WorkflowNode;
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
      node={optimizerNode}
      upstream={[imageNode]}
      directUpstream={[imageNode]}
      referenceRoles={{ 'image-node': 'style' }}
      onChangeReferenceRole={vi.fn()}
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

    expect(screen.getByRole('combobox', { name: '目标视频模型' })).toHaveTextContent('MiniMax H3');
    expect(screen.getByRole('combobox', { name: '人物定妆.png 引用用途' })).toHaveTextContent('风格');
    expect(screen.getAllByRole('button', { name: '@人物定妆.png' })[0]).toHaveClass('node-reference-token', 'mention');
    expect(screen.getByText('用途保存在引用源通向当前节点的连线上；图片默认作为人物 / 主体参考')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: '运行此节点' }).at(-1)).toBeEnabled();
  });

  it('keeps LibTV configurable while clearly disabling execution', () => {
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

    expect(screen.getByRole('combobox', { name: 'LibTV 模型' })).toHaveTextContent('Wan 3.0');
    expect(screen.getByRole('button', { name: 'LibTV 暂不可运行' })).toBeDisabled();
    expect(screen.getByText('LibTV 当前仅保存节点配置，执行逻辑尚未开放。')).toBeInTheDocument();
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
        config: { model: 'deepseek-v4-flash', prompt: '优化提示词' },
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
