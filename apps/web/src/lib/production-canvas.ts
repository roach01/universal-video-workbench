import type { Node } from '@xyflow/react';
import type { CanvasGraph, ProductionScriptSummary } from '@uvb/contracts';

export interface ProductionPlanningData extends Record<string, unknown> {
  title: string;
  summary: ProductionScriptSummary;
  onOpen?: () => void;
}
export type ProductionPlanningNode = Node<ProductionPlanningData, 'productionPlanning'>;
export const productionPlanningPrefix = 'production-planning:';

export function productionCanvasProjection(graph: CanvasGraph, summary?: ProductionScriptSummary): ProductionPlanningNode[] {
  if (!summary) return [];
  const groups = new Map((graph.groups ?? []).map(group => [group.id, group]));
  const position = (node: CanvasGraph['nodes'][number]) => ({
    x: node.position.x + (node.groupId ? groups.get(node.groupId)?.position.x ?? 0 : 0),
    y: node.position.y + (node.groupId ? groups.get(node.groupId)?.position.y ?? 0 : 0),
  });
  const overview = graph.nodes.find(node => node.stableKey?.startsWith('production:overview:'));
  const x = overview ? position(overview).x : graph.nodes.length ? Math.min(0, ...graph.nodes.map(node => position(node).x)) - 440 : 0;
  const y = overview ? position(overview).y : Math.min(0, ...graph.nodes.map(node => position(node).y));
  return [{
    id: `${productionPlanningPrefix}script`, type: 'productionPlanning', position: { x, y }, width: 340, height: 218,
    draggable: false, selectable: false, connectable: false, deletable: false, focusable: true,
    data: { title: 'MV 剧本', summary },
  }];
}
