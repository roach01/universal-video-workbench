import type { CanvasGraph } from '@uvb/contracts';
import { validateRunnableGraph } from '@uvb/contracts';

export function selectNodeIds(graph: CanvasGraph, mode: 'NODE' | 'THROUGH' | 'ALL' | 'BATCH', targetNodeId?: string): string[] {
  const validation = validateRunnableGraph(graph);
  if (!validation.valid) throw new Error(validation.errors.join('; '));
  const enabled = new Set(graph.nodes.filter((node) => !node.disabled).map((node) => node.id));
  if (mode === 'ALL' || mode === 'BATCH') {
    const blocked = new Set(graph.nodes.flatMap((node) => node.type === 'generate.video'
      && (node.config.provider === 'libtv' || (node.config.provider === 'comfyui' && (!node.config.comfyUiConfigId || node.config.comfyUiConfigId === 'unconfigured'))) ? [node.id] : []));
    const pending = [...blocked];
    while (pending.length) {
      const source = pending.shift()!;
      for (const edge of graph.edges.filter((item) => item.source === source)) {
        if (blocked.has(edge.target)) continue;
        blocked.add(edge.target);
        pending.push(edge.target);
      }
    }
    return validation.order.filter((id) => enabled.has(id) && !blocked.has(id));
  }
  if (!targetNodeId || !enabled.has(targetNodeId)) throw new Error('目标节点不存在或已停用');
  if (mode === 'NODE') {
    const selected = new Set([targetNodeId]);
    const includeStaticInputs = (target: string): void => {
      for (const edge of graph.edges.filter((item) => item.target === target)) {
        const source = graph.nodes.find((node) => node.id === edge.source);
        if (!source || source.disabled || !['input.text', 'asset.reference'].includes(source.type) || selected.has(source.id)) continue;
        selected.add(source.id);
        includeStaticInputs(source.id);
      }
    };
    includeStaticInputs(targetNodeId);
    return validation.order.filter((id) => selected.has(id));
  }

  const ancestors = new Set([targetNodeId]);
  const visit = (target: string): void => {
    for (const edge of graph.edges.filter((item) => item.target === target)) {
      if (!enabled.has(edge.source) || ancestors.has(edge.source)) continue;
      ancestors.add(edge.source);
      visit(edge.source);
    }
  };
  visit(targetNodeId);
  return validation.order.filter((id) => ancestors.has(id));
}

export function selectVideoInputNodeIds(
  graph: CanvasGraph,
  targetNodeId: string,
  renderedPrompt: string,
  hasMediaOutput: (nodeId: string) => boolean,
): string[] {
  const ancestorIds = new Set<string>();
  const visit = (targetId: string) => {
    for (const edge of graph.edges.filter((candidate) => candidate.target === targetId)) {
      if (ancestorIds.has(edge.source)) continue;
      ancestorIds.add(edge.source);
      visit(edge.source);
    }
  };
  visit(targetNodeId);
  const directNodeIds = graph.edges.filter((edge) => edge.target === targetNodeId).map((edge) => edge.source);
  const selectedNodeIds = new Set([
    ...[...renderedPrompt.matchAll(/\{\{node:([^{}]+)\}\}/g)].map((match) => match[1]!),
    ...directNodeIds,
  ]);
  const hasCompiledPromptInput = directNodeIds.some((sourceId) => {
    const source = graph.nodes.find((node) => node.id === sourceId);
    return source && ['optimize.prompt', 'generate.text', 'skill.prompt'].includes(source.type);
  });
  return graph.nodes.filter((source) => ancestorIds.has(source.id) && (
    selectedNodeIds.has(source.id)
    || (hasCompiledPromptInput && (source.type === 'asset.reference' || hasMediaOutput(source.id)))
  )).map((source) => source.id);
}
