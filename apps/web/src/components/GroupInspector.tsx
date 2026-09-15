import { Folder, Ungroup } from 'lucide-react';
import type { WorkflowGroupNode } from '../types';

export default function GroupInspector({ group, readOnly = false, onUngroup }: {
  group: WorkflowGroupNode; readOnly?: boolean; onUngroup: () => void;
}) {
  return <aside className="node-inspector group-inspector">
    <header><div><span className="node-glyph"><Folder size={14} /></span><div><strong>{group.data.name}</strong><small>{group.data.childCount} 个节点</small></div></div></header>
    <div className="inspector-actions"><button type="button" className="button secondary" disabled={readOnly} onClick={onUngroup}><Ungroup size={14} />解组</button></div>
  </aside>;
}
