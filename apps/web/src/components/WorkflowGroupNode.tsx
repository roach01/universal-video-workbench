import { Folder } from 'lucide-react';
import type { NodeProps } from '@xyflow/react';
import type { WorkflowGroupNode as WorkflowGroupNodeType } from '../types';
import InlineEdit from './ui/InlineEdit';

export default function WorkflowGroupNode({ id, data, selected }: NodeProps<WorkflowGroupNodeType>) {
  return (
    <section className={`flow-group ${selected ? 'selected' : ''}`}>
      <header className="flow-group-title">
        <Folder size={14} />
        <InlineEdit value={data.name} label="分组名称" onCommit={(name) => data.onRename?.(id, name)} />
        <span>{data.childCount}</span>
      </header>
    </section>
  );
}
