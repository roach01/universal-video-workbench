import { serializeH3Sections, type ProductionArtifactV1, type ProductionRole, type ReviewReport } from '@uvb/contracts';
import { DomainError } from '../common/domain-error.js';
import { serializeImagePrompt } from './image-prompt.js';
import { parseSyncedLyrics } from '../agent-sessions/lyrics-lookup.js';

export const PRODUCTION_TASK_MAX_CHARS = 96_000;
export const PRODUCTION_SHOT_BATCH_SIZE = 6;
export interface AssignmentScope { shotIds: string[]; reviewArtifactIds: string[]; remainingShotIds: string[]; revisionArtifactIds?: string[]; promptTask?: 'REFERENCE_IMAGES' | 'VIDEO'; }

/** Omit only a byte-reproducible copy, never divergent legacy text or creative sections. */
export function specialistArtifactView(artifact: ProductionArtifactV1) {
  const view = { id: artifact.id, kind: artifact.kind, contentHash: artifact.contentHash, content: artifact.content };
  if (artifact.kind !== 'PROMPT_PACKAGE') return view;
  if (artifact.content.mediaType === 'IMAGE') {
    if (typeof artifact.content.authoredPrompt !== 'string' || artifact.content.authoredPrompt !== serializeImagePrompt(artifact.content)) return view;
    const { authoredPrompt: _derivedCopy, ...content } = artifact.content;
    return { ...view, content, derivedFields: { authoredPrompt: '精确还原：按序逐行“用途：purpose”“画面：scene”“主体：subjects”“细节：details”“构图：composition”“镜头：camera”“光线：lighting”“色彩：color”“约束：constraints以；连接并追加。”；换行符为\\n。各字段原文完整保留。' } };
  }
  if (!artifact.content.sections || typeof artifact.content.authoredPrompt !== 'string') return view;
  if (artifact.content.authoredPrompt !== serializeH3Sections(artifact.content.sections)) return view;
  const { authoredPrompt: _derivedCopy, ...content } = artifact.content;
  return { ...view, content, derivedFields: { authoredPrompt: 'Exact reconstruction: serializeH3Sections(content.sections). All six creative sections retained verbatim; only the identical display copy is omitted.' } };
}

/** Image authoring prose is context for a video author, not its output target.
 * Keep bindings explicit and let the scoped read tool retrieve the exact original.
 */
export function imageReferenceIndex(artifact: ProductionArtifactV1) {
  if (artifact.kind !== 'PROMPT_PACKAGE' || artifact.content.mediaType !== 'IMAGE') return specialistArtifactView(artifact);
  const image = artifact.content;
  return {
    id: artifact.id, kind: artifact.kind, status: artifact.status, contentHash: artifact.contentHash,
    content: { mediaType: image.mediaType, shotId: image.shotId, nodeStableKey: image.nodeStableKey,
      purpose: image.purpose, references: image.references, size: image.size, resolution: image.resolution,
      providerConfigId: image.providerConfigId, modelId: image.modelId },
    excerpt: { purpose: 'Image reference index only; visual appearance and generation prose are deferred, not absent or approved.',
      readMore: { tool: 'production_read_artifact', arguments: { artifactId: artifact.id }, instruction: 'Read the exact original before relying on its visual details, revising it, or declaring it reusable. Keep its stored status and hash; an index does not authorize reuse of an invalidated draft.' } },
  };
}

