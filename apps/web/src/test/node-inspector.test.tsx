import { fireEvent, render, screen } from '@testing-library/react';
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
});
