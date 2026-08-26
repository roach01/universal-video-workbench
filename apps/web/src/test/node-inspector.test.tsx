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
        config: { prompt: '镜头缓慢推进', provider: 'comfyui', comfyUiConfigId: 'cfg-1', libtvModel: 'seedance-2.5' },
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
});