/** Bound expensive per-shot work while retaining the complete story and asset bible. */
export function selectAssignmentScope(role: Exclude<ProductionRole, 'DIRECTOR'>, artifacts: ProductionArtifactV1[], reviews: ReviewReport[], requested: { shotIds?: string[] | undefined; reviewArtifactIds?: string[] | undefined }): AssignmentScope | undefined {
  if (!['CINEMATOGRAPHER', 'PROMPT_AUTHOR', 'CRITIC'].includes(role)) {
    if (requested.shotIds?.length || requested.reviewArtifactIds?.length) throw new DomainError('PRODUCTION_SCOPE_INVALID', '全片角色不接受局部镜头范围');
    return undefined;
  }
  const edit = artifacts.find((artifact) => artifact.kind === 'EDIT_PLAN');
  const allShotIds = edit?.kind === 'EDIT_PLAN' ? edit.content.shots.map((shot) => shot.shotId) : [];
  if (requested.shotIds?.some((id) => !allShotIds.includes(id))) throw new DomainError('PRODUCTION_SCOPE_INVALID', '镜头范围包含 EditPlan 中不存在的 shotId');
  if (role === 'CRITIC') {
    if (requested.shotIds?.length) throw new DomainError('PRODUCTION_SCOPE_INVALID', 'Critic 请使用 reviewArtifactIds 指定实际版本');
    // Warnings need a Director disposition and changes need an author revision.
    // Re-running Critic on unchanged reviewed text cannot resolve either, and
    // used to consume the retry budget before reaching the actual repair.
    const ids = requested.reviewArtifactIds ?? artifacts.filter((artifact) => !reviews.some((review) => review.targetArtifactId === artifact.id && review.targetContentHash === artifact.contentHash)).slice(0, 6).map((artifact) => artifact.id);
    if (ids.some((id) => !artifacts.some((artifact) => artifact.id === id))) throw new DomainError('PRODUCTION_SCOPE_INVALID', '审核目标必须是当前已采纳版本');
    if (!ids.length) throw new DomainError('PRODUCTION_REVIEW_TARGET_REQUIRED', '没有待审核版本；重新审核时请明确指定 reviewArtifactIds');
    return { shotIds: [], reviewArtifactIds: ids, remainingShotIds: [] };
  }
  if (requested.reviewArtifactIds?.length) throw new DomainError('PRODUCTION_SCOPE_INVALID', '只有 Critic 可以指定审核 Artifact');
  const completed = new Set(artifacts.flatMap((artifact) => role === 'CINEMATOGRAPHER'
    ? artifact.kind === 'SHOT_PLAN' ? [artifact.content.shotId] : []
    : artifact.kind === 'PROMPT_PACKAGE' && artifact.content.mediaType === 'VIDEO' ? [artifact.content.shotId] : []));
  if (!requested.shotIds) {
    const unresolved = artifacts.filter(artifact => {
      if (role === 'CINEMATOGRAPHER' ? artifact.kind !== 'SHOT_PLAN' : artifact.kind !== 'PROMPT_PACKAGE') return false;
      if (!('shotId' in artifact.content) || !artifact.content.shotId) return false;
      const latest = [...reviews].reverse().find(review => review.targetArtifactId === artifact.id && review.targetContentHash === artifact.contentHash);
      return latest?.verdict === 'CHANGES_REQUIRED';
    });
    if (unresolved.length) throw new DomainError('PRODUCTION_REVISION_SCOPE_REQUIRED', `当前版本仍需修订：${unresolved.map(artifact => 'shotId' in artifact.content ? artifact.content.shotId : artifact.id).join('、')}。请显式指定 shotIds；省略范围会选择下一批未完成镜头，不能表达定向修订。`);
  }
  const remaining = allShotIds.filter((id) => !completed.has(id));
  // A single accepted ShotPlan does not establish the facts for the rest of a
  // batch. Dispatch only ready shots; explicit revisions must also have their
  // own accepted upstream instead of inviting the author to fill in gaps.
  const planned = new Set(artifacts.flatMap(artifact => artifact.kind === 'SHOT_PLAN' ? [artifact.content.shotId] : []));
  const ready = role === 'PROMPT_AUTHOR' ? remaining.filter(id => planned.has(id)) : remaining;
  if (role === 'PROMPT_AUTHOR' && requested.shotIds?.some(id => !planned.has(id))) {
    throw new DomainError('PRODUCTION_ASSIGNMENT_INPUT_REQUIRED', `这些镜头缺少已采纳的摄影稿：${requested.shotIds.filter(id => !planned.has(id)).join('、')}。先完成并采纳对应 ShotPlan，再编写提示词。`);
  }
  if (role === 'PROMPT_AUTHOR' && !requested.shotIds && remaining.length && !ready.length) {
    throw new DomainError('PRODUCTION_ASSIGNMENT_INPUT_REQUIRED', `待编写镜头尚无已采纳的摄影稿：${remaining.join('、')}。先完成并采纳对应 ShotPlan。`);
  }
  const shotIds = requested.shotIds ?? ready.slice(0, PRODUCTION_SHOT_BATCH_SIZE);
  if (new Set(shotIds).size !== shotIds.length) throw new DomainError('PRODUCTION_SCOPE_INVALID', '镜头范围不能重复');
  if (allShotIds.length && !shotIds.length) throw new DomainError('PRODUCTION_SCOPE_REQUIRED', '全部镜头已有产物；修订时请明确指定 shotIds');
  return { shotIds, reviewArtifactIds: [], remainingShotIds: remaining.filter((id) => !shotIds.includes(id)) };
}

