import type { AssetBibleV1, ShotPlanV1 } from '@uvb/contracts';

export interface SceneLookIssue { code: string; message: string; targetPath: string; }
export interface BoundCharacterLook {
  character: AssetBibleV1['characters'][number];
  costume: AssetBibleV1['costumes'][number];
}

export function usesSceneLooks(bible: AssetBibleV1): boolean {
  return bible.sceneInstances !== undefined || bible.costumes.some(look => look.designMode !== undefined || look.sceneInstanceIds !== undefined);
}

/** These checks apply to newly authored scene looks, never rewrite legacy data. */
export function sceneLookBibleIssues(bible: AssetBibleV1): SceneLookIssue[] {
  if (!usesSceneLooks(bible)) return [];
  const issues: SceneLookIssue[] = [];
  const add = (code: string, message: string, targetPath: string) => issues.push({ code, message, targetPath });
  const scenes = bible.sceneInstances ?? [];
  if (!scenes.length) add('PRODUCTION_SCENE_INSTANCES_REQUIRED', '场景造型必须定义明确场次，区分同一地点的不同时期与活动', 'content.sceneInstances');
  for (const [index, scene] of scenes.entries()) {
    if (!bible.locations.some(location => location.sceneLocationId === scene.locationId)) add('PRODUCTION_SCENE_LOCATION_MISSING', `场次 ${scene.name} 的地点不存在`, `content.sceneInstances[${index}].locationId`);
  }
  for (const [index, look] of bible.costumes.entries()) {
    const path = `content.costumes[${index}]`;
    if (!look.designMode) add('PRODUCTION_LOOK_DESIGN_MODE_REQUIRED', `造型 ${look.name ?? look.id} 必须明确按场次设计，或说明用户要求保留原穿搭`, `${path}.designMode`);
    if (!look.sceneInstanceIds?.length) add('PRODUCTION_LOOK_SCENES_REQUIRED', `造型 ${look.name ?? look.id} 缺少适用场次`, `${path}.sceneInstanceIds`);
    for (const [sceneIndex, sceneId] of (look.sceneInstanceIds ?? []).entries()) {
      const scene = scenes.find(candidate => candidate.id === sceneId);
      if (!scene) add('PRODUCTION_LOOK_SCENE_MISSING', `造型 ${look.name ?? look.id} 引用了不存在的场次 ${sceneId}`, `${path}.sceneInstanceIds[${sceneIndex}]`);
      else if (!look.sceneIds.includes(scene.locationId)) add('PRODUCTION_LOOK_LOCATION_MISMATCH', `造型 ${look.name ?? look.id} 的适用地点未包含场次 ${scene.name}`, `${path}.sceneIds`);
    }
    const character = bible.characters.find(candidate => candidate.id === look.characterId);
    const sameIdentitySource = character && look.source.sourceKind === character.identitySource.sourceKind && look.source.sourceId === character.identitySource.sourceId;
    if (look.designMode === 'preserve-source' && !look.retentionReason?.trim()) add('PRODUCTION_LOOK_RETENTION_REASON_REQUIRED', `保留造型 ${look.name ?? look.id} 必须记录用户明确要求，不能仅因已有身份图就复用穿搭`, `${path}.retentionReason`);
    if (!look.turnaroundRequired && (look.source.sourceKind === 'GENERATED_ANCHOR' || !look.source.sourceId)) add('PRODUCTION_LOOK_REFERENCE_REQUIRED', `造型 ${look.name ?? look.id} 必须生成三视图，或绑定已存在的同套造型参考`, `${path}.source`);
    if (look.designMode === 'scene-designed' && sameIdentitySource && !look.turnaroundRequired) add('PRODUCTION_LOOK_IDENTITY_ONLY', `造型 ${look.name ?? look.id} 只绑定了演员身份原图；请先设计并生成场次造型三视图`, `${path}.source`);
  }
  return issues;
}

/** Resolve one explicit look for every visible character, including story shots. */
export function resolveSceneLooks(bible: AssetBibleV1, shot: ShotPlanV1): { looks: BoundCharacterLook[]; issues: SceneLookIssue[] } {
  if (!usesSceneLooks(bible) && shot.characterLooks === undefined && shot.sceneInstanceId === undefined) return { looks: [], issues: [] };
  const issues: SceneLookIssue[] = [];
  const looks: BoundCharacterLook[] = [];
  const add = (code: string, message: string, targetPath: string) => issues.push({ code, message, targetPath });
  const scene = bible.sceneInstances?.find(candidate => candidate.id === shot.sceneInstanceId);
  if (!scene) add('PRODUCTION_SHOT_SCENE_REQUIRED', `镜头 ${shot.shotId} 必须绑定 AssetBible 中的实际场次`, 'content.sceneInstanceId');
  else if (scene.locationId !== shot.locationId) add('PRODUCTION_SHOT_SCENE_LOCATION_MISMATCH', `镜头 ${shot.shotId} 的场次与地点不一致`, 'content.sceneInstanceId');
  for (const characterId of new Set(shot.characterIds)) {
    const bindings = shot.characterLooks?.filter(binding => binding.characterId === characterId) ?? [];
    if (bindings.length !== 1) { add('PRODUCTION_SHOT_LOOK_REQUIRED', `镜头 ${shot.shotId} 的人物 ${characterId} 必须明确绑定一套造型`, 'content.characterLooks'); continue; }
    const bindingIndex = shot.characterLooks!.indexOf(bindings[0]!);
    const path = `content.characterLooks[${bindingIndex}].costumeId`;
    const costume = bible.costumes.find(look => look.id === bindings[0]!.costumeId);
    const character = bible.characters.find(candidate => candidate.id === characterId);
    if (!costume || costume.characterId !== characterId || !character) { add('PRODUCTION_SHOT_LOOK_CHARACTER_MISMATCH', `镜头 ${shot.shotId} 选择的造型不属于人物 ${characterId}`, path); continue; }
    if (!shot.sceneInstanceId || !costume.sceneInstanceIds?.includes(shot.sceneInstanceId)) add('PRODUCTION_SHOT_LOOK_SCENE_MISMATCH', `镜头 ${shot.shotId} 选择的造型 ${costume.name ?? costume.id} 不适用于本场次`, path);
    if (!shot.continuityKeys.includes(costume.continuityKey)) add('PRODUCTION_SHOT_LOOK_CONTINUITY_REQUIRED', `镜头 ${shot.shotId} 的连续性键必须包含所选造型 ${costume.name ?? costume.id}`, 'content.continuityKeys');
    const conflicts = bible.costumes.filter(look => look.characterId === characterId && look.id !== costume.id && shot.continuityKeys.includes(look.continuityKey));
    if (conflicts.length) add('PRODUCTION_SHOT_LOOK_CONFLICT', `镜头 ${shot.shotId} 同时引用了人物 ${characterId} 的其他造型`, 'content.continuityKeys');
    looks.push({ character, costume });
  }
  return { looks, issues };
}
