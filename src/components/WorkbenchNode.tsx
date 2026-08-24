import { Handle, Position, type NodeProps } from '@xyflow/react';
import type { WorkflowNode } from '../types';

export default function WorkbenchNode({ data, selected }: NodeProps<WorkflowNode>) {
  const sourceOnly = data.kind === 'INPUT' || data.kind === 'MEDIA';
  const targetOnly = data.kind === 'OUTPUT';
  return (
    <article className={`flow-card ${selected ? 'selected' : ''} ${data.highlighted ? 'reference-highlight' : ''} ${data.disabled ? 'disabled' : ''}`}>
      {!sourceOnly && <Handle type="target" position={Position.Left} />}
      <div className="flow-card-head">
        <span className="node-glyph">{data.glyph}</span>
        <span><strong>{data.name}</strong><small>{data.kind}</small></span>
        <span className="node-status">{data.status || '就绪'}</span>
      </div>
      <div className="flow-card-body"><span>{data.summary}</span><code>{data.output?.file}</code></div>
      {!targetOnly && <Handle type="source" position={Position.Right} />}
    </article>
  );
}