export function scopeInputArtifacts(artifacts: ProductionArtifactV1[], scope?: AssignmentScope): ProductionArtifactV1[] {
  if (!scope) return artifacts;
  const selected = new Set(scope.shotIds);
  const reviewTargets = artifacts.filter((artifact) => scope.reviewArtifactIds.includes(artifact.id));
  for (const artifact of reviewTargets) if ('shotId' in artifact.content && artifact.content.shotId) selected.add(artifact.content.shotId);
  const boundary = adjacentShotIds(artifacts, selected);
  // Prompt reviews need their actual image producers, including shared packages.
  // A shot-only review does not consume downstream prompts or their H3 authoring guide.
  const requiredPrompts = new Set(artifacts.filter(artifact => artifact.kind === 'PROMPT_PACKAGE'
    && (scope.reviewArtifactIds.includes(artifact.id)
      || !scope.reviewArtifactIds.length && Boolean(artifact.content.shotId && selected.has(artifact.content.shotId)))).map(artifact => artifact.id));
  let added = true;
  while (added) {
    added = false;
    for (const artifact of artifacts) {
      if (artifact.kind !== 'PROMPT_PACKAGE' || !requiredPrompts.has(artifact.id)) continue;
      for (const reference of artifact.content.references ?? []) {
        if (reference.sourceKind !== 'CANVAS_NODE') continue;
        const producer = artifacts.find(candidate => candidate.kind === 'PROMPT_PACKAGE' && candidate.content.nodeStableKey === reference.sourceId);
        if (producer && !requiredPrompts.has(producer.id)) { requiredPrompts.add(producer.id); added = true; }
      }
    }
  }
  return artifacts.filter((artifact) => {
    if (scope.reviewArtifactIds.includes(artifact.id)) return true;
    if (artifact.kind === 'SHOT_PLAN') return selected.has(artifact.content.shotId) || boundary.has(artifact.content.shotId);
    if (artifact.kind === 'PROMPT_PACKAGE') return requiredPrompts.has(artifact.id);
    return true;
  });
}

/** The same target and image-dependency selection is used by dispatch and by
 * capacity advice. A split must not retain unrelated image/shot context.
 */
export function scopePromptAuthorInputs(artifacts: ProductionArtifactV1[], scope: AssignmentScope): ProductionArtifactV1[] {
  const inputs = scopeInputArtifacts(artifacts.filter(artifact => ['STORY', 'ASSET_BIBLE', 'EDIT_PLAN', 'SHOT_PLAN'].includes(artifact.kind)), scope);
  const continuityKeys = scopedContinuityKeys(inputs, scope.shotIds);
  const anchors = artifacts.filter(artifact => artifact.kind === 'PROMPT_PACKAGE' && artifact.content.mediaType === 'IMAGE' && artifact.content.shotId === null
    && [...continuityKeys].some(key => artifact.content.nodeStableKey.endsWith(`:${key}`)));
  // Include exact per-shot producers as well as shared continuity anchors.
  // Treating anchors alone as review targets used to drop a shot's existing
  // keyframe/prop dependency whenever any shared anchor was also present.
  const localPrompts = artifacts.filter(artifact => artifact.kind === 'PROMPT_PACKAGE' && artifact.content.shotId && scope.shotIds.includes(artifact.content.shotId));
  const dependencies = scopeInputArtifacts(artifacts, { ...scope, reviewArtifactIds: [...new Set([...scope.reviewArtifactIds, ...anchors.map(artifact => artifact.id), ...localPrompts.map(artifact => artifact.id)])] });
  inputs.push(...dependencies.filter(artifact => artifact.kind === 'PROMPT_PACKAGE' && artifact.content.mediaType === 'IMAGE' && !inputs.some(input => input.id === artifact.id)));
  return inputs;
}

