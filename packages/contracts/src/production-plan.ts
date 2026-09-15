import { z } from 'zod';
import { audioSliceSpecSchema, mvShotSchema, videoFrameSelectionSchema } from './mv.js';

const productionIdSchema = z.string().trim().min(1).max(128);
const productionTextSchema = z.string().trim().min(1).max(20_000);
const productionShortTextSchema = z.string().trim().min(1).max(1_000);
export const productionHashSchema = z.string().regex(/^[a-f0-9]{64}$/u, '必须是小写 SHA-256');
export const productionPlanFeatureModeSchema = z.enum(['off', 'shadow', 'on']);
export type ProductionPlanFeatureMode = z.infer<typeof productionPlanFeatureModeSchema>;

export const productionRoleSchema = z.enum([
  'DIRECTOR',
  'STORY_EDITOR',
  'CONTINUITY_DESIGNER',
  'CINEMATOGRAPHER',
  'EDITOR',
  'PROMPT_AUTHOR',
  'CRITIC',
  'MEDIA_QC',
]);
export type ProductionRole = z.infer<typeof productionRoleSchema>;

export const productionWorkflowProfileSchema = z.enum([
  'DIRECT_EDIT',
  'SINGLE_SHOT',
  'MULTI_SHOT',
  'STORY_TO_PRODUCTION',
  'MEDIA_REVIEW',
]);
export type ProductionWorkflowProfile = z.infer<typeof productionWorkflowProfileSchema>;

export const productionArtifactKindSchema = z.enum([
  'STORY',
  'ASSET_BIBLE',
  'EDIT_PLAN',
  'SHOT_PLAN',
  'PROMPT_PACKAGE',
]);
export type ProductionArtifactKind = z.infer<typeof productionArtifactKindSchema>;

export const productionArtifactStatusSchema = z.enum(['DRAFT', 'ACCEPTED', 'INVALIDATED']);
export type ProductionArtifactStatus = z.infer<typeof productionArtifactStatusSchema>;

export const productionPlanStateSchema = z.enum([
  'DRAFT',
  'ANALYZING',
  'AWAITING_STORY_APPROVAL',
  'PLANNED',
  'REVIEWING',
  'READY_TO_COMMIT',
  'COMMITTING',
  'COMMITTED',
  'INVALIDATED',
  'FAILED',
]);
export type ProductionPlanState = z.infer<typeof productionPlanStateSchema>;

export const productionAssignmentStatusSchema = z.enum(['PENDING', 'RUNNING', 'SUCCEEDED', 'FAILED', 'INTERRUPTED']);
export type ProductionAssignmentStatus = z.infer<typeof productionAssignmentStatusSchema>;

export const productionTimeRangeSchema = z.object({
  startMs: z.number().int().nonnegative(),
  endMs: z.number().int().positive(),
}).strict().refine((range) => range.endMs > range.startMs, { message: 'endMs 必须大于 startMs', path: ['endMs'] });
export type ProductionTimeRange = z.infer<typeof productionTimeRangeSchema>;

export const productionReferenceRoleSchema = z.enum(['style', 'subject', 'scene', 'keyframe', 'first-frame', 'motion', 'audio']);
export type ProductionReferenceRole = z.infer<typeof productionReferenceRoleSchema>;

export const productionReferenceAssignmentSchema = z.object({
  sourceKind: z.enum(['ASSET', 'ARTIFACT', 'CANVAS_NODE']),
  sourceId: productionIdSchema,
  role: productionReferenceRoleSchema,
  continuityKey: z.string().trim().min(1).max(120).nullable(),
  description: z.string().trim().max(1_000).default(''),
  appearanceScope: z.enum(['identity-only', 'look']).optional(),
  frameAnchor: z.enum(['first', 'last']).optional(),
  videoFrame: videoFrameSelectionSchema.optional(),
}).strict();
export type ProductionReferenceAssignment = z.infer<typeof productionReferenceAssignmentSchema>;

export const roleAssignmentSchema = z.object({
  id: productionIdSchema,
  role: productionRoleSchema.exclude(['DIRECTOR']),
  required: z.boolean(),
  reasonCodes: z.array(z.string().trim().min(1).max(100)).min(1).max(16),
  inputArtifactIds: z.array(productionIdSchema).max(200).default([]),
  outputKind: productionArtifactKindSchema.nullable(),
  profileVersion: z.string().trim().min(1).max(64),
}).strict();
export type RoleAssignment = z.infer<typeof roleAssignmentSchema>;

