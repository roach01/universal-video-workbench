import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { referencePreviewForNode, ReferencePreviewCard } from '../components/ui/ReferenceTooltip';
import type { ReferencePreview, WorkflowNode } from '../types';

describe('ReferencePreviewCard', () => {
  it('uses the authored template and the common node token for nested references', () => {
    const node = {
      id: 'input-node',
      type: 'workbench',
      position: { x: 0, y: 0 },
      data: {
        name: '原始需求', kind: 'INPUT', glyph: 'TXT', summary: 'input.text', nodeType: 'input.text',
        config: {
          text: '15秒视频，{{node:image-node}}一起打篮球',
          content: { html: '<p></p>', template: '15秒视频，{{node:image-node}}一起打篮球', mentions: ['image-node'] },
        },
        runtime: {
          id: 'input-run', nodeId: 'input-node', nodeType: 'input.text', status: 'SUCCEEDED', attempt: 1, provider: null,
          input: { text: '15秒视频，@白白1.png一起打篮球' }, output: { kind: 'text', text: '15秒视频，@白白1.png一起打篮球' },
          errorCategory: null, errorMessage: null, diagnostic: null, startedAt: null, finishedAt: null, updatedAt: '2026-08-26T00:00:00Z', artifacts: [],
        },
      },
    } as unknown as WorkflowNode;

    const preview = referencePreviewForNode(node, { 'image-node': '白白1.png' });
    render(<ReferencePreviewCard source={preview as ReferencePreview} />);

    expect(preview.text).toBe('15秒视频，{{node:image-node}}一起打篮球');
    expect(screen.getByText('@白白1.png')).toHaveClass('node-reference-token');
    expect(screen.getByLabelText('15秒视频，@白白1.png一起打篮球')).toBeInTheDocument();
  });
});