/** Explicit scene/look bindings are authoritative even when a legacy or
 * partially repaired continuityKeys array omits the corresponding record. */
export function scopedContinuityKeys(artifacts: ProductionArtifactV1[], shotIds: string[]): Set<string> {
  const shots = artifacts.filter((artifact): artifact is Extract<ProductionArtifactV1, { kind: 'SHOT_PLAN' }> => artifact.kind === 'SHOT_PLAN' && shotIds.includes(artifact.content.shotId));
  const keys = new Set(shots.flatMap(artifact => artifact.content.continuityKeys ?? []));
  if (!shots.length) return keys;
  const costumeIds = new Set(shots.flatMap(artifact => artifact.content.characterLooks?.map(look => look.costumeId) ?? []));
  const sceneIds = new Set(shots.flatMap(artifact => artifact.content.sceneInstanceId ? [artifact.content.sceneInstanceId] : []));
  const locationIds = new Set(shots.map(artifact => artifact.content.locationId));
  for (const artifact of artifacts) {
    if (artifact.kind !== 'ASSET_BIBLE') continue;
    for (const scene of artifact.content.sceneInstances ?? []) if (sceneIds.has(scene.id)) locationIds.add(scene.locationId);
    for (const costume of artifact.content.costumes ?? []) if (costumeIds.has(costume.id) || costume.sceneInstanceIds?.some(id => sceneIds.has(id))) keys.add(costume.continuityKey);
    for (const location of artifact.content.locations ?? []) if (locationIds.has(location.id) || locationIds.has(location.sceneLocationId)) keys.add(location.continuityKey);
  }
  return keys;
}

/** Use edit order, not shot ID arithmetic, to retain both sides of each cut. */
export function adjacentShotIds(artifacts: ProductionArtifactV1[], selected: Set<string>): Set<string> {
  const result = new Set<string>();
  const edit = artifacts.find((artifact) => artifact.kind === 'EDIT_PLAN');
  if (edit?.kind !== 'EDIT_PLAN') return result;
  for (const [index, shot] of edit.content.shots.entries()) {
    if (!selected.has(shot.shotId)) continue;
    for (const neighbor of edit.content.shots.slice(Math.max(0, index - 1), index + 2)) {
      if (!selected.has(neighbor.shotId)) result.add(neighbor.shotId);
    }
  }
  return result;
}

/** Keep exact local asset records, with an explicit index for on-demand global detail. */
function localBibleView(artifact: Extract<ProductionArtifactV1, { kind: 'ASSET_BIBLE' }>, artifacts: ProductionArtifactV1[], selected: Set<string>) {
  const bible = artifact.content;
  const graph = bible.continuityGraph.filter(shot => selected.has(shot.shotId));
  // Incomplete legacy mappings cannot establish a safe local slice.
  if (!selected.size || [...selected].some(id => !graph.some(shot => shot.shotId === id))) return undefined;
  const keys = scopedContinuityKeys(artifacts, [...selected]);
  for (const shot of graph) for (const key of shot.continuityKeys) keys.add(key);
  for (const a of artifacts) if (a.kind === 'PROMPT_PACKAGE') for (const ref of a.content.references ?? []) if (ref.continuityKey) keys.add(ref.continuityKey);
  const categories = ['costumes', 'locations', 'props'] as const;
  const deferred = categories.flatMap(category => (bible[category] ?? []).filter(record => !keys.has(record.continuityKey)).map(record => ({
    category, id: record.id, continuityKey: record.continuityKey,
    ...('name' in record ? { name: record.name } : { characterId: record.characterId }),
  })));
  return {
    content: { ...bible, continuityGraph: graph,
      costumes: bible.costumes?.filter(record => keys.has(record.continuityKey)),
      locations: bible.locations?.filter(record => keys.has(record.continuityKey)),
      props: bible.props?.filter(record => keys.has(record.continuityKey)),
    },
    deferred,
  };
}

