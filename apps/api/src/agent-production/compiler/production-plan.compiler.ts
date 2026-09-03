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

export const PRODUCTION_COMPILER_VERSION = 'production-plan-compiler.v2';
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
  role: PromptReferenceRole;
  description: string;
  mediaKind: 'image' | 'video' | 'audio' | 'context';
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

function managedStableKey(namespace: string, semantic: string): string {
  return `${MANAGED_STABLE_KEY_PREFIX}${namespace}:${hashProductionValue({ namespace, semantic }).slice(0, 24)}`;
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
  if (node.type === 'generate.video') return 'video';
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
  const authored = artifact?.content.mediaType === 'IMAGE'
    ? [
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
  const bindings = references.map((reference) => (
    `参考 {{node:${reference.nodeId}}}：${reference.description || reference.role}；职责=${reference.role}。`
  ));
  return [...bindings, authored].filter(Boolean).join('\n').trim();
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
  const bindings = references.map((reference) => {
    const token = `{{node:${reference.nodeId}}}`;
    if (reference.mediaKind === 'image') {
      const picture = `<Picture ${++pictureIndex}>`;
      if (['subject', 'scene', 'style'].includes(reference.role)) {
        return `${token} <Subject ${++subjectIndex}> is ${reference.description || reference.role}, derived from ${picture}.`;
      }
      return `${token} ${picture} is a ${reference.role} composition and visual-state reference without guaranteed first-frame or last-frame timing.`;
    }
    if (reference.mediaKind === 'video') {
      return `${token} <Video ${++videoIndex}> is a ${reference.role} reference.`;
    }
    if (reference.mediaKind === 'audio') {
      return `${token} <Audio ${++audioIndex}> is an audio reference.`;
    }
    return `${token} is context only and does not occupy a media slot.`;
  });
  const sections = artifact.content.sections;
  return [
    `subject_definitions:\n${[...bindings, stripCompilerBindings(sections.subject_definitions)].filter(Boolean).join('\n')}`,
    `summary:\n${stripCompilerBindings(sections.summary)}`,
    `retention_analysis:\n${stripCompilerBindings(sections.retention_analysis)}`,
    `detailed_description:\n${stripCompilerBindings(sections.detailed_description)}`,
    `overall_soundscape:\n${stripCompilerBindings(sections.overall_soundscape)}`,
    `non_diegetic_music:\n${stripCompilerBindings(sections.non_diegetic_music)}`,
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
  if (content.modelId !== 'seedance-2.5' && content.modelId !== 'wan-3.0') {
    throw new ProductionCompileError('PRODUCTION_PROVIDER_MODEL_UNKNOWN', `LibTV 模型 ${content.modelId} 不受支持`, artifact.id, 'content.modelId');
  }
  return { ...common, libtvModel: content.modelId };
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
    if (!shots.length || (!edit && plan.routing.profile !== 'SINGLE_SHOT')) {
      throw new ProductionCompileError('PRODUCTION_CORE_ARTIFACTS_REQUIRED', '多镜头编译需要 EditPlan；所有生产编译都至少需要一个 ShotPlan');
    }
    const totalDurationMs = edit?.content.totalDurationMs ?? shots[0]!.content.editDurationMs;

    const usedIds = new Set([
      ...baseline.nodes.map((node) => node.id),
      ...baseline.edges.map((edge) => edge.id),
      ...(baseline.groups ?? []).map((group) => group.id),
    ]);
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

    const allocateNode = (stableKey: string): { id: string; existing?: CanvasNode } => {
      const existing = existingByStableKey.get(stableKey);
      const id = existing?.id ?? deterministicId('node', stableKey, usedIds);
      stableKeyMap[stableKey] = id;
      return { id, ...(existing ? { existing } : {}) };
    };
    const addNode = (stableKey: string, node: CanvasNode) => {
      desiredNodes.set(stableKey, canvasNodeSchema.parse(node));
      stableKeyMap[stableKey] = node.id;
    };
    const addEdge = (source: string, target: string, role: PromptReferenceRole) => {
      if (source === target) return;
      const normalizedRole = normalizeComfyUiReferenceRole(role);
      if (desiredEdges.some((edge) => edge.source === source && edge.target === target && edge.referenceRole === normalizedRole)) return;
      desiredEdges.push({ source, target, referenceRole: normalizedRole });
    };

    const allReferenceAssignments = [
      ...(bible?.content.referenceAssignments ?? []),
      ...prompts.flatMap((artifact) => artifact.content.references),
    ];
    const userAssetSources = [
      ...(bible?.content.characters.flatMap((entry) => entry.identitySource.sourceKind === 'USER_ASSET' && entry.identitySource.sourceId ? [entry.identitySource.sourceId] : []) ?? []),
      ...(bible?.content.costumes.flatMap((entry) => entry.source.sourceKind === 'USER_ASSET' && entry.source.sourceId ? [entry.source.sourceId] : []) ?? []),
      ...allReferenceAssignments.flatMap((entry) => entry.sourceKind === 'ASSET' ? [entry.sourceId] : []),
    ];
    for (const [index, assetId] of [...new Set(userAssetSources)].sort().entries()) {
      const existing = baseline.nodes.find((node) => node.type === 'asset.reference' && node.config.assetIds.includes(assetId));
      if (existing) {
        externalSourceIds.set(`ASSET:${assetId}`, existing.id);
        externalSourceIds.set(`USER_ASSET:${assetId}`, existing.id);
        continue;
      }
      const stableKey = managedStableKey('source-asset', assetId);
      const allocated = allocateNode(stableKey);
      const node = canvasNodeSchema.parse({
        id: allocated.id,
        stableKey,
        name: `参考素材 ${String(index + 1).padStart(2, '0')}`,
        nameMode: 'manual',
        type: 'asset.reference',
        position: allocated.existing?.position ?? { x: 80, y: 220 + index * 180 },
        config: { assetIds: [assetId] },
        productionSource: productionSource(plan, bible ? [artifactRef(bible)] : []),
      });
      addNode(stableKey, node);
      externalSourceIds.set(`ASSET:${assetId}`, node.id);
      externalSourceIds.set(`USER_ASSET:${assetId}`, node.id);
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
      `总时长：${totalDurationMs}ms｜镜头数：${shots.length}`,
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

    const anchors: AnchorDescriptor[] = [];
    if (bible) {
      for (const character of bible.content.characters) {
        const hasIdentityReference = character.identitySource.sourceKind !== 'GENERATED_ANCHOR' && Boolean(character.identitySource.sourceId);
        if (!character.needsBaseTurnaround || hasIdentityReference) continue;
        anchors.push({
          semanticKey: `asset:character:${character.continuityKey}`,
          label: `人物三视图 · ${character.name}`,
          role: 'character.turnaround',
          continuityKey: character.continuityKey,
          characterIds: [character.id],
          promptFallback: `为角色“${character.name}”制作正面、侧面、背面三视图。外观：${character.visualDescription}。保持身份、比例、服装结构一致；纯净背景；不得添加文字或水印。`,
          sourceReferences: [],
          artifactRefs: [artifactRef(bible)],
        });
      }
      for (const costume of bible.content.costumes.filter((entry) => entry.turnaroundRequired)) {
        anchors.push({
          semanticKey: `asset:costume:${costume.continuityKey}`,
          label: `穿搭三视图 · ${costume.id}`,
          role: 'character-costume.turnaround',
          continuityKey: costume.continuityKey,
          characterIds: [costume.characterId],
          promptFallback: `制作角色穿搭正面、侧面、背面三视图。服装：${costume.description}。随身物：${costume.carriedItems.join('、') || '无'}。保持人物身份、服装结构和比例一致。`,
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
          label: `道具三视图 · ${prop.name}`,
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
    const usedPromptIds = new Set<string>();
    const promptForAnchor = (anchor: AnchorDescriptor) => {
      const semanticParts = anchor.semanticKey.split(':');
      const candidates = imagePrompts.filter((artifact) => !usedPromptIds.has(artifact.id) && (
        artifact.content.nodeStableKey === anchor.semanticKey
        || artifact.content.nodeStableKey === anchor.continuityKey
        || semanticParts.includes(artifact.content.nodeStableKey)
        || artifact.content.references.some((reference) => reference.continuityKey === anchor.continuityKey)
      ));
      const selectedPrompt = candidates[0];
      if (selectedPrompt) usedPromptIds.add(selectedPrompt.id);
      return selectedPrompt;
    };

    const resolveReference = (reference: ProductionReferenceAssignment, targetNodeId?: string): ResolvedReference => {
      let nodeId = externalSourceIds.get(`${reference.sourceKind}:${reference.sourceId}`);
      if (!nodeId && reference.sourceKind === 'CANVAS_NODE') {
        nodeId = semanticNodeIds.get(reference.sourceId) ?? stableKeyMap[reference.sourceId];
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
      return { nodeId, role, description: reference.description, mediaKind: nodeMediaKind(node, role) };
    };
    const sourceReferencesForAnchor = (anchor: AnchorDescriptor, promptArtifact?: Extract<ProductionArtifactV1, { kind: 'PROMPT_PACKAGE' }>) => {
      const references = [...anchor.sourceReferences, ...(promptArtifact?.content.references ?? [])];
      if (bible) {
        for (const assignment of bible.content.referenceAssignments.filter((entry) => entry.continuityKey === anchor.continuityKey)) references.push(assignment);
        const character = bible.content.characters.find((entry) => entry.continuityKey === anchor.continuityKey);
        if (character?.identitySource.sourceId && character.identitySource.sourceKind !== 'GENERATED_ANCHOR') references.push({
          sourceKind: character.identitySource.sourceKind === 'USER_ASSET' ? 'ASSET' : character.identitySource.sourceKind,
          sourceId: character.identitySource.sourceId,
          role: 'subject', continuityKey: character.continuityKey,
          description: character.identitySource.facts.join('；'),
        });
        const costume = bible.content.costumes.find((entry) => entry.continuityKey === anchor.continuityKey);
        if (costume?.source.sourceId && costume.source.sourceKind !== 'GENERATED_ANCHOR') references.push({
          sourceKind: costume.source.sourceKind === 'USER_ASSET' ? 'ASSET' : costume.source.sourceKind,
          sourceId: costume.source.sourceId,
          role: 'subject', continuityKey: costume.continuityKey,
          description: costume.source.facts.join('；'),
        });
      }
      return [...new Map(references.map((reference) => [`${reference.sourceKind}:${reference.sourceId}:${reference.role}`, reference])).values()];
    };

    for (const [index, anchor] of anchors.sort((left, right) => left.semanticKey.localeCompare(right.semanticKey)).entries()) {
      const stableKey = managedStableKey('anchor', anchor.semanticKey);
      const allocated = allocateNode(stableKey);
      const promptArtifact = promptForAnchor(anchor);
      const resolvedReferences = sourceReferencesForAnchor(anchor, promptArtifact).map((reference) => resolveReference(reference, allocated.id));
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

    for (const [shotIndex, shotArtifact] of shots.entries()) {
      const shot = shotArtifact.content;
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
      const continuityReferences = continuityNodes.map((nodeId) => {
        const node = [...desiredNodes.values()].find((candidate) => candidate.id === nodeId)!;
        const role: PromptReferenceRole = node.type === 'generate.image' && node.config.productionRole === 'scene.anchor' ? 'scene' : 'subject';
        return { nodeId, role, description: node.name, mediaKind: 'image' as const };
      });

      const keyframeStableKey = managedStableKey('shot-keyframe', shot.shotId);
      const keyframeAllocated = allocateNode(keyframeStableKey);
      semanticNodeIds.set(`shot:${shot.shotId}:keyframe`, keyframeAllocated.id);
      const keyframePackageReferences = keyframePromptArtifact
        ? keyframePromptArtifact.content.references.map((reference) => resolveReference(reference, keyframeAllocated.id))
        : [];
      const keyframeReferences = [...new Map([...continuityReferences, ...keyframePackageReferences]
        .map((reference) => [`${reference.nodeId}:${reference.role}`, reference])).values()];
      const keyframePrompt = imagePromptText(
        keyframePromptArtifact,
        `镜头 ${shot.order} 关键帧。叙事目的：${shot.narrativePurpose}。0 秒调度：${shot.firstFrameBlocking}。构图：${shot.camera.framing}。地点 ${shot.locationId}，保持人物、穿搭、场景和道具连续。`,
        keyframeReferences,
      );
      const keyframeContent = keyframePromptArtifact?.content.mediaType === 'IMAGE' ? keyframePromptArtifact.content : undefined;
      const keyframeNode = canvasNodeSchema.parse({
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

      const videoStableKey = managedStableKey('shot-video', shot.shotId);
      const videoAllocated = allocateNode(videoStableKey);
      semanticNodeIds.set(`shot:${shot.shotId}:video`, videoAllocated.id);
      promptNodeIds.set(videoPromptArtifact.id, videoAllocated.id);
      const packageReferences = videoPromptArtifact.content.references.map((reference) => resolveReference(reference, videoAllocated.id));
      const videoReferences = [...new Map([
        ...continuityReferences,
        { nodeId: keyframeNode.id, role: 'keyframe' as const, description: keyframeNode.name, mediaKind: 'image' as const },
        ...packageReferences,
      ].map((reference) => [`${reference.nodeId}:${reference.role}`, reference])).values()];
      const videoPrompt = videoPromptText(videoPromptArtifact, videoReferences);
      const videoNode = canvasNodeSchema.parse({
        id: videoAllocated.id,
        stableKey: videoStableKey,
        name: `镜头 ${String(shot.order).padStart(2, '0')} · 视频`,
        nameMode: 'manual',
        type: 'generate.video',
        position: videoAllocated.existing?.position ?? { x: 1_360, y: 80 + shotIndex * 420 },
        config: {
          ...videoNodeConfig(videoPromptArtifact, videoPrompt, 'shot.video'),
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

    const unmanagedNodes = baseline.nodes.filter((node) => !isManagedStableKey(node.stableKey));
    const managedNodes = [...desiredNodes.values()];
    const desiredNodeIds = new Set(managedNodes.map((node) => node.id));
    const unmanagedEdges = baseline.edges.filter((edge) => !isManagedStableKey(edge.stableKey));
    const compiledEdgeRecords: CanvasEdge[] = desiredEdges.map((edge) => {
      const stableKey = managedStableKey('edge', `${edge.source}:${edge.target}:${edge.referenceRole}`);
      const existing = baseline.edges.find((candidate) => candidate.stableKey === stableKey);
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
    const compiledContext = compileCanvasProductionContext({ graph: draftGraph, project: projectContext, scene: sceneContext });
    const finalManagedNodes = compiledContext.graph.nodes.filter((node) => desiredNodeIds.has(node.id));
    const finalGraph = canvasGraphSchema.parse({
      ...baseline,
      nodes: [...unmanagedNodes, ...finalManagedNodes],
      edges: [...unmanagedEdges, ...compiledEdgeRecords],
      groups: baseline.groups,
    });

    const operations: CanvasOperation[] = [];
    for (const edge of baseline.edges.filter((candidate) => isManagedStableKey(candidate.stableKey))) {
      if (!compiledEdgeRecords.some((candidate) => candidate.stableKey === edge.stableKey && canonicalEqual(candidate, edge))) {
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
      const existing = baseline.edges.find((candidate) => candidate.stableKey === edge.stableKey);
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
      timeline: shots.map((shot) => ({
        shotId: shot.content.shotId,
        editStartMs: shot.content.editRange.startMs,
        editEndMs: shot.content.editRange.endMs,
        editDurationMs: shot.content.editDurationMs,
        generationDurationMs: shot.content.generationDurationMs,
        sourceStartMs: shot.content.sourceRange.startMs,
        sourceEndMs: shot.content.sourceRange.endMs,
      })),
      destructive: operations.some((operation) => operation.type === 'node.delete' || operation.type === 'group.remove'
        || (operation.type === 'node.update' && Boolean(baseline.nodes.find((node) => node.id === operation.node.id)?.resultSnapshot))),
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
