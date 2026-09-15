import { Injectable } from '@nestjs/common';
import {
  AUTO_DL_MODEL_CAPABILITIES,
  applyNormalizedCanvasOperations,
  canonicalJsonStringify,
  canvasGraphSchema,
  canvasMutationPlanV1Schema,
  canvasNodeSchema,
  compileCanvasProductionContext,
  normalizeComfyUiReferenceRole,
  productionArtifactV1Schema,
  productionPlanV1Schema,
  productionPilotShotIdsSchema,
  productionProviderCapabilitySchema,
  projectProductionContextSchema,
  sceneProductionContextSchema,
  type CanvasEdge,
  type CanvasGraph,
  type CanvasMutationPlanV1,
  type CanvasNode,
  type CanvasOperation,
  type ProductionArtifactV1,
  type ProductionGateIssue,
  type ProductionPlanV1,
  type ProductionProviderCapability,
  type ProductionReferenceAssignment,
  type ProjectProductionContext,
  type PromptReferenceRole,
  type SceneProductionContext,
  type ShotPlanV1,
} from '@uvb/contracts';
import { hashProductionValue } from '../production-hash.js';
import { productionNodeStableKey as managedStableKey, productionReferenceStableKey } from '../production-reference.js';
import { serializeImagePrompt } from '../image-prompt.js';
import { assertMvEditSlotDurations, projectProductionVideoSlots } from '../production-video-projection.js';
import { preflightH3CanvasNode } from '../../mv/h3-preflight.js';
import { resolveSceneLooks, sceneLookBibleIssues, type BoundCharacterLook } from '../production-scene-looks.js';

export const PRODUCTION_COMPILER_VERSION = 'production-plan-compiler.v20';
const MANAGED_STABLE_KEY_PREFIX = 'production:';
const H3_TAG_PATTERN = /<(?:Subject|Picture|Video|Audio)\s+\d+>/giu;
const NODE_TOKEN_PATTERN = /\{\{node:[^{}]+\}\}/gu;

type ImageProductionRole = Extract<CanvasNode, { type: 'generate.image' }>['config']['productionRole'];
type VideoProductionRole = Extract<CanvasNode, { type: 'generate.video' }>['config']['productionRole'];
type ArtifactRef = { artifactId: string; contentHash: string };

interface AnchorDescriptor {
  semanticKey: string;
  label: string;
  role: Exclude<ImageProductionRole, undefined>;
  continuityKey: string;
  locationId?: string;
  characterIds?: string[];
  promptFallback: string;
  sourceReferences: ProductionReferenceAssignment[];
  artifactRefs: ArtifactRef[];
}

interface ResolvedReference {
  nodeId: string;
  logicalId?: string;
  role: PromptReferenceRole;
  description: string;
  mediaKind: 'image' | 'video' | 'audio' | 'context';
  frameAnchor?: 'first' | 'last';
  appearanceScope?: 'identity-only' | 'look';
}

interface DesiredEdge {
  source: string;
  target: string;
  referenceRole: PromptReferenceRole;
}

export interface ProductionCompilerInput {
  plan: ProductionPlanV1;
  graph: CanvasGraph;
  artifacts: ProductionArtifactV1[];
  capabilities: ProductionProviderCapability[];
  projectContext?: ProjectProductionContext;
  sceneContext?: SceneProductionContext;
  pilotShotIds?: string[];
  referenceOnly?: boolean;
}

export interface CompiledProductionPlan {
  mutation: CanvasMutationPlanV1;
  graph: CanvasGraph;
}

export class ProductionCompileError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly artifactId: string | null = null,
    readonly targetPath: string | null = null,
  ) {
    super(message);
    this.name = 'ProductionCompileError';
  }
}

function deterministicId(kind: 'node' | 'edge', stableKey: string, usedIds: Set<string>): string {
  for (let salt = 0; salt < 100; salt += 1) {
    const id = `prod_${kind === 'node' ? 'n' : 'e'}_${hashProductionValue({ stableKey, salt }).slice(0, 24)}`;
    if (!usedIds.has(id)) {
      usedIds.add(id);
      return id;
    }
  }
  throw new ProductionCompileError('PRODUCTION_ID_ALLOCATION_FAILED', `无法为 ${stableKey} 分配稳定 ID`);
}

function isManagedStableKey(stableKey: string | undefined): boolean {
  return stableKey?.startsWith(MANAGED_STABLE_KEY_PREFIX) === true;
}

function artifactRef(artifact: ProductionArtifactV1): ArtifactRef {
  return { artifactId: artifact.id, contentHash: artifact.contentHash };
}

function canonicalEqual(left: unknown, right: unknown): boolean {
  return canonicalJsonStringify(left) === canonicalJsonStringify(right);
}

function characterDisplayName(name: string): string {
  return name.replace(/^(?:(?:人物身份|人物锚点|人物参考)\s*[·:：-]\s*)+/u, '').trim() || name;
}

function isAssetSource(kind: string): boolean { return kind === 'USER_ASSET' || kind === 'PROJECT_ASSET'; }

function sourceReferenceKind(kind: 'USER_ASSET' | 'PROJECT_ASSET' | 'CANVAS_NODE'): 'ASSET' | 'CANVAS_NODE' {
  return kind === 'CANVAS_NODE' ? 'CANVAS_NODE' : 'ASSET';
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/gu, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]!);
}

function referenceTemplateHtml(template: string): string {
  const renderLine = (line: string) => {
    let cursor = 0;
    let html = '';
    for (const match of line.matchAll(/\{\{node:([^{}]+)\}\}/gu)) {
      html += escapeHtml(line.slice(cursor, match.index));
      const nodeId = match[1]!;
      html += `<span data-type="mention" data-id="${escapeHtml(nodeId)}"></span>`;
      cursor = (match.index ?? 0) + match[0].length;
    }
    return `${html}${escapeHtml(line.slice(cursor))}`;
  };
  return template.split('\n').map((line) => `<p>${renderLine(line)}</p>`).join('');
}

function stripCompilerBindings(value: string): string {
  return value
    .replace(NODE_TOKEN_PATTERN, '')
    .replace(H3_TAG_PATTERN, '')
    .replace(/[ \t]+\n/gu, '\n')
    .replace(/\n{3,}/gu, '\n\n')
    .trim();
}

function productionSource(plan: ProductionPlanV1, refs: ArtifactRef[]) {
  return {
    planId: plan.id,
    planHash: plan.planHash,
    compilerVersion: PRODUCTION_COMPILER_VERSION,
    artifactRefs: [...new Map(refs.map((ref) => [`${ref.artifactId}:${ref.contentHash}`, ref])).values()]
      .sort((left, right) => left.artifactId.localeCompare(right.artifactId)),
  };
}

function nodeMediaKind(node: CanvasNode, role: PromptReferenceRole): ResolvedReference['mediaKind'] {
  if (node.type === 'generate.image') return 'image';
  if (node.type === 'generate.video') return role === 'first-frame' ? 'image' : 'video';
  if (node.type === 'asset.reference') {
    if (role === 'audio') return 'audio';
    if (role === 'motion') return 'video';
    return 'image';
  }
  return 'context';
}

function toCanvasRole(role: ProductionReferenceAssignment['role']): PromptReferenceRole {
  return role;
}

function imagePromptText(
  artifact: Extract<ProductionArtifactV1, { kind: 'PROMPT_PACKAGE' }> | undefined,
  fallback: string,
  references: ResolvedReference[],
): string {
  // Exact display copies are redundant at the provider too. Keep distinct
  // legacy prose because it may contain creative facts absent from the fields.
  const authored = artifact?.content.mediaType === 'IMAGE'
    ? artifact.content.authoredPrompt === serializeImagePrompt(artifact.content)
      ? artifact.content.authoredPrompt
      : [
      artifact.content.purpose,
      `场景：${artifact.content.scene}`,
      `主体：${artifact.content.subjects}`,
      `细节：${artifact.content.details}`,
      `构图：${artifact.content.composition}`,
      `镜头：${artifact.content.camera}`,
      `光线：${artifact.content.lighting}`,
      `色彩：${artifact.content.color}`,
      `约束：${artifact.content.constraints.join('；')}`,
      artifact.content.authoredPrompt,
    ].filter(Boolean).join('\n')
    : fallback;
  const bindings = references.map((reference) => {
    const appearance = reference.appearanceScope === 'identity-only'
      ? '只保留演员脸部身份与体态，不继承原图服装、妆发、背景或版式；采用本场次指定的造型。'
      : reference.appearanceScope === 'look'
        ? '本场次选定造型：保持服装与妆发，多视图代表同一人物，不增加人数或复制三视图版式。' : '';
    return `参考 {{node:${reference.nodeId}}}：${reference.description || reference.role}；职责=${reference.role}。${appearance}`;
  });
  const aliases = new Map(references.flatMap(reference => [
    [reference.nodeId, reference.nodeId] as const,
    ...(reference.logicalId ? [[reference.logicalId, reference.nodeId] as const] : []),
  ]));
  const bind = (text: string) => text.replace(/\{\{ref:([^}]+)\}\}/gu, (_token, sourceId: string) => {
    const nodeId = aliases.get(sourceId);
    if (!nodeId) throw new ProductionCompileError('PRODUCTION_REFERENCE_ALIAS_INVALID', `图片正文引用 ${sourceId} 没有对应的实际输入`, artifact?.id ?? null, 'content');
    return `{{node:${nodeId}}}`;
  });
  return [...bindings.map(bind), bind(authored)].filter(Boolean).join('\n').trim();
}

