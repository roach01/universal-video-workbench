import { render, waitFor } from '@testing-library/react';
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
  it('updates an inserted mention when its upstream node is renamed', async () => {
    const value = {
      html: '<p><span data-type="mention" data-id="source-node" data-label="旧名称"></span></p>',
      template: '{{node:source-node}}',
      mentions: ['source-node'],
    };
    const { container, rerender } = render(<RichTextEditor value={value} fallback="" upstream={[upstreamNode('旧名称')]} onChange={vi.fn()} onHighlight={vi.fn()} />);

    await waitFor(() => expect(container.querySelector('.rich-mention')).toHaveTextContent('@旧名称'));
    expect(container.querySelector('.rich-mention')).toHaveStyle({ whiteSpace: 'nowrap' });
    rerender(<RichTextEditor value={value} fallback="" upstream={[upstreamNode('新名称')]} onChange={vi.fn()} onHighlight={vi.fn()} />);

    await waitFor(() => expect(container.querySelector('.rich-mention')).toHaveTextContent('@新名称'));
  });
});
