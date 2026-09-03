import { productionVariablesSchema, resolveNodeProductionContext, sceneLocationsForContext, type ProductionCharacterProfile, type ProjectProductionContext, type SceneProductionContext } from '@uvb/contracts';
import { Folder, Ungroup } from 'lucide-react';
import type { WorkflowGroupNode } from '../types';
import ProductionVariablesEditor from './ProductionVariablesEditor';

interface GroupInspectorProps {
  group: WorkflowGroupNode | null;
  projectContext: ProjectProductionContext;
  sceneContext: SceneProductionContext;
  readOnly?: boolean;
  onChange: (productionContext: ReturnType<typeof productionVariablesSchema.parse>) => void;
  onUngroup: () => void;
}

export default function GroupInspector({ group, projectContext, sceneContext, readOnly = false, onChange, onUngroup }: GroupInspectorProps) {
  if (!group) return <aside className="node-inspector empty"><div className="empty-inspector-mark"><Folder size={22} /></div><strong>选择节点或组</strong><p>节点可直接配置；多个节点确实共享变量时再使用组。</p></aside>;
  const productionContext = productionVariablesSchema.parse(group.data.productionContext ?? {});
  const inherited = resolveNodeProductionContext({ project: projectContext, scene: sceneContext });
  const resolved = resolveNodeProductionContext({ project: projectContext, scene: sceneContext, group: productionContext });
  return <aside className="node-inspector group-inspector">
    <header><div><span className="node-glyph"><Folder size={14} /></span><div><strong>{group.data.name}</strong><small>{group.data.childCount} 个节点 · 共享变量</small></div></div></header>
    <div className="inspector-scroll" role="region" aria-label="组设置滚动区" tabIndex={0}>
      <fieldset className="inspector-fields" disabled={readOnly}>
        <ProductionVariablesEditor
          scope="group"
          value={productionContext}
          onChange={onChange}
          characters={projectContext.characters as ProductionCharacterProfile[]}
          locations={sceneLocationsForContext(sceneContext)}
          inheritedLocationId={inherited.effective.variables.locationId}
          inheritedCharacterIds={resolved.effective.variables.characterIds}
          sources={resolved.sources}
          readOnly={readOnly}
        />
      </fieldset>
    </div>
    <div className="inspector-actions"><button type="button" className="button secondary" disabled={readOnly} onClick={onUngroup}><Ungroup size={14} />解组</button></div>
  </aside>;
}
