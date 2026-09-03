export interface UpstreamRunDependency {
  nodeId: string;
  nodeRunId: string;
}

export function readUpstreamRunDependencies(inputSnapshot: unknown): UpstreamRunDependency[] {
  if (!inputSnapshot || typeof inputSnapshot !== 'object' || Array.isArray(inputSnapshot)) return [];
  const value = (inputSnapshot as Record<string, unknown>).upstreamRunDependencies;
  if (!Array.isArray(value)) return [];
  const dependencies = new Map<string, UpstreamRunDependency>();
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const { nodeId, nodeRunId } = item as Record<string, unknown>;
    if (typeof nodeId !== 'string' || !nodeId || typeof nodeRunId !== 'string' || !nodeRunId) continue;
    dependencies.set(nodeId, { nodeId, nodeRunId });
  }
  return [...dependencies.values()];
}
