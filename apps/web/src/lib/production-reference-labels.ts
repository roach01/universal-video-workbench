import type { CanvasNode, ProductionArtifactV1 } from '@uvb/contracts';

const artifactKinds: Record<ProductionArtifactV1['kind'], string> = {
  STORY: '剧本', ASSET_BIBLE: '人物与场景设定', EDIT_PLAN: '剪辑节奏表', SHOT_PLAN: '镜头方案', PROMPT_PACKAGE: '生成提示词',
};

function referenceOutputIds(node: CanvasNode): string[] {
  if (node.selectedOutputAssetId) return [node.selectedOutputAssetId];
  if (node.type === 'asset.reference' && !node.config.videoFrame && node.config.assetIds.length) return node.config.assetIds;
  const output = node.resultSnapshot?.output;
  const outputIds = output && typeof output === 'object' && !Array.isArray(output) && 'assetIds' in output && Array.isArray(output.assetIds)
    ? output.assetIds.filter((id): id is string => typeof id === 'string' && Boolean(id.trim())) : [];
  const candidates = [...new Set([
    ...outputIds,
    ...(node.resultSnapshot?.artifacts.flatMap(artifact => artifact.assetId && ['IMAGE', 'AUDIO', 'VIDEO'].includes(artifact.kind) ? [artifact.assetId] : []) ?? []),
  ])];
  // Extracted frames can exist only in the snapshot. A single result is
  // unambiguous; multiple unselected generated candidates are not a binding.
  return candidates.length === 1 ? candidates : [];
}

export function productionCanvasReferences(nodes: CanvasNode[], artifacts: ProductionArtifactV1[]) {
  const names: Record<string, string> = {};
  const assetIds: Record<string, string[]> = {};
  for (const node of nodes) {
    const outputIds = referenceOutputIds(node);
    for (const key of [node.id, node.stableKey].filter((id): id is string => Boolean(id))) {
      names[key] = node.name;
      if (outputIds.length) assetIds[key] = [...new Set(outputIds)];
    }
  }
  for (const artifact of artifacts) {
    if (artifact.kind !== 'PROMPT_PACKAGE') continue;
    const stableKey = artifact.content.nodeStableKey;
    if (names[stableKey]) names[artifact.id] = names[stableKey];
    if (assetIds[stableKey]) assetIds[artifact.id] = assetIds[stableKey];
  }
  return { names, assetIds };
}

export function productionReferenceNames(artifacts: ProductionArtifactV1[]): Record<string, string> {
  const names: Record<string, string> = {};
  for (const artifact of [...artifacts].sort((a, b) => a.artifactVersion - b.artifactVersion)) {
    if (artifact.kind === 'SHOT_PLAN') {
      names[artifact.content.shotId] = `第 ${artifact.content.order} 镜`;
    } else if (artifact.kind === 'EDIT_PLAN') {
      artifact.content.shots.forEach((shot, index) => { names[shot.shotId] = `第 ${index + 1} 镜`; });
    } else if (artifact.kind === 'STORY') {
      artifact.content.characters.forEach(character => { names[character.id] = character.name; });
      artifact.content.beats.forEach((beat, index) => { names[beat.id] = `故事段落 ${index + 1}`; });
    } else if (artifact.kind === 'ASSET_BIBLE') {
      const bible = artifact.content;
      for (const entry of [...bible.characters, ...bible.locations, ...bible.props]) {
        names[entry.id] = entry.name;
        names[entry.continuityKey] = entry.name;
      }
      for (const location of bible.locations) if (location.sceneLocationId) names[location.sceneLocationId] = location.name;
      for (const scene of bible.sceneInstances ?? []) names[scene.id] = `${scene.name} · ${scene.periodLabel}`;
      for (const costume of bible.costumes) {
        const label = costume.name || `${names[costume.characterId] || '人物'}的服装${costume.eraLabel ? ` · ${costume.eraLabel}` : ''}`;
        names[costume.id] = label;
        names[costume.continuityKey] = label;
      }
    }
  }
  for (const artifact of artifacts) {
    const shotId = artifact.kind === 'SHOT_PLAN' || artifact.kind === 'PROMPT_PACKAGE' ? artifact.content.shotId : null;
    const name = artifact.kind === 'STORY' ? artifact.content.title
      : artifact.kind === 'PROMPT_PACKAGE' && artifact.content.mediaType === 'IMAGE' ? artifact.content.purpose
        : `${shotId ? `${names[shotId] || '分镜'} · ` : ''}${artifactKinds[artifact.kind]}`;
    names[artifact.id] = name;
    if (artifact.kind === 'PROMPT_PACKAGE') names[artifact.content.nodeStableKey] = name;
  }
  return names;
}

/** Replace exact reference tokens only, never ID substrings inside words or URLs. */
export function createReferenceTextFormatter(names: Record<string, string>): (value: string) => string {
  const ids = Object.keys(names).filter(id => id && names[id] && names[id] !== id).sort((a, b) => b.length - a.length);
  if (!ids.length) return value => value;
  const pattern = ids.map(id => id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  const token = new RegExp(`(?<![\\w/@.-])(${pattern})(?![\\w/@.-])`, 'gu');
  return value => value.replace(token, id => names[id] || id);
}

export function readableReferenceText(value: string, names: Record<string, string>): string {
  return createReferenceTextFormatter(names)(value);
}