function videoPromptText(
  artifact: Extract<ProductionArtifactV1, { kind: 'PROMPT_PACKAGE' }>,
  references: ResolvedReference[],
): string {
  if (artifact.content.mediaType !== 'VIDEO') {
    throw new ProductionCompileError('PRODUCTION_VIDEO_PROMPT_REQUIRED', '视频节点缺少 VIDEO PromptPackage', artifact.id, 'content.mediaType');
  }
  let subjectIndex = 0;
  let pictureIndex = 0;
  let videoIndex = 0;
  let audioIndex = 0;
  const finalShotNumber = [...artifact.content.sections.detailed_description.matchAll(/^\s*\[Shot\s+(\d+)\]/gm)].at(-1)?.[1] ?? '1';
  const endSeconds = (artifact.content.generationDurationMs / 1000).toFixed(2);
  const labels = new Map<string, string>();
  const bindings = references.map((reference) => {
    const assign = (label: string) => { labels.set(reference.nodeId, label); if (reference.logicalId) labels.set(reference.logicalId, label); return label; };
    const token = `{{node:${reference.nodeId}}}`;
    if (reference.mediaKind === 'image') {
      const picture = `<Picture ${++pictureIndex}>`;
      if (reference.frameAnchor) {
        const moment = reference.frameAnchor === 'first' ? '[Shot 1] at 0.00 seconds' : `[Shot ${finalShotNumber}] at ${endSeconds} seconds`;
        return `${token} ${assign(picture)} is the ${reference.frameAnchor} frame reference of ${moment}; fully_preserved. Preserve its visible composition and state ${reference.frameAnchor === 'first' ? 'at the opening before continuing the described action' : 'at the ending as the described action settles'}.`;
      }
      if (['subject', 'scene', 'style'].includes(reference.role)) {
        const scope = reference.appearanceScope === 'identity-only' ? ' Use only facial identity and body proportions from this picture; clothing, hair styling, makeup and background come from the selected scene look, not this identity source.'
          : reference.appearanceScope === 'look' ? ' This is the selected scene look. Preserve its wardrobe and styling on one actor; multiple reference views depict that same actor, never additional people or a sheet layout.' : '';
        return `${token} ${assign(`<Subject ${++subjectIndex}>`)} is the ${reference.role} shown in ${picture}.${scope}`;
      }
      return `${token} ${assign(picture)} is a ${reference.role} composition and visual-state reference.`;
    }
    if (reference.mediaKind === 'video') {
      return `${token} ${assign(`<Video ${++videoIndex}>`)} is a ${reference.role} reference.`;
    }
    if (reference.mediaKind === 'audio') {
      return `${token} ${assign(`<Audio ${++audioIndex}>`)} is an audio reference.`;
    }
    return `${token} is context only and does not occupy a media slot.`;
  });
  const bind = (value: string) => stripCompilerBindings(value).replace(/\{\{ref:([^{}]+)\}\}/g, (_match, id: string) => { const label = labels.get(id); if (!label) throw new ProductionCompileError('PRODUCTION_REFERENCE_ALIAS_INVALID', `正文引用 ${id} 没有实际媒体绑定`, artifact.id); return label; });
  const sections = artifact.content.sections;
  return [
    `subject_definitions:\n${[...bindings, bind(sections.subject_definitions)].filter(Boolean).join('\n')}`,
    `summary:\n${bind(sections.summary)}`,
    `retention_analysis:\n${bind(sections.retention_analysis)}`,
    `detailed_description:\n${bind(sections.detailed_description)}`,
    `overall_soundscape:\n${bind(sections.overall_soundscape)}`,
    `non_diegetic_music:\n${bind(sections.non_diegetic_music)}`,
  ].join('\n\n');
}

function shotProductionContext(shot: ShotPlanV1) {
  const characterStates = shot.startState.characterStates
    .map((entry) => `${entry.characterId}: ${entry.state}`)
    .join('；');
  const propStates = shot.startState.propStates
    .map((entry) => `${entry.continuityKey}: ${entry.state}`)
    .join('；');
  return {
    purpose: shot.narrativePurpose,
    locationId: shot.locationId,
    characterIds: shot.characterIds,
    characterStates: [characterStates, propStates].filter(Boolean).join('；'),
    firstFrameBlocking: shot.firstFrameBlocking,
    timing: shot.generationTiming.map((entry) => `${entry.range.startMs}-${entry.range.endMs}ms: ${entry.action}`).join('\n'),
    action: shot.action,
    camera: `${shot.camera.mode}: ${shot.camera.primaryMove}；${shot.camera.framing}；轴线=${shot.camera.axisRule}`,
    performance: shot.performance,
    dialogue: shot.dialogue,
    audio: shot.audio,
  };
}

function videoNodeConfig(
  artifact: Extract<ProductionArtifactV1, { kind: 'PROMPT_PACKAGE' }>,
  prompt: string,
  role: Exclude<VideoProductionRole, undefined>,
) {
  if (artifact.content.mediaType !== 'VIDEO') {
    throw new ProductionCompileError('PRODUCTION_VIDEO_PROMPT_REQUIRED', '视频节点缺少 VIDEO PromptPackage', artifact.id);
  }
  const content = artifact.content;
  const common = {
    prompt,
    content: { html: referenceTemplateHtml(prompt), template: prompt, mentions: [] as string[] },
    provider: content.provider,
    aspectRatio: content.aspectRatio,
    resolution: content.resolution,
    durationSeconds: content.generationDurationMs / 1_000,
    generationCount: content.generationCount,
    productionRole: role,
    promptOptimization: { targetModel: 'minimax-h3' as const },
  };
  if (content.provider === 'comfyui') return { ...common, comfyUiConfigId: content.modelId, comfyUiMode: 'draw' as const };
  if (content.provider === 'autodl') {
    if (!(content.modelId in AUTO_DL_MODEL_CAPABILITIES)) {
      throw new ProductionCompileError('PRODUCTION_PROVIDER_MODEL_UNKNOWN', `AutoDL 模型 ${content.modelId} 不在能力表中`, artifact.id, 'content.modelId');
    }
    return { ...common, autoDlModel: content.modelId as keyof typeof AUTO_DL_MODEL_CAPABILITIES };
  }
  if (content.provider === 'libtv') return { ...common, libtvModel: content.modelId };
  return { ...common, integration: { model: content.modelId, parameters: {}, references: {} } };
}