export const roleAssignmentPlanSchema = z.object({
  profile: productionWorkflowProfileSchema,
  assignments: z.array(roleAssignmentSchema).max(16),
  reasonCodes: z.array(z.string().trim().min(1).max(100)).min(1).max(24),
}).strict().superRefine((routing, context) => {
  const ids = new Set<string>();
  const requiredRoles = new Set<ProductionRole>();
  for (const [index, assignment] of routing.assignments.entries()) {
    if (ids.has(assignment.id)) context.addIssue({ code: 'custom', message: 'assignment id 不能重复', path: ['assignments', index, 'id'] });
    ids.add(assignment.id);
    if (assignment.required && requiredRoles.has(assignment.role)) {
      context.addIssue({ code: 'custom', message: '必需角色不能重复', path: ['assignments', index, 'role'] });
    }
    if (assignment.required) requiredRoles.add(assignment.role);
  }
});
export type RoleAssignmentPlan = z.infer<typeof roleAssignmentPlanSchema>;

export const storyPlanV1Schema = z.object({
  schemaVersion: z.literal('story-plan.v1'),
  title: z.string().trim().min(1).max(120),
  logline: productionShortTextSchema,
  durationMs: z.number().int().min(5_000).max(3_600_000),
  aspectRatio: z.enum(['16:9', '9:16', '1:1', '4:3', '3:4', '3:2', '2:3', '21:9']),
  characters: z.array(z.object({
    id: productionIdSchema,
    name: z.string().trim().min(1).max(80),
    role: z.string().trim().min(1).max(120),
    goal: productionShortTextSchema,
    obstacle: productionShortTextSchema,
    stakes: productionShortTextSchema,
  }).strict()).min(1).max(24),
  conflict: productionShortTextSchema,
  stakes: productionShortTextSchema,
  reversal: productionShortTextSchema,
  beats: z.array(z.object({
    id: productionIdSchema,
    range: productionTimeRangeSchema,
    action: productionShortTextSchema,
    purpose: productionShortTextSchema,
    emotionalChange: productionShortTextSchema,
  }).strict()).min(3).max(96),
  ending: productionShortTextSchema,
  dialogueNotes: z.string().trim().max(4_000).default(''),
  visualStyleBaseline: productionShortTextSchema,
  cameraLanguageBaseline: productionShortTextSchema,
  audioBaseline: z.string().trim().max(2_000).default(''),
  productionNotes: z.array(z.string().trim().min(1).max(1_000)).max(48).default([]),
  assumptions: z.array(z.object({
    id: productionIdSchema,
    statement: productionShortTextSchema,
    source: z.enum(['USER', 'AGENT']),
    confirmation: z.enum(['CONFIRMED', 'UNCONFIRMED', 'NOT_REQUIRED']),
  }).strict()).max(48).default([]),
}).strict().superRefine((story, context) => {
  const characterIds = new Set<string>();
  for (const [index, character] of story.characters.entries()) {
    if (characterIds.has(character.id)) context.addIssue({ code: 'custom', message: '人物 id 不能重复', path: ['characters', index, 'id'] });
    characterIds.add(character.id);
  }
  const beatIds = new Set<string>();
  for (const [index, beat] of story.beats.entries()) {
    if (beatIds.has(beat.id)) context.addIssue({ code: 'custom', message: 'beat id 不能重复', path: ['beats', index, 'id'] });
    beatIds.add(beat.id);
    if (beat.range.endMs > story.durationMs) context.addIssue({ code: 'custom', message: 'beat 超出故事总时长', path: ['beats', index, 'range', 'endMs'] });
  }
});
export type StoryPlanV1 = z.infer<typeof storyPlanV1Schema>;

const continuityKeySchema = z.string().trim().min(1).max(120);
const assetSourceSchema = z.object({
  sourceKind: z.enum(['USER_ASSET', 'PROJECT_ASSET', 'CANVAS_NODE', 'GENERATED_ANCHOR']),
  sourceId: productionIdSchema.nullable(),
  facts: z.array(z.string().trim().min(1).max(1_000)).max(32).default([]),
}).strict();

