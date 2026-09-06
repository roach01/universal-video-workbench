import { hashProductionValue } from './production-hash.js';

export function productionNodeStableKey(namespace: string, semantic: string): string {
  return `production:${namespace}:${hashProductionValue({ namespace, semantic }).slice(0, 24)}`;
}

// Shared by validation and compilation: an earlier batch can be referenced
// without selecting its drafts again, but the corresponding node must exist.
export function productionReferenceStableKey(sourceId: string): string | undefined {
  if (sourceId.startsWith('asset:')) return productionNodeStableKey('anchor', sourceId);
  const shot = /^shot:(.+):(video|keyframe|camera-preview)$/u.exec(sourceId);
  if (!shot) return undefined;
  const namespace = shot[2] === 'camera-preview' ? 'camera-preview' : `shot-${shot[2]}`;
  return productionNodeStableKey(namespace, shot[1]!);
}