@Injectable()
export class ProductionPlanCompiler {
  compile(rawInput: ProductionCompilerInput): CompiledProductionPlan {
    const plan = productionPlanV1Schema.parse(rawInput.plan);
    const baseline = canvasGraphSchema.parse(rawInput.graph);
    const artifacts = productionArtifactV1Schema.array().parse(rawInput.artifacts);
    productionProviderCapabilitySchema.array().parse(rawInput.capabilities);
    const projectContext = projectProductionContextSchema.parse(rawInput.projectContext ?? {});
    const sceneContext = sceneProductionContextSchema.parse(rawInput.sceneContext ?? {});
    const selectedIds = new Set([
      plan.artifacts.storyId,
      plan.artifacts.assetBibleId,
      plan.artifacts.editPlanId,
      ...plan.artifacts.shotPlanIds,
      ...plan.artifacts.promptPackageIds,
    ].filter((id): id is string => Boolean(id)));
    const selected = artifacts.filter((artifact) => selectedIds.has(artifact.id));
    if (selected.length !== selectedIds.size) {
      throw new ProductionCompileError('PRODUCTION_ARTIFACT_SET_INCOMPLETE', '计划引用的 Artifact 集合不完整');
    }
    const story = selected.find((artifact): artifact is Extract<ProductionArtifactV1, { kind: 'STORY' }> => artifact.kind === 'STORY');
    const bible = selected.find((artifact): artifact is Extract<ProductionArtifactV1, { kind: 'ASSET_BIBLE' }> => artifact.kind === 'ASSET_BIBLE');
    const edit = selected.find((artifact): artifact is Extract<ProductionArtifactV1, { kind: 'EDIT_PLAN' }> => artifact.kind === 'EDIT_PLAN');
    const shots = selected
      .filter((artifact): artifact is Extract<ProductionArtifactV1, { kind: 'SHOT_PLAN' }> => artifact.kind === 'SHOT_PLAN')
      .sort((left, right) => left.content.order - right.content.order || left.id.localeCompare(right.id));
    const prompts = selected
      .filter((artifact): artifact is Extract<ProductionArtifactV1, { kind: 'PROMPT_PACKAGE' }> => artifact.kind === 'PROMPT_PACKAGE')
      .sort((left, right) => left.content.nodeStableKey.localeCompare(right.content.nodeStableKey) || left.id.localeCompare(right.id));
    const pilot = rawInput.pilotShotIds ? productionPilotShotIdsSchema.safeParse(rawInput.pilotShotIds) : null;
    const pilotIds = new Set(pilot?.success ? pilot.data : []);
    const referenceOnly = rawInput.referenceOnly === true;
    if (referenceOnly && (!pilot?.success || !prompts.length || prompts.length > 6 || prompts.some(prompt => prompt.content.mediaType !== 'IMAGE' || prompt.content.shotId !== null || !prompt.content.nodeStableKey.startsWith('asset:')))) {
      throw new ProductionCompileError('PRODUCTION_REFERENCE_PHASE_INVALID', '参考图阶段须指定pilotShotIds，计划仅采纳1–6份asset:锚点IMAGE稿及已审核上游，不包含VIDEO或镜头关键帧稿');
    }
    if (pilot && (!pilot.success || shots.length !== pilotIds.size || shots.some(shot => !pilotIds.has(shot.content.shotId))
      || prompts.some(prompt => prompt.content.shotId && !pilotIds.has(prompt.content.shotId)))) {
      throw new ProductionCompileError('PRODUCTION_PILOT_SCOPE_INVALID', '试拍计划只能采纳1–3个指定镜头、所需提示词及完整上游产物');
    }
    if (!shots.length || (!edit && plan.routing.profile !== 'SINGLE_SHOT')) {
      throw new ProductionCompileError('PRODUCTION_CORE_ARTIFACTS_REQUIRED', '多镜头编译需要 EditPlan；所有生产编译都至少需要一个 ShotPlan');
    }
    const totalDurationMs = edit?.content.totalDurationMs ?? shots[0]!.content.editDurationMs;
    const musicVideo = plan.routing.reasonCodes.includes('MUSIC_VIDEO_WORKFLOW') || shots.some(shot => Boolean(shot.content.mv));
    const shotLooks = new Map<string, BoundCharacterLook[]>();
    if (bible) {
      const issue = sceneLookBibleIssues(bible.content)[0];
      if (issue) throw new ProductionCompileError(issue.code, issue.message, bible.id, issue.targetPath);
      for (const shot of shots) {
        const resolved = resolveSceneLooks(bible.content, shot.content);
        const issue = resolved.issues[0];
        if (issue) throw new ProductionCompileError(issue.code, issue.message, shot.id, issue.targetPath);
        shotLooks.set(shot.content.shotId, resolved.looks);
      }
    } else if (shots.some(shot => shot.content.characterLooks !== undefined || shot.content.sceneInstanceId !== undefined)) {
      throw new ProductionCompileError('PRODUCTION_LOOK_BIBLE_REQUIRED', '场次造型绑定需要 AssetBible');
    }
    if (musicVideo && edit) assertMvEditSlotDurations(edit);
    if (musicVideo) for (const shot of shots) if (shot.content.editDurationMs < 5_000 || shot.content.generationDurationMs < 5_000) {
      throw new ProductionCompileError('PRODUCTION_MV_SHOT_TOO_SHORT', `镜头 ${shot.content.shotId} 的独立剪辑槽位和生成母片均须至少5秒`, shot.id, 'content.editDurationMs');
    }

    const usedIds = new Set([
      ...baseline.nodes.map((node) => node.id),
      ...baseline.edges.map((edge) => edge.id),
      ...(baseline.groups ?? []).map((group) => group.id),
    ]);
    const managedEdgeKeys = new Map<string, string>();
    for (const edge of baseline.edges) {
      if (isManagedStableKey(edge.stableKey)) { managedEdgeKeys.set(edge.id, edge.stableKey!); continue; }
      // Earlier web serialization dropped edge stableKey. Recover only IDs that
      // exactly match this compiler's allocator and join two managed nodes.
      if (edge.stableKey || !edge.referenceRole || !/^prod_e_[a-f0-9]{24}$/u.test(edge.id)
        || ![edge.source, edge.target].every(id => baseline.nodes.some(node => node.id === id && isManagedStableKey(node.stableKey)))) continue;
      const key = managedStableKey('edge', `${edge.source}:${edge.target}:${edge.referenceRole}`);
      for (let salt = 0; salt < 100; salt += 1) if (edge.id === `prod_e_${hashProductionValue({ stableKey: key, salt }).slice(0, 24)}`) {
        managedEdgeKeys.set(edge.id, key); break;
      }
    }
    const existingByStableKey = new Map<string, CanvasNode>();
    for (const node of baseline.nodes) {
      if (!node.stableKey) continue;
      if (existingByStableKey.has(node.stableKey)) {
        throw new ProductionCompileError('PRODUCTION_STABLE_KEY_DUPLICATE', `画布存在重复 stableKey：${node.stableKey}`);
      }
      existingByStableKey.set(node.stableKey, node);
    }
    const desiredNodes = new Map<string, CanvasNode>();
    const stableKeyMap: Record<string, string> = {};
    const desiredEdges: DesiredEdge[] = [];
    const semanticNodeIds = new Map<string, string>();
    const promptNodeIds = new Map<string, string>();
    const externalSourceIds = new Map<string, string>();
    const warnings: ProductionGateIssue[] = [];
    const preservedNodeIds = new Set<string>();
    const visibleSlotIds = new Set<string>();
    const visibleIdentityNodeIds = new Set<string>();

    const allocateNode = (stableKey: string): { id: string; existing?: CanvasNode } => {
      const existing = existingByStableKey.get(stableKey);
      const id = existing?.id ?? desiredNodes.get(stableKey)?.id ?? deterministicId('node', stableKey, usedIds);
      stableKeyMap[stableKey] = id;
      return { id, ...(existing ? { existing } : {}) };
    };
    const addNode = (stableKey: string, node: CanvasNode) => {
      const existing = existingByStableKey.get(stableKey);
      // Recompilation changes production content, not the user's layout or grouping.
      desiredNodes.set(stableKey, canvasNodeSchema.parse({
        ...(existing?.width !== undefined ? { width: existing.width } : {}),
        ...(existing?.height !== undefined ? { height: existing.height } : {}),
        ...(existing?.groupId !== undefined ? { groupId: existing.groupId } : {}),
        ...(existing?.disabled !== undefined ? { disabled: existing.disabled } : {}),
        ...node,
      }));
      stableKeyMap[stableKey] = node.id;
    };
    const addEdge = (source: string, target: string, role: PromptReferenceRole) => {
      if (source === target) return;
      const sourceNode = [...desiredNodes.values(), ...baseline.nodes].find((node) => node.id === source);
      const normalizedRole = sourceNode?.type === 'generate.video' && role === 'first-frame'
        ? role
        : normalizeComfyUiReferenceRole(role);
      if (desiredEdges.some((edge) => edge.source === source && edge.target === target && edge.referenceRole === normalizedRole)) return;
      desiredEdges.push({ source, target, referenceRole: normalizedRole });
    };

    const allReferenceAssignments = [
      ...(bible?.content.referenceAssignments ?? []),
      ...prompts.flatMap((artifact) => artifact.content.references),
    ];
    const userAssetSources = [
      ...shots.flatMap(shot => shot.content.audioSlice ? [shot.content.audioSlice.assetId] : []),
      ...(bible?.content.characters.flatMap((entry) => isAssetSource(entry.identitySource.sourceKind) && entry.identitySource.sourceId ? [entry.identitySource.sourceId] : []) ?? []),
      ...(bible?.content.costumes.flatMap((entry) => isAssetSource(entry.source.sourceKind) && entry.source.sourceId ? [entry.source.sourceId] : []) ?? []),
      ...allReferenceAssignments.flatMap((entry) => entry.sourceKind === 'ASSET' ? [entry.sourceId] : []),
    ];
    for (const [index, assetId] of [...new Set(userAssetSources)].sort().entries()) {
      const identityCharacters = bible?.content.characters.filter(character => isAssetSource(character.identitySource.sourceKind) && character.identitySource.sourceId === assetId) ?? [];
      const identityName = identityCharacters.length ? `人物身份 · ${identityCharacters.map(character => characterDisplayName(character.name)).join(' / ')}` : null;
      const assetLooks = bible?.content.costumes.filter(look => !look.turnaroundRequired && isAssetSource(look.source.sourceKind) && look.source.sourceId === assetId) ?? [];
      const lookName = assetLooks.length ? `造型参考 · ${assetLooks.map(look => look.name ?? look.id).join(' / ')}` : null;
      const referenceCharacterIds = [...new Set([...identityCharacters.map(character => character.id), ...assetLooks.map(look => look.characterId)])];
      const existing = baseline.nodes.find((node) => node.type === 'asset.reference' && node.config.assetIds.includes(assetId))
        ?? baseline.nodes.find(node => {
          // Deferred video frames keep their extracted image in resultSnapshot,
          // not config.assetIds. Reusing that image must retain the visible frame
          // node and its source-video dependency instead of replacing the node.
          if ((node.type !== 'generate.image' && !(node.type === 'asset.reference' && node.config.videoFrame)) || prompts.some(prompt => prompt.content.mediaType === 'IMAGE'
            && productionReferenceStableKey(prompt.content.nodeStableKey) === node.stableKey)) return false;
          const candidates = [...new Set(node.resultSnapshot?.artifacts.flatMap(artifact => artifact.kind === 'IMAGE' && artifact.assetId ? [artifact.assetId] : []) ?? [])];
          return node.selectedOutputAssetId ? node.selectedOutputAssetId === assetId : candidates.length === 1 && candidates[0] === assetId;
        });
      if (existing) {
        externalSourceIds.set(`ASSET:${assetId}`, existing.id);
        externalSourceIds.set(`USER_ASSET:${assetId}`, existing.id);
        // Restore the meaning of compiler-owned generic labels without changing
        // media inputs, provenance, user names or already paid descendants.
        if ((identityName || lookName) && existing.stableKey && isManagedStableKey(existing.stableKey)) {
          addNode(existing.stableKey, canvasNodeSchema.parse({ ...existing,
            ...(/^参考素材 \d+$/u.test(existing.name)
              || existing.name === `人物身份 · ${identityCharacters.map(character => character.name).join(' / ')}`
              ? { name: identityName ?? lookName! } : {}),
            productionContext: { ...existing.productionContext, characterIds: referenceCharacterIds },
          }));
        }
        if (identityName) visibleIdentityNodeIds.add(existing.id);
        continue;
      }
      const stableKey = managedStableKey('source-asset', assetId);
      const allocated = allocateNode(stableKey);
      const node = canvasNodeSchema.parse({
        id: allocated.id,
        stableKey,
        name: identityName ?? lookName ?? `参考素材 ${String(index + 1).padStart(2, '0')}`,
        nameMode: 'manual',
        type: 'asset.reference',
        position: allocated.existing?.position ?? { x: 80, y: 220 + index * 180 },
        config: { assetIds: [assetId] },
        ...(referenceCharacterIds.length ? { productionContext: { purpose: identityName ?? lookName!, characterIds: referenceCharacterIds } } : {}),
        productionSource: productionSource(plan, bible ? [artifactRef(bible)] : []),
      });
      addNode(stableKey, node);
      externalSourceIds.set(`ASSET:${assetId}`, node.id);
      externalSourceIds.set(`USER_ASSET:${assetId}`, node.id);
      if (identityName) visibleIdentityNodeIds.add(node.id);
    }
    for (const nodeId of allReferenceAssignments.flatMap((entry) => entry.sourceKind === 'CANVAS_NODE' ? [entry.sourceId] : [])) {
      const existing = baseline.nodes.find((node) => node.id === nodeId || node.stableKey === nodeId);
      if (existing) {
        externalSourceIds.set(`CANVAS_NODE:${nodeId}`, existing.id);
      }
    }
    for (const entry of [...(bible?.content.characters ?? []), ...(bible?.content.costumes ?? [])]) {
      const source = 'identitySource' in entry ? entry.identitySource : entry.source;
      if (source.sourceKind === 'CANVAS_NODE' && source.sourceId) {
        if (!baseline.nodes.some((node) => node.id === source.sourceId)) {
          throw new ProductionCompileError('PRODUCTION_REFERENCE_NODE_MISSING', `引用的画布节点 ${source.sourceId} 不存在`);
        }
        externalSourceIds.set(`CANVAS_NODE:${source.sourceId}`, source.sourceId);
      }
    }

    const overviewStableKey = managedStableKey('overview', plan.sessionId);
    const overviewAllocated = allocateNode(overviewStableKey);
    const overviewText = [
      story ? `《${story.content.title}》\n${story.content.logline}` : `制片计划 ${plan.id}`,
      `总时长：${totalDurationMs}ms｜${pilot ? `试拍镜头数：${shots.length}，全片规划：${edit?.content.shots.length ?? shots.length}镜；当前不是完整成片` : `镜头数：${shots.length}`}`,
      `节奏：${edit?.content.rhythmNotes ?? '单镜头按 ShotPlan 精确执行'}`,
      `成片镜头 / 生成母片：\n${shots.map((shot) => `${String(shot.content.order).padStart(2, '0')}. 成片 ${shot.content.editRange.startMs}-${shot.content.editRange.endMs}ms；生成 ${shot.content.generationDurationMs}ms，取用 ${shot.content.sourceRange.startMs}-${shot.content.sourceRange.endMs}ms；${shot.content.narrativePurpose}`).join('\n')}`,
    ].join('\n\n');
    addNode(overviewStableKey, canvasNodeSchema.parse({
      id: overviewAllocated.id,
      stableKey: overviewStableKey,
      name: '制作概览',
      nameMode: 'manual',
      type: 'input.text',
      position: overviewAllocated.existing?.position ?? { x: 80, y: 80 },
      config: { text: overviewText },
      productionSource: productionSource(plan, [
        ...(story ? [artifactRef(story)] : []),
        ...(edit ? [artifactRef(edit)] : []),
        ...(!edit ? shots.map(artifactRef) : []),
      ]),
    }));
    semanticNodeIds.set('overview', overviewAllocated.id);

    if (musicVideo && edit) {
      const projection = projectProductionVideoSlots({ graph: baseline, plan, edit, shots });
      for (const slot of edit.content.shots) {
        const stableKey = managedStableKey('shot-video', slot.shotId);
        const node = projection.nodes.find(candidate => candidate.stableKey === stableKey)!;
        addNode(stableKey, node);
        usedIds.add(node.id);
        visibleSlotIds.add(node.id);
        semanticNodeIds.set(`shot:${slot.shotId}:video`, node.id);
        if (existingByStableKey.has(stableKey) && (referenceOnly || !shots.some(shot => shot.content.shotId === slot.shotId))) {
          preservedNodeIds.add(node.id);
          for (const edge of baseline.edges.filter(candidate => candidate.target === node.id)) addEdge(edge.source, edge.target, edge.referenceRole ?? 'subject');
        }
      }
    }

    const anchors: AnchorDescriptor[] = [];
    if (bible) {
      for (const character of bible.content.characters) {
        if (!character.needsBaseTurnaround) continue;
        anchors.push({
          semanticKey: `asset:character:${character.continuityKey}`,
          label: `人物锚点 · ${characterDisplayName(character.name)}`,
          role: 'character.turnaround',
          continuityKey: character.continuityKey,
          characterIds: [character.id],
          promptFallback: `为角色“${character.name}”制作正面、侧面、背面三视图。外观：${character.visualDescription}。保持身份、比例、服装结构一致；纯净背景；不得添加文字或水印。`,
          sourceReferences: [],
          artifactRefs: [artifactRef(bible)],
        });
      }
      for (const costume of bible.content.costumes.filter((entry) => entry.turnaroundRequired)) {
        const character = bible.content.characters.find(entry => entry.id === costume.characterId);
        if (!character) throw new ProductionCompileError('PRODUCTION_COSTUME_CHARACTER_MISSING', `造型 ${costume.name ?? costume.id} 的人物不存在`, bible.id, 'content.costumes');
        anchors.push({
          semanticKey: `asset:costume:${costume.continuityKey}`,
          label: `造型锚点 · ${characterDisplayName(character.name)} · ${costume.name ?? costume.eraLabel ?? costume.id}`,
          role: 'character-costume.turnaround',
          continuityKey: costume.continuityKey,
          characterIds: [costume.characterId],
          promptFallback: `制作同一角色“${characterDisplayName(character.name)}”的正面、侧面、背面全身造型三视图，三格是同一个人的不同视角，不是三名人物。场次：${bible.content.sceneInstances?.filter(scene => costume.sceneInstanceIds?.includes(scene.id)).map(scene => `${scene.name}（${scene.periodLabel}）`).join('、') || costume.eraLabel || '按剧情场景'}。服装与妆发：${costume.description}。随身物：${costume.carriedItems.join('、') || '无'}。${costume.designMode === 'scene-designed' ? '演员原图只锁定脸部身份与体态，不沿用原图服装、妆发、背景或版式；必须采用本场次设计。' : ''}保持身份、服装结构与比例一致，干净背景。`,
          sourceReferences: [],
          artifactRefs: [artifactRef(bible)],
        });
      }
      for (const location of bible.content.locations) {
        anchors.push({
          semanticKey: `asset:location:${location.continuityKey}`,
          label: `场景锚点 · ${location.name}`,
          role: 'scene.anchor',
          continuityKey: location.continuityKey,
          locationId: location.sceneLocationId,
          promptFallback: `制作场景视觉锚点“${location.name}”。地点：${location.location}。空间：${location.geo}。灯光：${location.lighting}。轴线：${location.axis}。保持空间关系清楚且可供后续镜头复用。`,
          sourceReferences: [],
          artifactRefs: [artifactRef(bible)],
        });
      }
      for (const prop of bible.content.props.filter((entry) => entry.crossShot || entry.interactive || entry.closeUp || entry.stateful)) {
        anchors.push({
          semanticKey: `asset:prop:${prop.continuityKey}`,
          label: `道具参考 · ${prop.name}`,
          role: 'prop.turnaround',
          continuityKey: prop.continuityKey,
          promptFallback: [
            `制作剧情道具“${prop.name}”的清晰结构与尺度参考。`,
            prop.fixedStructure ? `固定结构：${prop.fixedStructure}。` : '',
            prop.scale ? `尺度：${prop.scale}。` : '',
            prop.stateful ? `状态0：${prop.state0}。状态1：${prop.state1}。触发动作：${prop.triggerAction}。` : '',
          ].filter(Boolean).join(''),
          sourceReferences: [],
          artifactRefs: [artifactRef(bible)],
        });
      }
    }
    const imagePrompts = prompts.filter((artifact) => artifact.content.mediaType === 'IMAGE');
    if (referenceOnly) {
      for (let i = anchors.length - 1; i >= 0; i--) if (!imagePrompts.some(prompt => prompt.content.nodeStableKey === anchors[i]!.semanticKey)) anchors.splice(i, 1);
      if (imagePrompts.some(prompt => !anchors.some(anchor => anchor.semanticKey === prompt.content.nodeStableKey))) throw new ProductionCompileError('PRODUCTION_REFERENCE_ANCHOR_UNKNOWN', '参考图稿必须对应当前AssetBible中需要制作的锚点');
    }
    const usedPromptIds = new Set<string>();
    const promptForAnchor = (anchor: AnchorDescriptor) => {
      const candidates = imagePrompts.filter((artifact) => !usedPromptIds.has(artifact.id) && (
        artifact.content.nodeStableKey === anchor.semanticKey
        || artifact.content.nodeStableKey === anchor.continuityKey
      ));
      const selectedPrompt = candidates[0];
      if (selectedPrompt) usedPromptIds.add(selectedPrompt.id);
      return selectedPrompt;
    };

    const resolveReference = (reference: ProductionReferenceAssignment, targetNodeId?: string): ResolvedReference => {
      let nodeId = externalSourceIds.get(`${reference.sourceKind}:${reference.sourceId}`);
      if (!nodeId && reference.sourceKind === 'CANVAS_NODE') {
        nodeId = semanticNodeIds.get(reference.sourceId) ?? stableKeyMap[reference.sourceId];
        const existingKey = productionReferenceStableKey(reference.sourceId);
        if (!nodeId && existingKey) nodeId = existingByStableKey.get(existingKey)?.id;
      }
      if (!nodeId && reference.sourceKind === 'ARTIFACT') {
        nodeId = promptNodeIds.get(reference.sourceId);
        const sourceArtifact = selected.find((artifact) => artifact.id === reference.sourceId);
        if (!nodeId && sourceArtifact?.kind === 'SHOT_PLAN') nodeId = semanticNodeIds.get(`shot:${sourceArtifact.content.shotId}:keyframe`);
        if (!nodeId && (sourceArtifact?.kind === 'STORY' || sourceArtifact?.kind === 'EDIT_PLAN')) nodeId = semanticNodeIds.get('overview');
      }
      if (!nodeId) {
        throw new ProductionCompileError('PRODUCTION_REFERENCE_UNRESOLVED', `无法解析引用 ${reference.sourceKind}:${reference.sourceId}`, null, 'references');
      }
      if (targetNodeId && nodeId === targetNodeId) {
        throw new ProductionCompileError('PRODUCTION_REFERENCE_SELF_CYCLE', 'PromptPackage 不能引用自身节点', null, 'references');
      }
      const node = desiredNodes.size
        ? [...desiredNodes.values()].find((candidate) => candidate.id === nodeId) ?? baseline.nodes.find((candidate) => candidate.id === nodeId)
        : baseline.nodes.find((candidate) => candidate.id === nodeId);
      if (!node) throw new ProductionCompileError('PRODUCTION_REFERENCE_NODE_MISSING', `引用节点 ${nodeId} 不存在`);
      const role = toCanvasRole(reference.role);
      if (reference.videoFrame) {
        if (node.type !== 'generate.video' && node.type !== 'asset.reference') throw new ProductionCompileError('PRODUCTION_FRAME_SOURCE_INVALID', '抽帧来源必须是视频节点或原视频素材');
        if (role !== 'keyframe') throw new ProductionCompileError('PRODUCTION_FRAME_ROLE_INVALID', '抽帧参考使用keyframe角色');
        const key = managedStableKey('video-frame', `${nodeId}:${hashProductionValue(reference.videoFrame)}`);
        const allocated = allocateNode(key);
        addNode(key, canvasNodeSchema.parse({ id: allocated.id, stableKey: key, type: 'asset.reference',
          name: `${node.name} · ${reference.videoFrame.position === 'last' ? '尾帧' : reference.videoFrame.position === 'first' ? '首帧' : '指定帧'}`,
          position: allocated.existing?.position ?? { x: node.position.x + 360, y: node.position.y + 220 },
          config: { assetIds: [], videoFrame: { sourceNodeId: nodeId, selection: reference.videoFrame } },
          productionSource: productionSource(plan, []),
        }));
        addEdge(nodeId, allocated.id, 'motion');
        return { nodeId: allocated.id, logicalId: reference.sourceId, role, description: reference.description, mediaKind: 'image', ...(reference.frameAnchor ? { frameAnchor: reference.frameAnchor } : {}) };
      }
      if (reference.frameAnchor && (role !== 'keyframe' || nodeMediaKind(node, role) !== 'image')) throw new ProductionCompileError('PRODUCTION_FRAME_ROLE_INVALID', '首尾画面参考必须使用图片keyframe角色');
      return { nodeId, logicalId: reference.sourceId, role, description: reference.description, mediaKind: nodeMediaKind(node, role), ...(reference.frameAnchor ? { frameAnchor: reference.frameAnchor } : {}), ...(reference.appearanceScope ? { appearanceScope: reference.appearanceScope } : {}) };
    };
    const sourceReferencesForAnchor = (anchor: AnchorDescriptor, promptArtifact?: Extract<ProductionArtifactV1, { kind: 'PROMPT_PACKAGE' }>) => {
      const references = [...anchor.sourceReferences, ...(promptArtifact?.content.references ?? [])];
      if (bible) {
        for (const assignment of bible.content.referenceAssignments.filter((entry) => entry.continuityKey === anchor.continuityKey)) references.push(assignment);
        const character = bible.content.characters.find((entry) => entry.continuityKey === anchor.continuityKey);
        if (character?.identitySource.sourceId && character.identitySource.sourceKind !== 'GENERATED_ANCHOR') references.push({
          sourceKind: sourceReferenceKind(character.identitySource.sourceKind),
          sourceId: character.identitySource.sourceId,
          role: 'subject', continuityKey: character.continuityKey,
          description: character.identitySource.facts.join('；'),
        });
        const costume = bible.content.costumes.find((entry) => entry.continuityKey === anchor.continuityKey);
        const costumeCharacter = costume && bible.content.characters.find(entry => entry.id === costume.characterId);
        if (costumeCharacter) {
          const identity = costumeCharacter.identitySource;
          if (identity.sourceId && identity.sourceKind !== 'GENERATED_ANCHOR') references.push({
            sourceKind: sourceReferenceKind(identity.sourceKind),
            sourceId: identity.sourceId, role: 'subject', continuityKey: costumeCharacter.continuityKey,
            ...(costume?.designMode === 'scene-designed' ? { appearanceScope: 'identity-only' as const } : {}),
            description: `保持${costumeCharacter.name}的脸部身份与体态。${costume?.designMode === 'scene-designed' ? '原图不规定本场次服装、妆发或背景，以本套造型设计为准。' : ''}${identity.facts.join('；')}`,
          });
          else if (costumeCharacter.needsBaseTurnaround) references.push({
            sourceKind: 'CANVAS_NODE', sourceId: `asset:character:${costumeCharacter.continuityKey}`,
            role: 'subject', continuityKey: costumeCharacter.continuityKey, description: `保持${costumeCharacter.name}的身份`,
          });
          else throw new ProductionCompileError('PRODUCTION_COSTUME_IDENTITY_REQUIRED', `造型 ${costume!.name ?? costume!.id} 缺少可用人物身份来源`, bible.id, 'content.costumes');
        }
        if (costume?.source.sourceId && costume.source.sourceKind !== 'GENERATED_ANCHOR'
          && !(costume.designMode === 'scene-designed' && costume.source.sourceId === costumeCharacter?.identitySource.sourceId)) references.push({
          sourceKind: sourceReferenceKind(costume.source.sourceKind),
          sourceId: costume.source.sourceId,
          role: 'subject', continuityKey: costume.continuityKey,
          description: costume.source.facts.join('；'),
        });
      }
      return [...new Map(references.map((reference) => [`${reference.sourceKind}:${reference.sourceId}:${reference.role}`, reference])).values()];
    };

    // Resolve generated anchors by dependency, not by their display/key order.
    // Keep the original index for stable placement and reject cycles before emitting nodes.
    const anchorEntries = anchors.sort((left, right) => left.semanticKey.localeCompare(right.semanticKey)).map((anchor, index) => {
      const promptArtifact = promptForAnchor(anchor);
      const existing = existingByStableKey.get(managedStableKey('anchor', anchor.semanticKey));
      const unchangedBible = bible && existing?.productionSource?.artifactRefs.some(ref => ref.artifactId === bible.id && ref.contentHash === hashProductionValue(bible.content));
      const retained = !promptArtifact && unchangedBible && existing?.type === 'generate.image' ? existing : undefined;
      const references: ProductionReferenceAssignment[] = retained
        // These records only determine ordering; retained edges keep their original roles below.
        ? baseline.edges.filter(edge => edge.target === retained.id).map(edge => ({ sourceKind: 'CANVAS_NODE', sourceId: edge.source, role: 'subject', continuityKey: null, description: '' }))
        : sourceReferencesForAnchor(anchor, promptArtifact);
      return { anchor, index, promptArtifact, references, retained };
    });
    type AnchorEntry = typeof anchorEntries[number];
    const referenceAnchors = new Map<string, AnchorEntry>();
    for (const entry of anchorEntries) {
      const stableKey = managedStableKey('anchor', entry.anchor.semanticKey);
      referenceAnchors.set(`CANVAS_NODE:${entry.anchor.semanticKey}`, entry);
      referenceAnchors.set(`CANVAS_NODE:${stableKey}`, entry);
      const existing = existingByStableKey.get(stableKey);
      if (existing) referenceAnchors.set(`CANVAS_NODE:${existing.id}`, entry);
      if (entry.promptArtifact) referenceAnchors.set(`ARTIFACT:${entry.promptArtifact.id}`, entry);
    }
    const orderedAnchors: AnchorEntry[] = [];
    const visitedAnchors = new Set<AnchorEntry>();
    const visitingAnchors = new Set<AnchorEntry>();
    const visitAnchor = (entry: AnchorEntry): void => {
      if (visitedAnchors.has(entry)) return;
      if (visitingAnchors.has(entry)) throw new ProductionCompileError('PRODUCTION_REFERENCE_CYCLE', `资产参考存在循环：${entry.anchor.semanticKey}`, entry.promptArtifact?.id ?? null, 'references');
      visitingAnchors.add(entry);
      for (const reference of entry.references) {
        const dependency = referenceAnchors.get(`${reference.sourceKind}:${reference.sourceId}`);
        if (dependency === entry) throw new ProductionCompileError('PRODUCTION_REFERENCE_SELF_CYCLE', 'PromptPackage 不能引用自身节点', entry.promptArtifact?.id ?? null, 'references');
        if (dependency) visitAnchor(dependency);
      }
      visitingAnchors.delete(entry);
      visitedAnchors.add(entry);
      orderedAnchors.push(entry);
    };
    for (const entry of anchorEntries) visitAnchor(entry);

    for (const { anchor, index, promptArtifact, references, retained } of orderedAnchors) {
      const stableKey = managedStableKey('anchor', anchor.semanticKey);
      // A partial video submission does not authorize rewriting existing assets
      // from a synthesized fallback. Only an explicitly selected image draft can do that.
      if (retained) {
        addNode(stableKey, retained);
        semanticNodeIds.set(anchor.semanticKey, retained.id);
        preservedNodeIds.add(retained.id);
        for (const edge of baseline.edges.filter(edge => edge.target === retained.id)) addEdge(edge.source, edge.target, edge.referenceRole ?? 'subject');
        continue;
      }
      const allocated = allocateNode(stableKey);
      const resolvedReferences = [...new Map(references.map((reference) => resolveReference(reference, allocated.id))
        .map(reference => [`${reference.nodeId}:${reference.role}`, reference])).values()];
      const prompt = imagePromptText(promptArtifact, anchor.promptFallback, resolvedReferences);
      const refs = [...anchor.artifactRefs, ...(promptArtifact ? [artifactRef(promptArtifact)] : [])];
      const mentions = resolvedReferences.map((reference) => reference.nodeId);
      const content = promptArtifact?.content.mediaType === 'IMAGE' ? promptArtifact.content : undefined;
      const node = canvasNodeSchema.parse({
        id: allocated.id,
        stableKey,
        name: anchor.label,
        nameMode: 'manual',
        type: 'generate.image',
        position: allocated.existing?.position ?? { x: 440, y: 80 + index * 260 },
        config: {
          prompt,
          ...(content?.providerConfigId ? { imageProviderConfigId: content.providerConfigId } : {}),
          ...(content?.modelId ? { imageModelId: content.modelId } : {}),
          size: content?.size ?? plan.request.aspectRatio ?? '16:9',
          resolution: content?.resolution ?? '2k',
          generationCount: content?.generationCount ?? 1,
          imageAssetIds: [],
          productionRole: anchor.role,
          continuityKey: anchor.continuityKey,
          continuityKeys: [anchor.continuityKey],
          content: { html: referenceTemplateHtml(prompt), template: prompt, mentions },
        },
        productionContext: {
          purpose: anchor.label,
          locationId: anchor.locationId ?? null,
          characterIds: anchor.characterIds ?? [],
          characterStates: '', firstFrameBlocking: '', timing: '', action: '', camera: '', performance: '', dialogue: '', audio: '',
        },
        productionSource: productionSource(plan, refs),
      });
      addNode(stableKey, node);
      semanticNodeIds.set(anchor.semanticKey, node.id);
      if (promptArtifact) promptNodeIds.set(promptArtifact.id, node.id);
      for (const reference of resolvedReferences) addEdge(reference.nodeId, node.id, reference.role);
      if (!promptArtifact) warnings.push({
        gate: 'PROMPT', severity: 'WARNING', code: 'PRODUCTION_ANCHOR_PROMPT_SYNTHESIZED',
        message: `${anchor.label} 没有专用 Image PromptPackage，预览使用 AssetBible 生成的结构化回退提示词`,
        artifactId: bible?.id ?? null, targetPath: anchor.semanticKey,
        suggestedFix: '让 Prompt Author 为该 stableKey 生成专用 IMAGE PromptPackage。',
      });
    }

    for (const shotArtifact of (referenceOnly ? [] : shots)) {
      const shot = shotArtifact.content;
      const looks = shotLooks.get(shot.shotId) ?? [];
      const lookAssignments: ProductionReferenceAssignment[] = looks.map(({ character, costume }) => ({
        sourceKind: costume.turnaroundRequired ? 'CANVAS_NODE' : sourceReferenceKind(costume.source.sourceKind as 'USER_ASSET' | 'PROJECT_ASSET' | 'CANVAS_NODE'),
        sourceId: costume.turnaroundRequired ? `asset:costume:${costume.continuityKey}` : costume.source.sourceId!,
        role: 'subject', continuityKey: costume.continuityKey, appearanceScope: 'look',
        description: `${characterDisplayName(character.name)}在本场次的唯一造型：${costume.description}。参考中的多个视图描述同一个人，视频不得复制三视图版式或增加演员。`,
      }));
      const resolveShotReferences = (references: ProductionReferenceAssignment[], targetId: string): ResolvedReference[] => references.map(reference => {
        const resolved = resolveReference(reference, targetId);
        for (const [index, { character, costume }] of looks.entries()) {
          const expected = resolveReference(lookAssignments[index]!, targetId);
          const otherLooks = bible!.content.costumes.filter(candidate => candidate.characterId === character.id && candidate.id !== costume.id);
          const referencesIdentity = reference.continuityKey === character.continuityKey
            || (reference.sourceId === character.identitySource.sourceId && reference.sourceKind === (character.identitySource.sourceKind === 'CANVAS_NODE' ? 'CANVAS_NODE' : 'ASSET'))
            || resolved.nodeId === semanticNodeIds.get(`asset:character:${character.continuityKey}`);
          const referencesOtherLook = otherLooks.some(candidate => reference.continuityKey === candidate.continuityKey
            || resolved.nodeId === semanticNodeIds.get(`asset:costume:${candidate.continuityKey}`)
            || (!candidate.turnaroundRequired && reference.sourceId === candidate.source.sourceId && resolved.nodeId !== expected.nodeId));
          if (referencesOtherLook || (referencesIdentity && resolved.nodeId !== expected.nodeId && reference.appearanceScope !== 'identity-only')) throw new ProductionCompileError(
            'PRODUCTION_SHOT_LOOK_REFERENCE_CONFLICT', `镜头 ${shot.shotId} 的 ${characterDisplayName(character.name)} 已选造型 ${costume.name ?? costume.id}；图片/视频稿必须引用该造型，不能继续引用原穿搭或其他场次造型`, shotArtifact.id, 'content.characterLooks');
          if ((referencesIdentity || resolved.nodeId === expected.nodeId) && reference.role !== 'subject') throw new ProductionCompileError('PRODUCTION_SHOT_LOOK_REFERENCE_ROLE_INVALID', `人物身份/造型 ${costume.name ?? costume.id} 必须作为 subject 引用`, shotArtifact.id, 'content.characterLooks');
          if (resolved.nodeId === expected.nodeId) resolved.appearanceScope = 'look';
        }
        return resolved;
      });
      // Incremental batches must share the full-film row, rather than restarting
      // at row zero and hiding previously committed shots underneath new ones.
      const shotIndex = shot.order - 1;
      const shotImagePrompts = imagePrompts.filter((artifact) => artifact.content.shotId === shot.shotId && !usedPromptIds.has(artifact.id));
      const keyframePromptArtifact = shotImagePrompts.find((artifact) => /keyframe|关键帧/iu.test(artifact.content.nodeStableKey)) ?? shotImagePrompts[0];
      if (keyframePromptArtifact) usedPromptIds.add(keyframePromptArtifact.id);
      const videoPromptArtifact = prompts.find((artifact) => artifact.content.mediaType === 'VIDEO' && artifact.content.shotId === shot.shotId);
      if (!videoPromptArtifact) {
        throw new ProductionCompileError('PRODUCTION_VIDEO_PROMPT_REQUIRED', `镜头 ${shot.shotId} 缺少 VIDEO PromptPackage`, shotArtifact.id);
      }
      const continuityNodes = shot.continuityKeys.flatMap((key) => {
        const matches = anchors.filter((anchor) => anchor.continuityKey === key)
          .map((anchor) => semanticNodeIds.get(anchor.semanticKey))
          .filter((id): id is string => Boolean(id));
        return matches;
      });
      const continuityReferences = continuityNodes.filter(nodeId => !looks.some(({ character }) => nodeId === semanticNodeIds.get(`asset:character:${character.continuityKey}`))).map((nodeId) => {
        const node = [...desiredNodes.values()].find((candidate) => candidate.id === nodeId)!;
        const role: PromptReferenceRole = node.type === 'generate.image' && node.config.productionRole === 'scene.anchor' ? 'scene' : 'subject';
        return { nodeId, role, description: node.name, mediaKind: 'image' as const };
      });

      const needsKeyframe = shot.keyframe?.required ?? Boolean(keyframePromptArtifact || !shot.mv);
      if (!needsKeyframe && keyframePromptArtifact) throw new ProductionCompileError('PRODUCTION_KEYFRAME_CONFLICT', `镜头 ${shot.shotId} 已声明不需要关键帧，却提供了关键帧提示词`, shotArtifact.id);
      let keyframeNode: CanvasNode | undefined;
      if (needsKeyframe) {
        const keyframeStableKey = managedStableKey('shot-keyframe', shot.shotId);
        const keyframeAllocated = allocateNode(keyframeStableKey);
        semanticNodeIds.set(`shot:${shot.shotId}:keyframe`, keyframeAllocated.id);
        const keyframePackageReferences = keyframePromptArtifact
          ? resolveShotReferences(keyframePromptArtifact.content.references, keyframeAllocated.id)
          : [];
        const keyframeReferences = [...new Map([...continuityReferences, ...lookAssignments.map(reference => resolveReference(reference, keyframeAllocated.id)), ...keyframePackageReferences]
          .map((reference) => [`${reference.nodeId}:${reference.role}`, reference])).values()];
        const keyframePrompt = imagePromptText(
          keyframePromptArtifact,
          `镜头 ${shot.order} 关键帧。叙事目的：${shot.narrativePurpose}。0 秒调度：${shot.firstFrameBlocking}。构图：${shot.camera.framing}。地点 ${shot.locationId}，保持人物、穿搭、场景和道具连续。`,
          keyframeReferences,
        );
        const keyframeContent = keyframePromptArtifact?.content.mediaType === 'IMAGE' ? keyframePromptArtifact.content : undefined;
        keyframeNode = canvasNodeSchema.parse({
          id: keyframeAllocated.id,
          stableKey: keyframeStableKey,
          name: `镜头 ${String(shot.order).padStart(2, '0')} · 关键帧`,
          nameMode: 'manual',
          type: 'generate.image',
          position: keyframeAllocated.existing?.position ?? { x: 900, y: 80 + shotIndex * 420 },
          config: {
            prompt: keyframePrompt,
            ...(keyframeContent?.providerConfigId ? { imageProviderConfigId: keyframeContent.providerConfigId } : {}),
            ...(keyframeContent?.modelId ? { imageModelId: keyframeContent.modelId } : {}),
            size: keyframeContent?.size ?? plan.request.aspectRatio ?? '16:9',
            resolution: keyframeContent?.resolution ?? '2k',
            generationCount: keyframeContent?.generationCount ?? 1,
            imageAssetIds: [],
            productionRole: 'shot.keyframe',
            continuityKeys: shot.continuityKeys,
            content: { html: referenceTemplateHtml(keyframePrompt), template: keyframePrompt, mentions: keyframeReferences.map((reference) => reference.nodeId) },
          },
          productionContext: shotProductionContext(shot),
          productionSource: productionSource(plan, [artifactRef(shotArtifact), ...(keyframePromptArtifact ? [artifactRef(keyframePromptArtifact)] : [])]),
        });
        addNode(keyframeStableKey, keyframeNode);
        if (keyframePromptArtifact) promptNodeIds.set(keyframePromptArtifact.id, keyframeNode.id);
        for (const reference of keyframeReferences) addEdge(reference.nodeId, keyframeNode.id, reference.role);
        if (!keyframePromptArtifact) warnings.push({
          gate: 'PROMPT', severity: 'WARNING', code: 'PRODUCTION_KEYFRAME_PROMPT_SYNTHESIZED',
          message: `镜头 ${shot.order} 没有 IMAGE PromptPackage，预览使用 ShotPlan 生成的结构化回退提示词`,
          artifactId: shotArtifact.id, targetPath: 'content.shotId',
          suggestedFix: '为该镜头补充 IMAGE PromptPackage。',
        });
      }

      const videoStableKey = managedStableKey('shot-video', shot.shotId);
      const videoAllocated = allocateNode(videoStableKey);
      semanticNodeIds.set(`shot:${shot.shotId}:video`, videoAllocated.id);
      promptNodeIds.set(videoPromptArtifact.id, videoAllocated.id);
      const authoredReferences = [...videoPromptArtifact.content.references];
      const performerId = shot.mv?.mode === 'performance'
        ? shot.mv.performerCharacterId ?? (shot.characterIds.length === 1 ? shot.characterIds[0] : undefined) : undefined;
      if (performerId && bible && !looks.length) {
        const performer = bible.content.characters.find(character => character.id === performerId);
        const costume = bible.content.costumes.find(entry => entry.characterId === performerId && shot.continuityKeys.includes(entry.continuityKey) && entry.turnaroundRequired);
        const performerNode = costume ? semanticNodeIds.get(`asset:costume:${costume.continuityKey}`) : undefined;
        const hasPerformer = authoredReferences.some(reference => reference.role === 'subject' && (
          reference.continuityKey === performer?.continuityKey || reference.continuityKey === costume?.continuityKey
          || reference.sourceId === performer?.identitySource.sourceId || reference.sourceId === performerNode
          || reference.sourceId === `asset:costume:${costume?.continuityKey}`));
        if (!hasPerformer && performer) {
          if (performerNode) authoredReferences.push({ sourceKind: 'CANVAS_NODE', sourceId: `asset:costume:${costume!.continuityKey}`, role: 'subject', continuityKey: costume!.continuityKey, description: `${performer.name}的本镜年代造型` });
          else if (performer.identitySource.sourceId && performer.identitySource.sourceKind !== 'GENERATED_ANCHOR') authoredReferences.push({
            sourceKind: sourceReferenceKind(performer.identitySource.sourceKind),
            sourceId: performer.identitySource.sourceId, role: 'subject', continuityKey: performer.continuityKey, description: `${performer.name}的身份参考`,
          });
          else if (performer.needsBaseTurnaround) authoredReferences.push({ sourceKind: 'CANVAS_NODE', sourceId: `asset:character:${performer.continuityKey}`, role: 'subject', continuityKey: performer.continuityKey, description: `${performer.name}的身份锚点` });
        }
      }
      if (shot.audioSlice && !authoredReferences.some((reference) => reference.sourceKind === 'ASSET' && reference.sourceId === shot.audioSlice!.assetId && reference.role === 'audio')) authoredReferences.push({ sourceKind: 'ASSET', sourceId: shot.audioSlice.assetId, role: 'audio', continuityKey: null, description: 'Original song excerpt' });
      const packageReferences = resolveShotReferences(authoredReferences, videoAllocated.id);
      const requiredLookReferences = lookAssignments.map(reference => resolveReference(reference, videoAllocated.id));
      const videoReferences = [...new Map([
        ...(shot.mv ? (keyframeNode || packageReferences.length ? [] : continuityReferences) : continuityReferences.filter((reference) => reference.role === 'subject')),
        ...(keyframeNode ? [{ nodeId: keyframeNode.id, role: 'keyframe' as const, description: keyframeNode.name, mediaKind: 'image' as const }] : []),
        ...requiredLookReferences,
        ...packageReferences,
      ].map((reference) => [`${reference.nodeId}:${reference.role}`, reference])).values()];
      const videoPrompt = videoPromptText(videoPromptArtifact, videoReferences);
      const videoNode = canvasNodeSchema.parse({
        id: videoAllocated.id,
        stableKey: videoStableKey,
        name: `镜头 ${String(shot.order).padStart(2, '0')} · 视频`,
        nameMode: 'manual',
        type: 'generate.video',
        ...(videoAllocated.existing?.config && videoAllocated.existing.type === 'generate.video' && videoAllocated.existing.config.productionReadiness
          && ['PLANNED', 'AWAITING_PROMPT', 'NEEDS_REPAIR'].includes(videoAllocated.existing.config.productionReadiness.status) ? { disabled: false } : {}),
        position: videoAllocated.existing?.position ?? { x: 1_360, y: 80 + shotIndex * 420 },
        config: {
          ...videoNodeConfig(videoPromptArtifact, videoPrompt, 'shot.video'),
          ...(shot.mv ? { mv: { ...shot.mv, ...(performerId ? { performerCharacterId: performerId } : {}) }, resolution: '768p', productionReadiness: { status: 'READY', missing: [] } } : {}),
          ...(shot.audioSlice ? { audioSlice: shot.audioSlice, autoDlModel: 'minimax_h3_image_audio_to_video_v2_15s' } : {}),
          editMapping: {
            timelineStartMs: shot.editRange.startMs,
            timelineEndMs: shot.editRange.endMs,
            sourceStartMs: shot.sourceRange.startMs,
            sourceEndMs: shot.sourceRange.endMs,
          },
          content: { html: referenceTemplateHtml(videoPrompt), template: videoPrompt, mentions: videoReferences.map((reference) => reference.nodeId) },
        },
        productionContext: shotProductionContext(shot),
        productionSource: productionSource(plan, [artifactRef(shotArtifact), artifactRef(videoPromptArtifact)]),
      });
      addNode(videoStableKey, videoNode);
      for (const reference of videoReferences) addEdge(reference.nodeId, videoNode.id, reference.role);

      if (shot.cameraPreview.required) {
        const previewStableKey = managedStableKey('camera-preview', shot.shotId);
        const previewAllocated = allocateNode(previewStableKey);
        const previewPrompt = videoPrompt.replace(
          /summary:\n/iu,
          `summary:\nCamera blocking preview only: ${stripCompilerBindings(shot.cameraPreview.reason)}. `,
        );
        const previewNode = canvasNodeSchema.parse({
          id: previewAllocated.id,
          stableKey: previewStableKey,
          name: `镜头 ${String(shot.order).padStart(2, '0')} · 运镜预演`,
          nameMode: 'manual',
          type: 'generate.video',
          position: previewAllocated.existing?.position ?? { x: 1_820, y: 80 + shotIndex * 420 },
          config: {
            ...videoNodeConfig(videoPromptArtifact, previewPrompt, 'camera.preview'),
            content: { html: referenceTemplateHtml(previewPrompt), template: previewPrompt, mentions: videoReferences.map((reference) => reference.nodeId) },
          },
          productionContext: { ...shotProductionContext(shot), purpose: `运镜预演：${shot.cameraPreview.reason}` },
          productionSource: productionSource(plan, [artifactRef(shotArtifact), artifactRef(videoPromptArtifact)]),
        });
        addNode(previewStableKey, previewNode);
        for (const reference of videoReferences) addEdge(reference.nodeId, previewNode.id, reference.role);
      }
    }

    // References may resolve to nodes from an earlier batch without rebuilding them
    // (including source assets used only by a retained image). Keep that dependency
    // branch in full compiles too, or node deletion silently removes its paid inputs.
    const requiredSources = new Set(desiredEdges.map(edge => edge.source));
    for (const nodeId of requiredSources) {
      if ([...desiredNodes.values()].some(node => node.id === nodeId)) continue;
      const existing = baseline.nodes.find(node => node.id === nodeId);
      if (!existing || !isManagedStableKey(existing.stableKey)) continue;
      addNode(existing.stableKey!, existing);
      preservedNodeIds.add(existing.id);
      for (const edge of baseline.edges.filter(edge => edge.target === existing.id)) {
        addEdge(edge.source, edge.target, edge.referenceRole ?? 'subject');
        requiredSources.add(edge.source);
      }
    }

    if (!pilot) {
      const connected = new Set(desiredEdges.flatMap(edge => [edge.source, edge.target]));
      const explicit = new Set(imagePrompts.flatMap(prompt => promptNodeIds.get(prompt.id) ?? []));
      // Do not materialize unused fallback props merely because the bible lists them.
      for (const [key, node] of desiredNodes) if (node.id !== overviewAllocated.id && !connected.has(node.id)
        && !explicit.has(node.id) && !visibleSlotIds.has(node.id) && !visibleIdentityNodeIds.has(node.id) && !baseline.nodes.some(before => before.id === node.id)) {
        desiredNodes.delete(key); delete stableKeyMap[key];
      }
    }

    if (pilot) {
      // Keep only pilot shots and their actual reference dependencies, then retain every
      // existing node outside this update. A pilot must never delete another batch.
      const required = new Set<string>([overviewAllocated.id, ...visibleSlotIds, ...visibleIdentityNodeIds]);
      if (referenceOnly) for (const prompt of imagePrompts) {
        const id = promptNodeIds.get(prompt.id);
        if (!id) throw new ProductionCompileError('PRODUCTION_REFERENCE_PROMPT_NOT_COMPILED', '参考图稿未产生对应节点', prompt.id);
        required.add(id);
      }
      for (const shot of shots) {
        for (const suffix of ['video', 'keyframe']) {
          const id = semanticNodeIds.get(`shot:${shot.content.shotId}:${suffix}`);
          if (id) required.add(id);
        }
        const preview = desiredNodes.get(managedStableKey('camera-preview', shot.content.shotId));
        if (preview) required.add(preview.id);
      }
      for (const nodeId of required) {
        for (const edge of desiredEdges.filter(edge => edge.target === nodeId)) required.add(edge.source);
      }
      for (const [key, node] of desiredNodes) if (!required.has(node.id)) desiredNodes.delete(key);
      for (const [key, id] of Object.entries(stableKeyMap)) if (!required.has(id)) delete stableKeyMap[key];
      for (let i = desiredEdges.length - 1; i >= 0; i--) if (!required.has(desiredEdges[i]!.target)) desiredEdges.splice(i, 1);
      for (let i = warnings.length - 1; i >= 0; i--) {
        const semantic = warnings[i]!.targetPath;
        if (semantic?.startsWith('asset:') && !required.has(semanticNodeIds.get(semantic) ?? '')) warnings.splice(i, 1);
      }
      const updatedIds = new Set([...desiredNodes.values()].map(node => node.id));
      for (const node of baseline.nodes) if (isManagedStableKey(node.stableKey) && !updatedIds.has(node.id)) {
        desiredNodes.set(node.stableKey!, node);
        preservedNodeIds.add(node.id);
      }
      for (const edge of baseline.edges) {
        if (managedEdgeKeys.has(edge.id) && !updatedIds.has(edge.target)) addEdge(edge.source, edge.target, edge.referenceRole ?? 'subject');
      }
    }

    const unmanagedNodes = baseline.nodes.filter((node) => !isManagedStableKey(node.stableKey));
    const managedNodes = [...desiredNodes.values()];
    const desiredNodeIds = new Set(managedNodes.map((node) => node.id));
    const unmanagedEdges = baseline.edges.filter((edge) => !managedEdgeKeys.has(edge.id));
    const compiledEdgeRecords: CanvasEdge[] = desiredEdges.map((edge) => {
      const stableKey = managedStableKey('edge', `${edge.source}:${edge.target}:${edge.referenceRole}`);
      const fields = { stableKey, source: edge.source, target: edge.target, referenceRole: edge.referenceRole };
      // The operation protocol cannot disconnect and reconnect the same ID in one
      // batch. Recovered legacy edges receive a fresh ID once, then remain stable.
      const existing = baseline.edges.find(candidate => candidate.stableKey === stableKey && canonicalEqual(candidate, { id: candidate.id, ...fields }));
      return {
        id: existing?.id ?? deterministicId('edge', stableKey, usedIds),
        stableKey,
        source: edge.source,
        target: edge.target,
        referenceRole: edge.referenceRole,
      };
    });
    const draftGraph = canvasGraphSchema.parse({
      ...baseline,
      nodes: [...unmanagedNodes, ...managedNodes],
      edges: [...unmanagedEdges, ...compiledEdgeRecords],
      groups: baseline.groups,
    });
    if (musicVideo && !referenceOnly) for (const shot of shots) {
      const id = semanticNodeIds.get(`shot:${shot.content.shotId}:video`)!;
      const node = draftGraph.nodes.find(candidate => candidate.id === id);
      if (!node || node.type !== 'generate.video' || !node.config.mv) continue;
      const check = preflightH3CanvasNode(draftGraph, id);
      node.config.productionReadiness = { status: check.errors.length ? 'NEEDS_REPAIR' : check.waitingForReferences ? 'AWAITING_REFERENCE' : 'READY', missing: check.errors.map(issue => issue.message).slice(0, 32) };
      if (check.errors.length) node.disabled = true;
      if (check.compiledPrompt) {
        node.config.prompt = check.compiledPrompt;
        node.config.content = { ...node.config.content, html: referenceTemplateHtml(check.compiledPrompt), template: check.compiledPrompt, mentions: node.config.content?.mentions ?? [] };
      }
      for (const issue of check.errors) warnings.push({ gate: 'PROMPT', severity: 'WARNING', code: issue.code, message: `${node.name}：${issue.message}`, artifactId: shot.id, targetPath: issue.path, suggestedFix: '由对应作者修复后重新编译本镜，其他镜头继续。' });
    }
    const compiledContext = compileCanvasProductionContext({ graph: draftGraph, project: projectContext, scene: sceneContext });
    const previousNodes = new Map(baseline.nodes.map(node => [node.id, node]));
    // Outside nodes already contain compiled context. Re-injection would duplicate
    // instructions and invalidate paid media even though this batch never edits them.
    compiledContext.graph.nodes = compiledContext.graph.nodes.map(node => preservedNodeIds.has(node.id) || !desiredNodeIds.has(node.id) ? previousNodes.get(node.id)! : node);
    const nextNodes = new Map(compiledContext.graph.nodes.map(node => [node.id, node]));
    const unchanged = new Map<string, boolean>();
    const checking = new Set<string>();
    const sameGenerationInputs = (nodeId: string): boolean => {
      if (unchanged.has(nodeId)) return unchanged.get(nodeId)!;
      if (checking.has(nodeId)) return false;
      checking.add(nodeId);
      const before = previousNodes.get(nodeId);
      const after = nextNodes.get(nodeId);
      const semantics = (node: CanvasNode) => {
        const config = { ...node.config } as Record<string, unknown>;
        delete config.productionReadiness;
        return { type: node.type, config, productionContext: node.type === 'asset.reference' ? null : node.productionContext ?? null, groupId: node.groupId ?? null, disabled: node.disabled ?? false };
      };
      const inputs = (edges: CanvasEdge[]) => {
        const seenManaged = new Set<string>();
        return edges.filter(edge => edge.target === nodeId).flatMap(edge => {
          const key = managedEdgeKeys.get(edge.id) ?? (isManagedStableKey(edge.stableKey) ? edge.stableKey : undefined);
          if (key && seenManaged.has(key)) return [];
          if (key) seenManaged.add(key);
          return [{ source: edge.source, referenceRole: edge.referenceRole ?? null }];
        });
      };
      const previousInputs = inputs(baseline.edges);
      const nextInputs = inputs(compiledContext.graph.edges);
      const matches = Boolean(before && after && canonicalEqual(semantics(before), semantics(after))
        && canonicalEqual(previousInputs, nextInputs)
        && nextInputs.every(input => sameGenerationInputs(input.source)));
      checking.delete(nodeId);
      unchanged.set(nodeId, matches);
      return matches;
    };
    const finalManagedNodes = compiledContext.graph.nodes.filter((node) => desiredNodeIds.has(node.id)).map(node => {
      const existing = previousNodes.get(node.id);
      if (referenceOnly && preservedNodeIds.has(node.id)) return existing!;
      if (!existing || !sameGenerationInputs(node.id)) {
        const { resultSnapshot: _result, selectedOutputAssetId: _selected, mediaReview: _review, ...withoutStaleResult } = node;
        return canvasNodeSchema.parse(withoutStaleResult);
      }
      return canvasNodeSchema.parse({ ...node,
        ...(existing.resultSnapshot ? { resultSnapshot: existing.resultSnapshot } : {}),
        ...(existing.selectedOutputAssetId ? { selectedOutputAssetId: existing.selectedOutputAssetId } : {}),
        ...(existing.mediaReview ? { mediaReview: existing.mediaReview } : {}),
      });
    });
    const targetNodes = [...unmanagedNodes, ...finalManagedNodes];
    const targetEdges = [...unmanagedEdges, ...compiledEdgeRecords];
    const targetNodesById = new Map(targetNodes.map(node => [node.id, node]));
    const retainedEdgeIds = new Set(baseline.edges.filter(edge => targetEdges.some(target => canonicalEqual(edge, target))).map(edge => edge.id));
    const finalGraph = canvasGraphSchema.parse({
      ...baseline,
      // Updates retain array position; disconnected/new edges are appended by replay.
      nodes: [...baseline.nodes.flatMap(node => targetNodesById.get(node.id) ?? []), ...targetNodes.filter(node => !previousNodes.has(node.id))],
      edges: [...baseline.edges.filter(edge => retainedEdgeIds.has(edge.id)), ...targetEdges.filter(edge => !retainedEdgeIds.has(edge.id))],
      groups: baseline.groups,
    });

    const operations: CanvasOperation[] = [];
    for (const edge of baseline.edges.filter((candidate) => managedEdgeKeys.has(candidate.id))) {
      if (!compiledEdgeRecords.some((candidate) => candidate.stableKey === managedEdgeKeys.get(edge.id) && canonicalEqual(candidate, edge))) {
        operations.push({ type: 'edge.disconnect', edgeId: edge.id });
      }
    }
    for (const node of baseline.nodes.filter((candidate) => isManagedStableKey(candidate.stableKey))) {
      if (!finalManagedNodes.some((candidate) => candidate.stableKey === node.stableKey)) {
        operations.push({ type: 'node.delete', nodeId: node.id });
      }
    }
    for (const node of finalManagedNodes) {
      const existing = node.stableKey ? existingByStableKey.get(node.stableKey) : undefined;
      if (!existing) operations.push({ type: 'node.add', node });
      else if (!canonicalEqual(existing, node)) operations.push({ type: 'node.update', node });
    }
    for (const edge of compiledEdgeRecords) {
      const existing = baseline.edges.find((candidate) => candidate.id === edge.id);
      if (!existing || !canonicalEqual(existing, edge)) operations.push({ type: 'edge.connect', edge });
    }
    const replayedGraph = applyNormalizedCanvasOperations(baseline, operations);
    if (!canonicalEqual(replayedGraph, finalGraph)) {
      throw new ProductionCompileError('PRODUCTION_COMPILE_REPLAY_MISMATCH', '编译操作无法确定性重放为目标画布');
    }
    const summary = {
      createNodes: operations.filter((operation) => operation.type === 'node.add').length,
      updateNodes: operations.filter((operation) => operation.type === 'node.update' || operation.type === 'node.context.update').length,
      deleteNodes: operations.filter((operation) => operation.type === 'node.delete').length,
      createGroups: operations.filter((operation) => operation.type === 'group.create').length,
      updateGroups: operations.filter((operation) => operation.type === 'group.update').length,
      deleteGroups: operations.filter((operation) => operation.type === 'group.remove').length,
      connectEdges: operations.filter((operation) => operation.type === 'edge.connect').length,
      disconnectEdges: operations.filter((operation) => operation.type === 'edge.disconnect').length,
      totalDurationMs,
      shotCount: shots.length,
      ...(pilot ? { pilotShotIds: [...pilotIds].sort() } : {}),
      ...(referenceOnly ? { referenceOnly: true } : {}),
      timeline: shots.map((shot) => ({
        shotId: shot.content.shotId,
        editStartMs: shot.content.editRange.startMs,
        editEndMs: shot.content.editRange.endMs,
        editDurationMs: shot.content.editDurationMs,
        generationDurationMs: shot.content.generationDurationMs,
        sourceStartMs: shot.content.sourceRange.startMs,
        sourceEndMs: shot.content.sourceRange.endMs,
      })),
      destructive: operations.some((operation) => {
        if (operation.type === 'node.delete' || operation.type === 'group.remove') return true;
        if (operation.type !== 'node.update') return false;
        const existing = previousNodes.get(operation.node.id);
        if (!existing || !(existing.resultSnapshot || existing.selectedOutputAssetId || existing.mediaReview)) return false;
        // A new plan/compiler stamp alone does not overwrite an existing candidate.
        return !sameGenerationInputs(existing.id)
          || !canonicalEqual(existing.resultSnapshot ?? null, operation.node.resultSnapshot ?? null)
          || existing.selectedOutputAssetId !== operation.node.selectedOutputAssetId
          || !canonicalEqual(existing.mediaReview ?? null, operation.node.mediaReview ?? null);
      }),
    };
    const withoutHash = {
      schemaVersion: 'canvas-mutation-plan.v1' as const,
      planId: plan.id,
      planHash: plan.planHash,
      baseRevision: plan.baseline.canvasRevision,
      operations,
      stableKeyMap,
      warnings,
      summary,
    };
    const mutation = canvasMutationPlanV1Schema.parse({
      ...withoutHash,
      compileHash: hashProductionValue({
        compilerVersion: PRODUCTION_COMPILER_VERSION,
        capabilityRevision: plan.baseline.capabilityRevision,
        ...withoutHash,
      }),
    });
    return { mutation, graph: replayedGraph };
  }
}