/** A leaf gets the full story, exact local definitions and both sides of each cut. */
export function specialistArtifactViews(role: ProductionRole, artifacts: ProductionArtifactV1[], scope?: AssignmentScope, revisionSources: ProductionArtifactV1[] = []) {
  const targets = artifacts.filter((artifact) => scope?.reviewArtifactIds.includes(artifact.id));
  const localReview = role === 'CRITIC' && targets.length > 0 && targets.every((artifact) => (
    artifact.kind === 'SHOT_PLAN' || artifact.kind === 'PROMPT_PACKAGE'
  ));
  const targetShotIds = localReview ? targets.flatMap((artifact) => 'shotId' in artifact.content && artifact.content.shotId ? [artifact.content.shotId] : []) : scope?.shotIds ?? [];
  const local = localReview || Boolean(scope?.shotIds.length && ['CINEMATOGRAPHER', 'PROMPT_AUTHOR'].includes(role));
  const selected = new Set(targetShotIds);
  const edit = artifacts.find((artifact) => artifact.kind === 'EDIT_PLAN');
  if (local && edit?.kind === 'EDIT_PLAN') {
    for (const [index, shot] of edit.content.shots.entries()) {
      if (!targetShotIds.includes(shot.shotId)) continue;
      for (const neighbor of edit.content.shots.slice(Math.max(0, index - 1), index + 2)) selected.add(neighbor.shotId);
    }
  }
  return artifacts.map((artifact) => {
    const view = specialistArtifactView(artifact);
    if (!local) return view;
    const excerpt = { shotIds: [...selected], contentHashAppliesTo: 'full stored artifact', globalFactsRetained: true };
    if (artifact.kind === 'EDIT_PLAN') return { ...view, excerpt, content: { ...artifact.content, shots: artifact.content.shots.filter((shot) => selected.has(shot.shotId)) } };
    if (artifact.kind === 'ASSET_BIBLE') {
      const localBible = localBibleView(artifact, [...artifacts, ...revisionSources], selected);
      if (!localBible) return { ...view, excerpt, content: { ...artifact.content, continuityGraph: artifact.content.continuityGraph.filter((shot) => selected.has(shot.shotId)) } };
      return { ...view, content: localBible.content, excerpt: { ...excerpt,
        globalFactsRetained: localBible.deferred.length === 0,
        purpose: 'Full character identities and reference assignments; exact asset definitions for target and adjacent cuts. Other records are indexed, not assumed absent.',
        deferredRecords: localBible.deferred,
        readMore: { tool: 'production_read_artifact', arguments: { artifactId: artifact.id }, instruction: 'Read the full original before relying on any deferred record or checking its cross-scene state. Never invent omitted detail.' },
      } };
    }
    if (artifact.kind === 'SHOT_PLAN' && !targetShotIds.includes(artifact.content.shotId)) {
      const shot = artifact.content;
      return { ...view, excerpt: { ...excerpt, purpose: 'adjacent cut evidence; target artifacts remain complete' }, content: {
        shotId: shot.shotId, order: shot.order, editRange: shot.editRange, sourceRange: shot.sourceRange,
        sceneInstanceId: shot.sceneInstanceId, characterLooks: shot.characterLooks, locationId: shot.locationId, characterIds: shot.characterIds,
        generationDurationMs: shot.generationDurationMs, narrativePurpose: shot.narrativePurpose,
        generationTiming: shot.generationTiming, camera: shot.camera, startState: shot.startState, endState: shot.endState, mv: shot.mv,
      } };
    }
    return view;
  });
}