export const assetBibleV1Schema = z.object({
  schemaVersion: z.literal('asset-bible.v1'),
  // Optional without defaults: historical artifacts keep their original hashes.
  // A scene instance is a story occasion, not merely a physical location.
  sceneInstances: z.array(z.object({
    id: productionIdSchema,
    locationId: productionIdSchema,
    name: z.string().trim().min(1).max(120),
    periodLabel: z.string().trim().min(1).max(120),
  }).strict()).min(1).max(192).optional(),
  characters: z.array(z.object({
    id: productionIdSchema,
    continuityKey: continuityKeySchema,
    name: z.string().trim().min(1).max(80),
    identitySource: assetSourceSchema,
    visualDescription: productionShortTextSchema,
    behaviorProfile: z.string().trim().max(2_000).default(''),
    voiceProfile: z.string().trim().max(2_000).default(''),
    needsBaseTurnaround: z.boolean(),
  }).strict()).max(48),
  costumes: z.array(z.object({
    id: productionIdSchema,
    continuityKey: continuityKeySchema,
    name: z.string().trim().min(1).max(120).optional(),
    eraLabel: z.string().trim().min(1).max(80).optional(),
    designMode: z.enum(['scene-designed', 'preserve-source']).optional(),
    retentionReason: z.string().trim().min(1).max(1_000).optional(),
    characterId: productionIdSchema,
    sceneIds: z.array(productionIdSchema).min(1).max(48),
    sceneInstanceIds: z.array(productionIdSchema).min(1).max(192).optional(),
    description: productionShortTextSchema,
    carriedItems: z.array(z.string().trim().min(1).max(240)).max(24).default([]),
    source: assetSourceSchema,
    turnaroundRequired: z.boolean(),
  }).strict()).max(96),
  locations: z.array(z.object({
    id: productionIdSchema,
    continuityKey: continuityKeySchema,
    sceneLocationId: productionIdSchema,
    name: z.string().trim().min(1).max(120),
    location: productionShortTextSchema,
    geo: productionShortTextSchema,
    lighting: productionShortTextSchema,
    axis: productionShortTextSchema,
    ambience: z.string().trim().max(2_000).default(''),
    stateChanges: z.array(z.string().trim().min(1).max(1_000)).max(24).default([]),
  }).strict()).min(1).max(96),
  props: z.array(z.object({
    id: productionIdSchema,
    continuityKey: continuityKeySchema,
    name: z.string().trim().min(1).max(120),
    sceneIds: z.array(productionIdSchema).min(1).max(48),
    crossShot: z.boolean(),
    interactive: z.boolean(),
    closeUp: z.boolean(),
    stateful: z.boolean(),
    fixedStructure: z.string().trim().max(1_000).default(''),
    scale: z.string().trim().max(500).default(''),
    state0: z.string().trim().max(1_000).default(''),
    state1: z.string().trim().max(1_000).default(''),
    triggerAction: z.string().trim().max(1_000).default(''),
  }).strict()).max(192),
  referenceAssignments: z.array(productionReferenceAssignmentSchema).max(256).default([]),
  continuityGraph: z.array(z.object({
    shotId: productionIdSchema,
    continuityKeys: z.array(continuityKeySchema).min(1).max(48),
  }).strict()).max(256),
}).strict().superRefine((bible, context) => {
  const characterIds = new Set(bible.characters.map((entry) => entry.id));
  for (const [field, entries] of [['characters', bible.characters], ['costumes', bible.costumes], ['sceneInstances', bible.sceneInstances ?? []]] as const) {
    const ids = new Set<string>();
    entries.forEach((entry, index) => {
      if (ids.has(entry.id)) context.addIssue({ code: 'custom', message: `${field} id 不能重复`, path: [field, index, 'id'] });
      ids.add(entry.id);
    });
  }
  const keys = new Set<string>();
  const registerKey = (key: string, path: Array<string | number>) => {
    if (keys.has(key)) context.addIssue({ code: 'custom', message: 'continuityKey 不能重复', path });
    keys.add(key);
  };
  bible.characters.forEach((entry, index) => registerKey(entry.continuityKey, ['characters', index, 'continuityKey']));
  bible.costumes.forEach((entry, index) => {
    registerKey(entry.continuityKey, ['costumes', index, 'continuityKey']);
    if (!characterIds.has(entry.characterId)) context.addIssue({ code: 'custom', message: '服装引用的人物不存在', path: ['costumes', index, 'characterId'] });
  });
  bible.locations.forEach((entry, index) => registerKey(entry.continuityKey, ['locations', index, 'continuityKey']));
  bible.props.forEach((entry, index) => {
    registerKey(entry.continuityKey, ['props', index, 'continuityKey']);
    if (entry.stateful && (!entry.state0 || !entry.state1 || !entry.triggerAction || !entry.fixedStructure || !entry.scale)) {
      context.addIssue({ code: 'custom', message: '状态道具必须定义 state0/state1/triggerAction/fixedStructure/scale', path: ['props', index] });
    }
  });
  bible.continuityGraph.forEach((entry, index) => entry.continuityKeys.forEach((key, keyIndex) => {
    if (!keys.has(key)) context.addIssue({ code: 'custom', message: '镜头引用了不存在的 continuityKey', path: ['continuityGraph', index, 'continuityKeys', keyIndex] });
  }));
});
export type AssetBibleV1 = z.infer<typeof assetBibleV1Schema>;

const editBeatSchema = z.object({
  id: productionIdSchema,
  range: productionTimeRangeSchema,
  narrativePurpose: productionShortTextSchema,
  emotionalIntensity: z.number().min(0).max(1),
  informationDensity: z.number().min(0).max(1),
  audioEvents: z.array(z.string().trim().min(1).max(500)).max(16).default([]),
}).strict();

