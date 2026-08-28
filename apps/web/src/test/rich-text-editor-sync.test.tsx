import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import RichTextEditor from '../components/RichTextEditor';
import type { WorkflowNode } from '../types';

const upstreamNode = (name: string): WorkflowNode => ({
  id: 'source-node',
  type: 'workbench',
  position: { x: 0, y: 0 },
  data: {
    name,
    kind: 'MEDIA',
    glyph: 'REF',
    summary: name,
    nodeType: 'asset.reference',
    config: { assetIds: ['asset-1'] },
    output: { port: 'output', kind: 'image', file: `${name}.png` },
  },
});

describe('RichTextEditor mention labels', () => {
  it('allows Agent prompts to mention a canvas node before it has output', async () => {
    const node = upstreamNode('开场文本');
    delete node.data.output;
    const value = {
      html: '<p><span data-type="mention" data-id="source-node" data-label="开场文本"></span></p>',
      template: '{{node:source-node}}',
      mentions: ['source-node'],
    };
    const { container } = render(<RichTextEditor
      value={value}
      fallback=""
      upstream={[]}
      mentionCandidates={[node]}
      onChange={vi.fn()}
      onHighlight={vi.fn()}
    />);

    await waitFor(() => expect(container.querySelector('.rich-mention')).toHaveTextContent('@开场文本'));
    expect(container.querySelector('.rich-mention-shell')).not.toHaveClass('invalid');
  });

  it('updates an inserted mention when its upstream node is renamed', async () => {
    const value = {
      html: '<p><span data-type="mention" data-id="source-node" data-label="旧名称"></span></p>',
      template: '{{node:source-node}}',
      mentions: ['source-node'],
    };
    const { container, rerender } = render(<RichTextEditor value={value} fallback="" upstream={[upstreamNode('旧名称')]} onChange={vi.fn()} onHighlight={vi.fn()} />);

    await waitFor(() => expect(container.querySelector('.rich-mention')).toHaveTextContent('@旧名称'));
    expect(container.querySelector('.rich-mention')).toHaveClass('node-reference-token');
    expect(container.querySelector('.rich-mention')).toHaveStyle({ whiteSpace: 'nowrap' });
    rerender(<RichTextEditor value={value} fallback="" upstream={[upstreamNode('新名称')]} onChange={vi.fn()} onHighlight={vi.fn()} />);

    await waitFor(() => expect(container.querySelector('.rich-mention')).toHaveTextContent('@新名称'));
  });

  it('lets an invalid reference be replaced and reports the new connection source', async () => {
    const onChange = vi.fn();
    const onReplaceReference = vi.fn();
    const value = {
      html: '<p><span data-type="mention" data-id="deleted-node" data-label="已删除节点"></span></p>',
      template: '{{node:deleted-node}}',
      mentions: ['deleted-node'],
    };
    const replacement = upstreamNode('替换节点');
    const { container } = render(<RichTextEditor value={value} fallback="" upstream={[]} replacementCandidates={[replacement]} onChange={onChange} onHighlight={vi.fn()} onReplaceReference={onReplaceReference} />);

    const invalidMention = await screen.findByTitle('引用已失效，点击更换节点');
    expect(container.querySelector('.rich-mention-shell')).toHaveClass('invalid');
    fireEvent.click(invalidMention);
    fireEvent.pointerDown(screen.getByRole('menuitem', { name: /@替换节点/ }));

    expect(onReplaceReference).toHaveBeenCalledWith('deleted-node', 'source-node');
    await waitFor(() => expect(onChange).toHaveBeenCalledWith(expect.objectContaining({
      template: '{{node:source-node}}',
      mentions: ['source-node'],
    })));
  });

  it('restores a selected Skill token in text generation content', async () => {
    const value = {
      html: '<p><span data-type="skillMention" data-id="skill-version-1" data-label="分镜润色"></span> 写一个短片</p>',
      template: '写一个短片',
      mentions: [],
      skillVersionIds: ['skill-version-1'],
    };
    const { container } = render(<RichTextEditor
      value={value}
      fallback=""
      upstream={[]}
      skills={[{ id: 'skill-1', name: '分镜润色', description: '把输入整理成分镜', enabled: true, versions: [{ id: 'skill-version-1', version: '1.0.0' }] }]}
      enableSkills
      onChange={vi.fn()}
      onHighlight={vi.fn()}
    />);

    await waitFor(() => expect(container.querySelector('.rich-skill-mention')).toHaveTextContent('/分镜润色'));
  });
});