/** Compact measured samples without converting them into semantic music claims. */
export function specialistMusicEvidence(evidence: unknown, artifacts: ProductionArtifactV1[], scope?: AssignmentScope): unknown {
  if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence)) return evidence;
  let wrapper = evidence as Record<string, unknown>;
  const lyrics = wrapper.lyrics as Record<string, unknown> | null | undefined;
  if (lyrics && typeof lyrics === 'object' && !Array.isArray(lyrics) && typeof lyrics.lrc === 'string') {
    const match = lyrics.match as Record<string, unknown> | undefined;
    const durationSeconds = typeof match?.durationSeconds === 'number' ? match.durationSeconds : undefined;
    const reconstructed = parseSyncedLyrics(lyrics.lrc, durationSeconds);
    // Raw LRC retains every lyric and timestamp. Omit only exact derived exports;
    // version match, ambiguity, provenance and divergent manual alignment stay intact.
    if (reconstructed.cues.length && JSON.stringify(lyrics.cues) === JSON.stringify(reconstructed.cues) && lyrics.srt === reconstructed.srt) {
      const { cues: _cues, srt: _srt, ...canonical } = lyrics;
      wrapper = { ...wrapper, lyrics: { ...canonical, derivedFields: {
        cuesAndSrt: { source: 'lrc', method: 'parseSyncedLyrics(lrc, durationSeconds)', durationSeconds: durationSeconds ?? null,
          note: 'Exact duplicate exports omitted. Raw lyrics and timing retained; candidate status does not establish master-audio alignment or verified beats.' },
      } } };
    }
  }
  const analysis = wrapper.audioAnalysis as Record<string, unknown> | undefined;
  if (analysis?.schemaVersion !== 'mv-audio-signal.v1' || !analysis.signal || typeof analysis.signal !== 'object') return wrapper;
  const signal = analysis.signal as Record<string, unknown>;
  const ids = new Set(scope?.shotIds ?? []);
  for (const artifact of artifacts) if (scope?.reviewArtifactIds.includes(artifact.id) && 'shotId' in artifact.content && artifact.content.shotId) ids.add(artifact.content.shotId);
  const edit = artifacts.find(artifact => artifact.kind === 'EDIT_PLAN');
  const ranges = edit?.kind === 'EDIT_PLAN' ? edit.content.shots.filter(shot => ids.has(shot.shotId)).map(shot => ({ startMs: Math.max(0, shot.range.startMs - 3000), endMs: shot.range.endMs + 3000 })) : [];
  const inRange = (start: number, end = start) => !ranges.length || ranges.some(range => start <= range.endMs && end >= range.startMs);
  const rows = (value: unknown) => Array.isArray(value) ? value as Array<Record<string, number>> : [];
  const envelope = rows(signal.envelope).filter(point => inRange(point.startMs!, point.endMs!));
  const attacks = rows(signal.attackCandidates).filter(point => inRange(point.timeMs!));
  const selectedAttacks = ranges.length ? attacks : [...attacks].sort((a, b) => b.riseDb! - a.riseDb!).slice(0, 40).sort((a, b) => a.timeMs! - b.timeMs!);
  return { ...wrapper, audioAnalysis: { ...analysis, excerpt: {
    method: 'lossless row encoding; local samples filtered to target edit ranges plus 3-second margins; global view keeps strongest 40 attacks',
    source: 'full persisted mv-audio-signal.v1 remains available through mv_music_analyze', ranges,
  }, signal: { ...signal,
    envelopeColumns: ['startMs', 'endMs', 'rmsDbFS'], envelope: envelope.map(point => [point.startMs, point.endMs, point.rmsDbFS]),
    attackColumns: ['timeMs', 'riseDb', 'rmsDbFS'], attackCandidates: selectedAttacks.map(point => [point.timeMs, point.riseDb, point.rmsDbFS]),
  } } };
}