/** Optional until authored; missing values must not imply story or present day. */
export const mvShotPlanningSchema = z.object({
  mode: z.enum(['story', 'performance', 'insert']).optional(),
  storyTime: z.string().trim().min(1).max(120).optional(),
}).strict();

const editShotSlotSchema = z.object({
  shotId: productionIdSchema,
  range: productionTimeRangeSchema,
  beatIds: z.array(productionIdSchema).min(1).max(16),
  entryReason: productionShortTextSchema,
  exitReason: productionShortTextSchema,
  transitionIntent: z.string().trim().max(1_000).default(''),
  durationReason: productionShortTextSchema,
  mv: mvShotPlanningSchema.optional(),
}).strict();

function addCoverageIssues(
  ranges: Array<{ startMs: number; endMs: number }>,
  durationMs: number,
  path: string,
  context: z.RefinementCtx,
): void {
  if (!ranges.length) return;
  if (ranges[0]?.startMs !== 0) context.addIssue({ code: 'custom', message: `${path} 必须从 0 开始`, path: [path, 0, 'range', 'startMs'] });
  for (let index = 1; index < ranges.length; index += 1) {
    if (ranges[index]!.startMs !== ranges[index - 1]!.endMs) {
      context.addIssue({ code: 'custom', message: `${path} 存在空档、重叠或顺序错误`, path: [path, index, 'range', 'startMs'] });
    }
  }
  if (ranges.at(-1)?.endMs !== durationMs) {
    context.addIssue({ code: 'custom', message: `${path} 必须精确覆盖总时长`, path: [path, ranges.length - 1, 'range', 'endMs'] });
  }
}

export const editPlanV1Schema = z.object({
  schemaVersion: z.literal('edit-plan.v1'),
  totalDurationMs: z.number().int().min(5_000).max(3_600_000),
  timebase: z.object({ unit: z.literal('MILLISECOND'), ticksPerSecond: z.literal(1_000) }).strict(),
  beats: z.array(editBeatSchema).min(1).max(256),
  shots: z.array(editShotSlotSchema).min(1).max(256),
  energyCurveNotes: productionTextSchema,
  masterMusicPolicy: z.enum(['GENERATE_IN_MODEL', 'ADD_IN_POST', 'NONE']),
  rhythmNotes: productionTextSchema,
}).strict().superRefine((edit, context) => {
  addCoverageIssues(edit.beats.map((entry) => entry.range), edit.totalDurationMs, 'beats', context);
  addCoverageIssues(edit.shots.map((entry) => entry.range), edit.totalDurationMs, 'shots', context);
  const beatIds = new Set(edit.beats.map((entry) => entry.id));
  const shotIds = new Set<string>();
  edit.shots.forEach((shot, index) => {
    if (shotIds.has(shot.shotId)) context.addIssue({ code: 'custom', message: 'shotId 不能重复', path: ['shots', index, 'shotId'] });
    shotIds.add(shot.shotId);
    shot.beatIds.forEach((beatId, beatIndex) => {
      if (!beatIds.has(beatId)) context.addIssue({ code: 'custom', message: '镜头引用了不存在的 beat', path: ['shots', index, 'beatIds', beatIndex] });
    });
  });
});
export type EditPlanV1 = z.infer<typeof editPlanV1Schema>;

const shotStateSchema = z.object({
  locationId: productionIdSchema,
  characterStates: z.array(z.object({ characterId: productionIdSchema, state: productionShortTextSchema }).strict()).max(48),
  propStates: z.array(z.object({ continuityKey: continuityKeySchema, state: productionShortTextSchema }).strict()).max(96),
  screenDirection: z.string().trim().max(500).default(''),
}).strict();

