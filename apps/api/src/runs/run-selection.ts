import type { CanvasGraph, CreateRunInput } from '@uvb/contracts';
import { validateRunnableGraph } from '@uvb/contracts';

// Freeze only the group's dependency closure, so unrelated drafts cannot block it
// during either API validation or worker execution.
export function selectGroupGraph(graph: CanvasGraph, targetGroupId?: string): CanvasGraph {
  if (!targetGroupId || !graph.groups?.some((group) => group.id === targetGroupId)) throw new Error('目标分组不存在');
  const enabled = new Set(graph.nodes.filter((node) => !node.disabled).map((node) => node.id));
  const selected = new Set(graph.nodes.filter((node) => node.groupId === targetGroupId && enabled.has(node.id)).map((node) => node.id));
  const pending = [...selected];
  for (let index = 0; index < pending.length; index += 1) {
    for (const edge of graph.edges.filter((edge) => edge.target === pending[index])) {
      if (!enabled.has(edge.source) || selected.has(edge.source)) continue;
      selected.add(edge.source);
      pending.push(edge.source);
    }
  }
  return {
    ...graph,
    nodes: graph.nodes.filter((node) => selected.has(node.id)),
    edges: graph.edges.filter((edge) => selected.has(edge.source) && selected.has(edge.target)),
  };
}

export function selectNodeIds(graph: CanvasGraph, mode: CreateRunInput['mode'], targetNodeId?: string, targetGroupId?: string): string[] {
  if (mode === 'GROUP') {
    const validation = validateRunnableGraph(selectGroupGraph(graph, targetGroupId));
    if (!validation.valid) throw new Error(validation.errors.join('; '));
    return validation.order;
  }
  const validation = validateRunnableGraph(graph);
  if (!validation.valid) throw new Error(validation.errors.join('; '));
  const enabled = new Set(graph.nodes.filter((node) => !node.disabled).map((node) => node.id));
  if (mode === 'ALL' || mode === 'BATCH') {
    const blocked = new Set(graph.nodes.flatMap((node) => node.type === 'generate.video'
      && (node.config.provider === 'comfyui' && (!node.config.comfyUiConfigId || node.config.comfyUiConfigId === 'unconfigured')) ? [node.id] : []));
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
    return source && ['generate.text', 'skill.prompt'].includes(source.type);
  });
  return graph.nodes.filter((source) => ancestorIds.has(source.id) && (
    selectedNodeIds.has(source.id)
    || (hasCompiledPromptInput && (source.type === 'asset.reference' || hasMediaOutput(source.id)))
  )).map((source) => source.id);
}
