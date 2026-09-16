import { Folder, Play, Ungroup } from 'lucide-react';
import type { WorkflowGroupNode } from '../types';

export default function GroupInspector({ group, readOnly = false, onRun, onUngroup }: {
  group: WorkflowGroupNode; readOnly?: boolean; onRun: () => void; onUngroup: () => void;
}) {
  return <aside className="node-inspector group-inspector">
    <header><div><span className="node-glyph"><Folder size={14} /></span><div><strong>{group.data.name}</strong><small>{group.data.childCount} 个节点</small></div></div></header>
    <div className="inspector-actions">
      <button type="button" className="button primary" disabled={readOnly || !group.data.childCount} title="按依赖顺序运行组内节点，复用已有结果；需要时包含组外上游" onClick={onRun}><Play size={14} />运行组</button>
      <button type="button" className="button secondary" disabled={readOnly} onClick={onUngroup}><Ungroup size={14} />解组</button>
    </div>
  </aside>;
}