export const shotPlanV1Schema = z.object({
  schemaVersion: z.literal('shot-plan.v1'),
  shotId: productionIdSchema,
  order: z.number().int().positive(),
  editRange: productionTimeRangeSchema,
  editDurationMs: z.number().int().min(400).max(15_000),
  generationDurationMs: z.number().int().min(5_000).max(15_000),
  sourceRange: productionTimeRangeSchema,
  narrativePurpose: productionShortTextSchema,
  locationId: productionIdSchema,
  characterIds: z.array(productionIdSchema).max(48),
  sceneInstanceId: productionIdSchema.optional(),
  characterLooks: z.array(z.object({
    characterId: productionIdSchema,
    costumeId: productionIdSchema,
  }).strict()).max(48).optional(),
  continuityKeys: z.array(continuityKeySchema).min(1).max(48),
  firstFrameBlocking: productionShortTextSchema,
  generationTiming: z.array(z.object({
    range: productionTimeRangeSchema,
    action: productionShortTextSchema,
  }).strict()).min(1).max(24),
  action: productionShortTextSchema,
  camera: z.object({
    mode: z.enum(['LOCKED', 'MOVE']),
    primaryMove: productionShortTextSchema,
    framing: productionShortTextSchema,
    axisRule: productionShortTextSchema,
  }).strict(),
  performance: z.string().trim().max(2_000).default(''),
  dialogue: z.string().trim().max(4_000).default(''),
  audio: z.string().trim().max(2_000).default(''),
  startState: shotStateSchema,
  endState: shotStateSchema,
  stableEndingMs: z.number().int().min(0).max(1_000).default(0),
  mv: mvShotSchema.optional(),
  audioSlice: audioSliceSpecSchema.optional(),
  keyframe: z.object({ required: z.boolean(), reason: z.string().trim().max(1_000) }).strict().optional(),
  cameraPreview: z.object({ required: z.boolean(), reason: z.string().trim().max(1_000) }).strict(),
}).strict().superRefine((shot, context) => {
  if (shot.characterLooks) {
    const boundCharacters = new Set<string>();
    shot.characterLooks.forEach((entry, index) => {
      if (!shot.characterIds.includes(entry.characterId)) context.addIssue({ code: 'custom', message: '造型绑定的人物不在本镜出场人物中', path: ['characterLooks', index, 'characterId'] });
      if (boundCharacters.has(entry.characterId)) context.addIssue({ code: 'custom', message: '同一镜头人物只能绑定一套造型', path: ['characterLooks', index, 'characterId'] });
      boundCharacters.add(entry.characterId);
    });
  }
  if (shot.editRange.endMs - shot.editRange.startMs !== shot.editDurationMs) {
    context.addIssue({ code: 'custom', message: 'editDurationMs 必须等于成片镜头时间范围', path: ['editDurationMs'] });
  }
  if (shot.sourceRange.endMs > shot.generationDurationMs) {
    context.addIssue({ code: 'custom', message: 'sourceRange 不能超出生成母片时长', path: ['sourceRange', 'endMs'] });
  }
  if (shot.sourceRange.endMs - shot.sourceRange.startMs !== shot.editDurationMs) {
    context.addIssue({ code: 'custom', message: 'sourceRange 取用长度必须等于成片镜头时长', path: ['sourceRange'] });
  }
  if (shot.stableEndingMs > shot.editDurationMs) {
    context.addIssue({ code: 'custom', message: '稳定终态不能长于成片镜头', path: ['stableEndingMs'] });
  }
  if (shot.audioSlice && shot.audioSlice.endMs - shot.audioSlice.startMs !== shot.generationDurationMs) context.addIssue({ code: 'custom', message: '音频参考必须覆盖生成母片', path: ['audioSlice'] });
  if (shot.mv?.mode === 'performance' && !shot.audioSlice) context.addIssue({ code: 'custom', message: '演唱镜头必须指定真实原曲切片', path: ['audioSlice'] });
  const relativeRanges = shot.generationTiming.map((entry) => entry.range);
  addCoverageIssues(relativeRanges, shot.generationDurationMs, 'generationTiming', context);
  if (shot.camera.mode === 'LOCKED' && !/固定|静止|locked|static/iu.test(shot.camera.primaryMove)) {
    context.addIssue({ code: 'custom', message: '固定机位的 primaryMove 必须明确无运镜', path: ['camera', 'primaryMove'] });
  }
  if (shot.cameraPreview.required && !shot.cameraPreview.reason) {
    context.addIssue({ code: 'custom', message: '需要 camera preview 时必须说明原因', path: ['cameraPreview', 'reason'] });
  }
  if (shot.keyframe?.required && !shot.keyframe.reason) context.addIssue({ code: 'custom', message: '需要关键帧时必须说明构图或连续性原因', path: ['keyframe', 'reason'] });
});
export type ShotPlanV1 = z.infer<typeof shotPlanV1Schema>;

const promptReferenceSchema = productionReferenceAssignmentSchema.extend({
  /** @deprecated Compiler-owned in v1. Accepted only for backwards-compatible artifact parsing. */
  targetToken: z.string().trim().min(1).max(120).optional(),
}).strict();

export const imagePromptPackageV1Schema = z.object({
  schemaVersion: z.literal('prompt-package.image.v1'),
  mediaType: z.literal('IMAGE'),
  shotId: productionIdSchema.nullable(),
  nodeStableKey: productionIdSchema,
  providerConfigId: productionIdSchema.nullable(),
  modelId: z.string().trim().min(1).max(255).nullable(),
  purpose: productionShortTextSchema,
  scene: productionShortTextSchema,
  subjects: productionTextSchema,
  details: productionTextSchema,
  composition: productionShortTextSchema,
  camera: productionShortTextSchema,
  lighting: productionShortTextSchema,
  color: productionShortTextSchema,
  constraints: z.array(z.string().trim().min(1).max(1_000)).min(1).max(48),
  references: z.array(promptReferenceSchema).max(48),
  size: z.enum(['auto', '1:1', '3:2', '2:3', '4:3', '3:4', '5:4', '4:5', '16:9', '9:16', '2:1', '1:2', '21:9', '9:21']),
  resolution: z.enum(['1k', '2k', '4k']),
  generationCount: z.number().int().min(1).max(10),
  authoredPrompt: productionTextSchema,
}).strict();
export type ImagePromptPackageV1 = z.infer<typeof imagePromptPackageV1Schema>;

