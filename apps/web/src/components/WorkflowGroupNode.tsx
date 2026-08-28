import { Folder } from 'lucide-react';
import { type NodeProps } from '@xyflow/react';
import { memo } from 'react';
import type { WorkflowGroupNode as WorkflowGroupNodeType } from '../types';
import InlineEdit from './ui/InlineEdit';
import NodeResizeHandles from './ui/NodeResizeHandles';

function WorkflowGroupNode({ id, data, selected }: NodeProps<WorkflowGroupNodeType>) {
  return (
    <section className={`flow-group ${selected ? 'selected' : ''} ${data.agentUpdated ? 'agent-updated' : ''}`}>
      <NodeResizeHandles
        nodeId={id}
        visible={selected && !data.interactionLocked}
        minWidth={240}
        minHeight={140}
        className="flow-group-resize-handle"
      />
      <header className="flow-group-title">
        <Folder size={14} />
        <InlineEdit value={data.name} label="分组名称" disabled={Boolean(data.interactionLocked)} onCommit={(name) => data.onRename?.(id, name)} />
        <span>{data.childCount}</span>
      </header>
    </section>
  );
}

export default memo(WorkflowGroupNode, (previous, next) => (
  previous.id === next.id
  && previous.data === next.data
  && previous.selected === next.selected
));