export const minimaxH3SectionsSchema = z.object({
  subject_definitions: productionTextSchema,
  summary: productionTextSchema,
  retention_analysis: productionTextSchema,
  detailed_description: productionTextSchema,
  overall_soundscape: productionTextSchema,
  non_diegetic_music: productionTextSchema,
}).strict();
export type MinimaxH3Sections = z.infer<typeof minimaxH3SectionsSchema>;

export const videoPromptPackageV1Schema = z.object({
  schemaVersion: z.literal('prompt-package.video.v1'),
  mediaType: z.literal('VIDEO'),
  shotId: productionIdSchema,
  nodeStableKey: productionIdSchema,
  provider: z.enum(['comfyui', 'autodl', 'libtv', 'wan', 'scail']),
  modelId: z.string().trim().min(1).max(255),
  aspectRatio: z.enum(['16:9', '9:16', '1:1', '4:3', '3:4', '3:2', '2:3', '21:9']),
  resolution: z.enum(['480p', '720p', '768p', '1080p']),
  generationDurationMs: z.number().int().min(5_000).max(15_000),
  generationCount: z.number().int().min(1).max(10),
  references: z.array(promptReferenceSchema).min(1).max(48),
  authoredPrompt: productionTextSchema,
  sections: minimaxH3SectionsSchema,
}).strict();
export type VideoPromptPackageV1 = z.infer<typeof videoPromptPackageV1Schema>;

export const promptPackageV1Schema = z.discriminatedUnion('mediaType', [imagePromptPackageV1Schema, videoPromptPackageV1Schema]);
export type PromptPackageV1 = z.infer<typeof promptPackageV1Schema>;

const artifactEnvelopeBase = {
  id: productionIdSchema,
  planId: productionIdSchema,
  sessionId: productionIdSchema,
  artifactVersion: z.number().int().positive(),
  status: productionArtifactStatusSchema,
  authorRole: productionRoleSchema,
  authorThreadId: productionIdSchema,
  assignmentId: productionIdSchema.nullable().optional(),
  basedOn: z.array(z.object({ artifactId: productionIdSchema, contentHash: productionHashSchema }).strict()).max(256),
  contentHash: productionHashSchema,
  createdAt: z.string().datetime(),
  acceptedAt: z.string().datetime().nullable(),
  invalidatedAt: z.string().datetime().nullable(),
  invalidationReason: z.string().trim().max(1_000).nullable(),
} as const;

function artifactSchema<K extends ProductionArtifactKind, V extends string, S extends z.ZodType>(kind: K, version: V, content: S) {
  return z.object({
    ...artifactEnvelopeBase,
    kind: z.literal(kind),
    schemaVersion: z.literal(version),
    content,
  }).strict().superRefine((artifact, context) => {
    if (artifact.status === 'ACCEPTED' && !artifact.acceptedAt) context.addIssue({ code: 'custom', message: '已采纳 Artifact 必须有 acceptedAt', path: ['acceptedAt'] });
    if (artifact.status === 'INVALIDATED' && (!artifact.invalidatedAt || !artifact.invalidationReason)) {
      context.addIssue({ code: 'custom', message: '失效 Artifact 必须有时间与原因', path: ['invalidatedAt'] });
    }
  });
}

export const storyArtifactV1Schema = artifactSchema('STORY', 'story-plan.v1', storyPlanV1Schema);
export const assetBibleArtifactV1Schema = artifactSchema('ASSET_BIBLE', 'asset-bible.v1', assetBibleV1Schema);
export const editPlanArtifactV1Schema = artifactSchema('EDIT_PLAN', 'edit-plan.v1', editPlanV1Schema);
export const shotPlanArtifactV1Schema = artifactSchema('SHOT_PLAN', 'shot-plan.v1', shotPlanV1Schema);
export const promptPackageArtifactV1Schema = artifactSchema('PROMPT_PACKAGE', 'prompt-package.v1', promptPackageV1Schema);
export const productionArtifactV1Schema = z.union([
  storyArtifactV1Schema,
  assetBibleArtifactV1Schema,
  editPlanArtifactV1Schema,
  shotPlanArtifactV1Schema,
  promptPackageArtifactV1Schema,
]);
export type ProductionArtifactV1 = z.infer<typeof productionArtifactV1Schema>;

export const reviewSeveritySchema = z.enum(['BLOCKER', 'MAJOR', 'MINOR']);
export const reviewVerdictSchema = z.enum(['PASS', 'PASS_WITH_WARNINGS', 'CHANGES_REQUIRED']);
export const reviewTypeSchema = z.enum(['STORY', 'ASSET', 'EDIT', 'SHOT', 'PROMPT', 'FINAL_PREFLIGHT']);

export const reviewIssueSchema = z.object({
  id: productionIdSchema,
  severity: reviewSeveritySchema,
  code: z.string().trim().min(1).max(100),
  message: productionShortTextSchema,
  targetPath: z.string().trim().min(1).max(500),
  suggestedFix: z.string().trim().max(2_000).nullable(),
}).strict();
export type ReviewIssue = z.infer<typeof reviewIssueSchema>;

export const reviewReportSchema = z.object({
  id: productionIdSchema,
  planId: productionIdSchema,
  targetArtifactId: productionIdSchema,
  targetContentHash: productionHashSchema,
  reviewType: reviewTypeSchema,
  reviewerRole: z.literal('CRITIC'),
  reviewerThreadId: productionIdSchema,
  verdict: reviewVerdictSchema,
  issues: z.array(reviewIssueSchema).max(256),
  createdAt: z.string().datetime(),
}).strict().superRefine((review, context) => {
  const hasBlockingIssue = review.issues.some((issue) => issue.severity === 'BLOCKER' || issue.severity === 'MAJOR');
  if (review.verdict === 'PASS' && review.issues.length) context.addIssue({ code: 'custom', message: 'PASS 不能包含问题', path: ['issues'] });
  if (review.verdict === 'CHANGES_REQUIRED' && !hasBlockingIssue) context.addIssue({ code: 'custom', message: 'CHANGES_REQUIRED 必须包含 Blocker 或 Major', path: ['issues'] });
});
export type ReviewReport = z.infer<typeof reviewReportSchema>;

export const issueDispositionSchema = z.object({
  reviewId: productionIdSchema,
  issueId: productionIdSchema,
  decision: z.enum(['RESOLVED', 'ACCEPTED', 'WAIVED']),
  reason: productionShortTextSchema,
  resolvedByArtifactId: productionIdSchema.nullable(),
  resolvedByContentHash: productionHashSchema.nullable(),
  decidedByThreadId: productionIdSchema,
  decidedAt: z.string().datetime(),
}).strict().superRefine((disposition, context) => {
  if (disposition.decision === 'RESOLVED' && (!disposition.resolvedByArtifactId || !disposition.resolvedByContentHash)) {
    context.addIssue({ code: 'custom', message: 'RESOLVED 必须绑定修订后的 Artifact', path: ['resolvedByArtifactId'] });
  }
});
export type IssueDisposition = z.infer<typeof issueDispositionSchema>;

export const planApprovalSchema = z.object({
  id: productionIdSchema,
  planId: productionIdSchema,
  targetKind: z.enum(['STORY', 'DESTRUCTIVE_PREVIEW', 'REGENERATION']),
  targetId: productionIdSchema,
  targetHash: productionHashSchema,
  decision: z.enum(['APPROVED', 'REJECTED']),
  userId: productionIdSchema,
  createdAt: z.string().datetime(),
}).strict();
export type PlanApproval = z.infer<typeof planApprovalSchema>;

export const productionPlanV1Schema = z.object({
  schemaVersion: z.literal('production-plan.v1'),
  id: productionIdSchema,
  revision: z.number().int().positive(),
  sessionId: productionIdSchema,
  projectId: productionIdSchema,
  canvasId: productionIdSchema,
  state: productionPlanStateSchema,
  request: z.object({
    originalPrompt: z.string().trim().min(1).max(20_000),
    userDirectiveHash: productionHashSchema,
    referencedNodeIds: z.array(productionIdSchema).max(40),
    targetDurationMs: z.number().int().min(5_000).max(3_600_000).nullable(),
    aspectRatio: z.enum(['16:9', '9:16', '1:1', '4:3', '3:4', '3:2', '2:3', '21:9']).nullable(),
    requestedProvider: z.enum(['comfyui', 'autodl', 'libtv', 'wan', 'scail']).nullable(),
  }).strict(),
  baseline: z.object({
    canvasRevision: z.number().int().nonnegative(),
    settingsRevision: z.number().int().nonnegative(),
    graphHash: productionHashSchema,
    capabilityRevision: z.string().trim().min(1).max(128),
  }).strict(),
  routing: roleAssignmentPlanSchema,
  artifacts: z.object({
    storyId: productionIdSchema.nullable(),
    assetBibleId: productionIdSchema.nullable(),
    editPlanId: productionIdSchema.nullable(),
    shotPlanIds: z.array(productionIdSchema).max(256),
    promptPackageIds: z.array(productionIdSchema).max(512),
  }).strict(),
  approvalIds: z.array(productionIdSchema).max(64),
  reviewIds: z.array(productionIdSchema).max(512),
  issueDispositions: z.array(issueDispositionSchema).max(512),
  planHash: productionHashSchema,
}).strict().superRefine((plan, context) => {
  const uniqueCollections = [
    ['shotPlanIds', plan.artifacts.shotPlanIds],
    ['promptPackageIds', plan.artifacts.promptPackageIds],
    ['approvalIds', plan.approvalIds],
    ['reviewIds', plan.reviewIds],
  ] as const;
  for (const [name, values] of uniqueCollections) {
    if (new Set(values).size !== values.length) context.addIssue({ code: 'custom', message: `${name} 不能重复`, path: [name] });
  }
});
export type ProductionPlanV1 = z.infer<typeof productionPlanV1Schema>;

export const productionProviderCapabilitySchema = z.object({
  provider: z.enum(['comfyui', 'autodl', 'libtv', 'wan', 'scail']),
  modelId: z.string().trim().min(1).max(255),
  revision: z.string().trim().min(1).max(128),
  minDurationMs: z.number().int().positive(),
  maxDurationMs: z.number().int().positive(),
  supportedDurationMs: z.array(z.number().int().positive()).max(60).nullable(),
  aspectRatios: z.array(z.enum(['16:9', '9:16', '1:1', '4:3', '3:4', '3:2', '2:3', '21:9'])).min(1),
  resolutions: z.array(z.enum(['480p', '720p', '768p', '1080p'])).min(1),
  maxImages: z.number().int().nonnegative(),
  maxVideos: z.number().int().nonnegative(),
  maxAudio: z.number().int().nonnegative(),
  imageRequired: z.boolean(),
  referenceRoles: z.array(productionReferenceRoleSchema).min(1),
  // Optional: older persisted capability snapshots keep their original hashes.
  // Prompt-conditioned endpoints do not imply dedicated pixel-lock inputs.
  promptFirstFrame: z.boolean().optional(),
  promptLastFrame: z.boolean().optional(),
  strictFirstFrame: z.boolean(),
  strictLastFrame: z.boolean(),
  motionReference: z.boolean(),
  audioContinuation: z.boolean(),
  mediaOrdering: z.enum(['EDGE_ORDER', 'EXPLICIT_SLOT']),
}).strict().refine((capability) => capability.maxDurationMs >= capability.minDurationMs, {
  message: 'maxDurationMs 必须大于等于 minDurationMs', path: ['maxDurationMs'],
});
export type ProductionProviderCapability = z.infer<typeof productionProviderCapabilitySchema>;

export const productionGateSeveritySchema = z.enum(['BLOCKER', 'WARNING']);
export const productionGateIssueSchema = z.object({
  gate: z.enum(['SCHEMA', 'APPROVAL', 'ROLE_COMPLETION', 'TEMPORAL', 'CONTINUITY', 'PROMPT', 'PROVIDER', 'REVIEW', 'COMPILE', 'COMMIT_SAFETY']),
  severity: productionGateSeveritySchema,
  code: z.string().trim().min(1).max(100),
  message: productionShortTextSchema,
  artifactId: productionIdSchema.nullable(),
  targetPath: z.string().trim().max(500).nullable(),
  suggestedFix: z.string().trim().max(2_000).nullable(),
}).strict();
export type ProductionGateIssue = z.infer<typeof productionGateIssueSchema>;

export const productionGateResultSchema = z.object({
  valid: z.boolean(),
  issues: z.array(productionGateIssueSchema).max(1_000),
}).strict().superRefine((result, context) => {
  const blockers = result.issues.some((issue) => issue.severity === 'BLOCKER');
  if (result.valid === blockers) context.addIssue({ code: 'custom', message: 'valid 必须与 blocker 状态一致', path: ['valid'] });
});
export type ProductionGateResult = z.infer<typeof productionGateResultSchema>;

export const productionPlanSummarySchema = z.object({
  planId: productionIdSchema,
  revision: z.number().int().positive(),
  state: productionPlanStateSchema,
  profile: productionWorkflowProfileSchema,
  planHash: productionHashSchema,
  roleStatuses: z.array(z.object({ role: productionRoleSchema, status: productionAssignmentStatusSchema }).strict()).max(16),
  artifacts: z.array(z.object({ id: productionIdSchema, kind: productionArtifactKindSchema, version: z.number().int().positive(), status: productionArtifactStatusSchema }).strict()).max(1_000),
  gateResult: productionGateResultSchema.nullable(),
  totalDurationMs: z.number().int().nonnegative().nullable(),
  shotCount: z.number().int().nonnegative(),
}).strict();
export type ProductionPlanSummary = z.infer<typeof productionPlanSummarySchema>;
