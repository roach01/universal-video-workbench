import { z } from 'zod';
import { videoIntegrationOptionsSchema } from './video-integrations.js';
export * from './video-integrations.js';
import { audioSliceSpecSchema, mvShotPlanningSchema, mvShotSchema, parseH3Sections, serializeH3Sections, videoFrameSourceSchema } from './mv.js';
export * from './mv.js';
// Preserved only to read provenance on existing canvas nodes.
const productionHashSchema = z.string().regex(/^[a-f0-9]{64}$/u, '必须是小写 SHA-256');

export * from './canonical-json.js';

export const textProviderKindSchema = z.enum(['deepseek', 'openai-compatible']);
export type TextProviderKind = z.infer<typeof textProviderKindSchema>;
export const textModelIdSchema = z.string().trim().min(1).max(255);

export const imageQualitySchema = z.enum(['low', 'medium', 'high', 'xhigh', 'max', 'auto']);
export type ImageQuality = z.infer<typeof imageQualitySchema>;
export const APIMART_IMAGE_MODEL = 'gpt-image-2.5-ext';
export const apiMartImageVersionSchema = z.enum(['flare', 'sunburst']);
export type ApiMartImageVersion = z.infer<typeof apiMartImageVersionSchema>;
export const APIMART_IMAGE_SIZES = ['auto', '1:1', '16:9', '9:16', '4:3', '3:4', '3:2', '2:3', '5:4', '4:5', '21:9'] as const;

export function normalizeApiMartImageConfig(config: Record<string, unknown>): Record<string, unknown> {
  const { quality: _quality, ...rest } = config;
  return {
    ...rest,
    imageModelId: APIMART_IMAGE_MODEL,
    imageVersion: config.imageVersion === 'sunburst' || (!config.imageVersion && config.imageModelId === 'gpt-image-2.5-sunburst') ? 'sunburst' : 'flare',
    ...(typeof config.size === 'string' && !(APIMART_IMAGE_SIZES as readonly string[]).includes(config.size) ? { size: 'auto' } : {}),
  };
}

export const promptOptimizerTargetSchema = z.enum(['minimax-h3']);
export type PromptOptimizerTarget = z.infer<typeof promptOptimizerTargetSchema>;
export const promptReferenceRoleSchema = z.enum(['context', 'subject', 'first-frame', 'last-frame', 'keyframe', 'style', 'scene', 'motion', 'audio', 'reference']);
export type PromptReferenceRole = z.infer<typeof promptReferenceRoleSchema>;

export function normalizeComfyUiReferenceRole(role: PromptReferenceRole): PromptReferenceRole {
  // Ref2VA accepts first/last-frame roles through Picture definitions even
  // though the transport uses the same reference-image slots for all images.
  return role;
}

export function normalizeComfyUiOmniReferencePrompt(value: string): string {
  // Preserve authored temporal anchors. MiniMax's full-reference guide §2.2
  // and §5.3 explicitly support a Picture as an opening or ending frame.
  return value.trim();
}

export const videoProviderSchema = z.enum(['comfyui', 'autodl', 'libtv', 'wan', 'scail']);
export type VideoProvider = z.infer<typeof videoProviderSchema>;
export const comfyUiVideoModeSchema = z.enum(['draw', 'replay']);
export type ComfyUiVideoMode = z.infer<typeof comfyUiVideoModeSchema>;
export const autoDlModelSchema = z.enum([
  'minimax_h3_z0901',
  'minimax_h3_image_audio_to_video_v2_15s',
  'minimax_h3_lightx2v_v5_15s',
  'minimax_h3_lightx2v_v5',
]);
export type AutoDlModel = z.infer<typeof autoDlModelSchema>;
export const AUTO_DL_DEFAULT_MODEL: AutoDlModel = 'minimax_h3_lightx2v_v5_15s';
export interface AutoDlModelCapability {
  label: string;
  maxImages: number;
  maxAudio: number;
  imageRequired: boolean;
  minDurationSeconds: 1 | 5;
  maxDurationSeconds: 10 | 15;
  resolutions: Array<'480p' | '768p' | '1080p' | '1440p'>;
  aspectRatios: Array<'16:9' | '9:16' | '1:1'>;
}
export const AUTO_DL_MODEL_CAPABILITIES: Record<AutoDlModel, AutoDlModelCapability> = {
  // Text-to-video only. The workflow's own registry (GET /api/v1/comfyui/workflows/
  // minimax_h3_z0901) publishes these rules: prompt 1–10000 chars, duration 1–15,
  // seed 1–999999999999999, and the eight resolution labels measured on 2026-09-22.
  minimax_h3_z0901: {
    label: 'H3 文生视频（高质量创意直出）', maxImages: 0, maxAudio: 0, imageRequired: false,
    minDurationSeconds: 1, maxDurationSeconds: 15,
    resolutions: ['480p', '768p', '1080p', '1440p'], aspectRatios: ['16:9', '9:16'],
  },
  minimax_h3_image_audio_to_video_v2_15s: {
    label: 'H3 多图多音频生视频 15 秒', maxImages: 9, maxAudio: 3, imageRequired: false,
    minDurationSeconds: 5, maxDurationSeconds: 15, resolutions: ['480p', '768p'], aspectRatios: ['16:9', '9:16'],
  },
  minimax_h3_lightx2v_v5_15s: {
    label: 'H3 多图生视频 15 秒', maxImages: 9, maxAudio: 0, imageRequired: true,
    minDurationSeconds: 5, maxDurationSeconds: 15, resolutions: ['480p', '768p'], aspectRatios: ['16:9', '9:16', '1:1'],
  },
  minimax_h3_lightx2v_v5: {
    label: 'H3 多图参考生视频', maxImages: 9, maxAudio: 0, imageRequired: true,
    minDurationSeconds: 5, maxDurationSeconds: 10, resolutions: ['480p', '768p', '1080p'], aspectRatios: ['16:9', '9:16', '1:1'],
  },
};
// AutoDL's H3 workflows name resolutions with their own vocabulary and publish
// the exact output size in the label. The workbench resolution stays the user's
// quality tier; this table maps it to the provider label and the real pixels.
export type AutoDlResolutionPreset = '480p' | '768p' | '1088p' | '1440p';
type AutoDlAspectRatio = '16:9' | '9:16' | '1:1';
interface AutoDlResolvedResolution {
  dimensions: { width: number; height: number };
  // Bare AutoDL label, e.g. `768p横`; `与size() 组成 768p横(1344*768)`.
  label: string;
}
const AUTO_DL_RESOLUTIONS: Record<AutoDlResolutionPreset, Record<AutoDlAspectRatio, AutoDlResolvedResolution>> = {
  '480p': {
    '16:9': { dimensions: { width: 864, height: 480 }, label: '480p横' },
    '9:16': { dimensions: { width: 480, height: 864 }, label: '480p竖' },
    '1:1': { dimensions: { width: 480, height: 480 }, label: '480p(1:1)' },
  },
  '768p': {
    '16:9': { dimensions: { width: 1344, height: 768 }, label: '768p横' },
    '9:16': { dimensions: { width: 768, height: 1344 }, label: '768p竖' },
    '1:1': { dimensions: { width: 768, height: 768 }, label: '768p(1:1)' },
  },
  // AutoDL publishes H3's 2 MP tier as 1088p; the workbench labels it 1080p.
  '1088p': {
    '16:9': { dimensions: { width: 1920, height: 1088 }, label: '1088p横' },
    '9:16': { dimensions: { width: 1088, height: 1920 }, label: '1088p竖' },
    '1:1': { dimensions: { width: 1088, height: 1088 }, label: '1088p(1:1)' },
  },
  '1440p': {
    '16:9': { dimensions: { width: 2560, height: 1440 }, label: '1440p横' },
    '9:16': { dimensions: { width: 1440, height: 2560 }, label: '1440p竖' },
    '1:1': { dimensions: { width: 1440, height: 1440 }, label: '1440p(1:1)' },
  },
};
function autoDlResolutionPreset(capability: AutoDlModelCapability, resolution: VideoResolution): AutoDlResolutionPreset {
  if (resolution === '720p') throw new Error('AutoDL 不支持 720p');
  // H3 publishes 1088p at the 2 MP tier; the workbench labels that tier 1080p.
  return (resolution === '1080p' ? '1088p' : resolution) as AutoDlResolutionPreset;
}
function autoDlAspectRatio(aspectRatio: VideoAspectRatio): AutoDlAspectRatio {
  if (aspectRatio === '16:9' || aspectRatio === '9:16' || aspectRatio === '1:1') return aspectRatio;
  throw new Error(`AutoDL 不支持 ${aspectRatio} 画幅`);
}
export function autoDlWorkflowLabelsOutputSize(model: AutoDlModel): boolean {
  // The text-to-video workflow publishes each resolution as `480p竖(480*864)`
  // and rejects the bare label; the image workflows take `768p横`.
  return model === 'minimax_h3_z0901';
}
export interface AutoDlVideoOutput {
  aspectRatio: AutoDlAspectRatio;
  resolution: VideoResolution;
  dimensions: { width: number; height: number };
  // Label sent to AutoDL for this exact node setting.
  providerLabel: string;
  // The workflow's own megapixel tier for this label, as published in input_rules.
  providerMegapixels: number;
}
const AUTO_DL_RESOLUTION_MEGAPIXELS: Record<AutoDlResolutionPreset, number> = { '480p': 0.4, '768p': 0.98, '1088p': 2, '1440p': 3.55 };
export function autoDlVideoOutput(
  capability: AutoDlModelCapability,
  aspectRatio: VideoAspectRatio,
  resolution: VideoResolution,
  options: { labelledOutputSize?: boolean } = {},
): AutoDlVideoOutput {
  const effectiveAspect = autoDlAspectRatio(aspectRatio);
  if (!capability.resolutions.includes(resolution as AutoDlModelCapability['resolutions'][number])) {
    throw new Error(`AutoDL 模型不支持 ${resolution}`);
  }
  const preset = autoDlResolutionPreset(capability, resolution);
  const resolved = AUTO_DL_RESOLUTIONS[preset][effectiveAspect];
  const providerLabel = autoDlResolutionLabel(effectiveAspect, resolution, options.labelledOutputSize === undefined ? {} : { labelledOutputSize: options.labelledOutputSize });
  return { aspectRatio: effectiveAspect, resolution, dimensions: resolved.dimensions, providerLabel, providerMegapixels: AUTO_DL_RESOLUTION_MEGAPIXELS[preset] };
}
export const libTvModelSchema = z.string().trim().min(1).max(200);
export type LibTvModel = z.infer<typeof libTvModelSchema>;
export const videoAspectRatioSchema = z.enum(['16:9', '9:16', '1:1', '4:3', '3:4', '3:2', '2:3', '21:9']);
export type VideoAspectRatio = z.infer<typeof videoAspectRatioSchema>;
export const videoResolutionSchema = z.enum(['480p', '720p', '768p', '1080p', '1440p']);
export type VideoResolution = z.infer<typeof videoResolutionSchema>;
export const videoDurationSecondsSchema = z.number().int().min(5).max(15);
export const mediaGenerationCountSchema = z.number().int().min(1).max(10);
export type MediaGenerationCount = z.infer<typeof mediaGenerationCountSchema>;
export const VIDEO_RESOLUTION_MEGAPIXELS: Record<VideoResolution, number> = { '480p': 0.4, '720p': 0.9, '768p': 1.0, '1080p': 2.1, '1440p': 3.55 };
export function autoDlVideoDimensions(aspectRatio: VideoAspectRatio, resolution: VideoResolution): { width: number; height: number } {
  if (resolution === '720p') throw new Error('AutoDL 不支持 720p');
  const shortEdge = Number.parseInt(resolution, 10);
  if (aspectRatio === '1:1') return { width: shortEdge, height: shortEdge };
  const longEdge = resolution === '480p' ? 864 : resolution === '768p' ? 1344 : 1920;
  if (aspectRatio === '16:9') return { width: longEdge, height: shortEdge };
  if (aspectRatio === '9:16') return { width: shortEdge, height: longEdge };
  throw new Error(`AutoDL 不支持 ${aspectRatio} 画幅`);
}
export function autoDlResolutionLabel(
  aspectRatio: VideoAspectRatio,
  resolution: VideoResolution,
  options: { labelledOutputSize?: boolean } = {},
): string {
  const effectiveAspect = autoDlAspectRatio(aspectRatio);
  const preset = resolution === '1080p' ? '1088p' : resolution;
  if (!(preset in AUTO_DL_RESOLUTIONS)) throw new Error(`AutoDL 不支持 ${resolution}`);
  const { dimensions, label } = AUTO_DL_RESOLUTIONS[preset as AutoDlResolutionPreset][effectiveAspect];
  // Some workflows publish the output size inside the label itself, e.g.
  // `1440p竖(1440*2560)`; others accept the bare `768p横` form.
  return options.labelledOutputSize ? `${label}(${dimensions.width}*${dimensions.height})` : label;
}
export const VIDEO_ASPECT_RATIO_COMFYUI_VALUES: Record<VideoAspectRatio, string> = {
  '16:9': '16:9 (Widescreen)',
  '9:16': '9:16 (Portrait Widescreen)',
  '1:1': '1:1 (Square)',
  '4:3': '4:3 (Standard)',
  '3:4': '3:4 (Portrait Standard)',
  '3:2': '3:2 (Photo)',
  '2:3': '2:3 (Portrait Photo)',
  '21:9': '21:9 (Ultrawide)',
};
const VIDEO_ASPECT_RATIO_COMPONENTS: Record<VideoAspectRatio, readonly [number, number]> = {
  '16:9': [16, 9],
  '9:16': [9, 16],
  '1:1': [1, 1],
  '4:3': [4, 3],
  '3:4': [3, 4],
  '3:2': [3, 2],
  '2:3': [2, 3],
  '21:9': [21, 9],
};

export function videoDimensions(aspectRatio: VideoAspectRatio, resolution: VideoResolution, multiple = 32): { width: number; height: number } {
  const [widthRatio, heightRatio] = VIDEO_ASPECT_RATIO_COMPONENTS[videoAspectRatioSchema.parse(aspectRatio)];
  const totalPixels = VIDEO_RESOLUTION_MEGAPIXELS[videoResolutionSchema.parse(resolution)] * 1024 * 1024;
  const scale = Math.sqrt(totalPixels / (widthRatio * heightRatio));
  return {
    width: Math.round(widthRatio * scale / multiple) * multiple,
    height: Math.round(heightRatio * scale / multiple) * multiple,
  };
}

export const assetKindSchema = z.enum(['image', 'audio', 'video']);
export type AssetKind = z.infer<typeof assetKindSchema>;

export const idSchema = z.string().min(1).max(128);
export const emailSchema = z.string().trim().toLowerCase().email().max(191);

export const COMFYUI_MAX_SAFE_SEED = (2 ** 50) - 1;
export const comfyUiSeedValueSchema = z.object({
  nodeId: z.string().min(1).max(128),
  inputName: z.string().min(1).max(128),
  value: z.number().int().min(0).max(COMFYUI_MAX_SAFE_SEED),
});
export type ComfyUiSeedValue = z.infer<typeof comfyUiSeedValueSchema>;
export const comfyUiSeedValuesSchema = z.array(comfyUiSeedValueSchema).max(64);
export const comfyUiVideoGenerationMetadataSchema = z.object({
  provider: z.literal('comfyui'),
  mode: comfyUiVideoModeSchema,
  drawIndex: z.number().int().min(1).max(10),
  seeds: comfyUiSeedValuesSchema,
  sourceAssetId: idSchema.optional(),
});
export type ComfyUiVideoGenerationMetadata = z.infer<typeof comfyUiVideoGenerationMetadataSchema>;
export const comfyUiVideoAssetMetadataSchema = z.object({
  comfyUiGeneration: comfyUiVideoGenerationMetadataSchema,
}).passthrough();

export const canvasNodeNameModeSchema = z.enum(['auto', 'manual']);
export type CanvasNodeNameMode = z.infer<typeof canvasNodeNameModeSchema>;
export const canvasImageProductionRoleSchema = z.enum([
  'character.turnaround',
  'character-costume.turnaround',
  'prop.turnaround',
  'scene.anchor',
  'shot.keyframe',
]);
export type CanvasImageProductionRole = z.infer<typeof canvasImageProductionRoleSchema>;
export const canvasVideoProductionRoleSchema = z.enum(['camera.preview', 'shot.video']);
export type CanvasVideoProductionRole = z.infer<typeof canvasVideoProductionRoleSchema>;
export const canvasContinuityKeySchema = z.string().trim().min(1).max(120);
const canvasResultArtifactKindSchema = z.enum(['TEXT', 'JSON', 'IMAGE', 'AUDIO', 'VIDEO', 'FILE']);
export const canvasNodeResultArtifactSchema = z.object({
  assetId: idSchema.nullable(),
  kind: canvasResultArtifactKindSchema,
  name: z.string().min(1).max(255),
  mimeType: z.string().min(1).max(127),
  textContent: z.string().nullable(),
  jsonContent: z.unknown().nullable(),
  createdAt: z.string(),
});
export type CanvasNodeResultArtifact = z.infer<typeof canvasNodeResultArtifactSchema>;
export const canvasNodeResultSnapshotSchema = z.object({
  output: z.unknown(),
  artifacts: z.array(canvasNodeResultArtifactSchema).max(32),
  capturedAt: z.string(),
});
export type CanvasNodeResultSnapshot = z.infer<typeof canvasNodeResultSnapshotSchema>;

const textModelSelectionShape = {
  textProviderConfigId: idSchema.optional(),
  textModelId: textModelIdSchema.optional(),
  model: textModelIdSchema.optional(),
};

export const apiErrorSchema = z.object({
  code: z.string(),
  message: z.string(),
  details: z.unknown().optional(),
  requestId: z.string(),
});
export type ApiError = z.infer<typeof apiErrorSchema>;

export const registerInputSchema = z.object({
  email: emailSchema,
  displayName: z.string().trim().min(1).max(100),
  password: z.string().min(8).max(128),
});
export type RegisterInput = z.infer<typeof registerInputSchema>;

export const loginInputSchema = z.object({
  email: emailSchema,
  password: z.string().min(1).max(128),
});
export type LoginInput = z.infer<typeof loginInputSchema>;

export const userSchema = z.object({
  id: idSchema,
  email: emailSchema,
  displayName: z.string(),
  role: z.enum(['ADMIN', 'USER']),
  createdAt: z.string(),
});
export type CurrentUser = z.infer<typeof userSchema>;

export const authResponseSchema = z.object({
  accessToken: z.string(),
  user: userSchema,
});
export type AuthResponse = z.infer<typeof authResponseSchema>;

const positionSchema = z.object({ x: z.number(), y: z.number() });
export const richTextContentSchema = z.object({
  html: z.string().max(80_000),
  template: z.string().max(20_000),
  mentions: z.array(idSchema).max(100),
  skillVersionIds: z.array(idSchema).max(20).optional(),
});
export type RichTextContent = z.infer<typeof richTextContentSchema>;

const productionTextInput = z.string().trim().max(20_000);
const productionText = productionTextInput.default('');

export const productionCharacterProfileSchema = z.object({
  id: idSchema,
  name: z.string().trim().min(1).max(120),
  visualDescription: productionText,
  behaviorProfile: productionText,
  voiceProfile: productionText,
}).strict();
export type ProductionCharacterProfile = z.infer<typeof productionCharacterProfileSchema>;

const mvExecutionSchema = z.object({ enabled: z.boolean(), maxVideoSeconds: z.number().int().min(0).max(7200), maxImageCount: z.number().int().min(0).max(500) }).strict();
const projectProductionContextObjectSchema = z.object({
  mvExecution: mvExecutionSchema.optional(),
  // Historical metadata; reviews now use the user's candidate selection only.
  mvReviewMode: z.enum(['manual', 'agent']).optional(),
  /** Server-owned selection, locked once before the first lip-sync submission. */
  mvLipSyncPilotNodeIds: z.array(z.string().trim().min(1).max(128)).length(2).refine(ids => new Set(ids).size === 2, '口型试片节点不能重复').optional(),
  visualStyle: productionText,
  cameraLanguage: productionText,
  audioBaseline: productionText,
  qualityRules: productionText,
  negativePrompt: productionText,
  characters: z.array(productionCharacterProfileSchema).max(100).default([]),
}).strict();
export const projectProductionContextSchema = projectProductionContextObjectSchema.superRefine((context, refinement) => {
  const ids = new Set<string>();
  for (const [index, character] of context.characters.entries()) {
    if (ids.has(character.id)) refinement.addIssue({ code: 'custom', path: ['characters', index, 'id'], message: '人物 ID 不能重复' });
    ids.add(character.id);
  }
});
export const projectProductionContextPatchSchema = z.object({
  mvExecution: mvExecutionSchema.optional(),
  // Historical metadata; reviews now use the user's candidate selection only.
  mvReviewMode: z.enum(['manual', 'agent']).optional(),
  visualStyle: productionTextInput.optional(),
  cameraLanguage: productionTextInput.optional(),
  audioBaseline: productionTextInput.optional(),
  qualityRules: productionTextInput.optional(),
  negativePrompt: productionTextInput.optional(),
  characters: z.array(productionCharacterProfileSchema).max(100).optional(),
}).strict().superRefine((context, refinement) => {
  const ids = new Set<string>();
  for (const [index, character] of (context.characters ?? []).entries()) {
    if (ids.has(character.id)) refinement.addIssue({ code: 'custom', path: ['characters', index, 'id'], message: '人物 ID 不能重复' });
    ids.add(character.id);
  }
});
export type ProjectProductionContext = z.infer<typeof projectProductionContextSchema>;

export const sceneLocationContextSchema = z.object({
  id: idSchema,
  name: z.string().trim().min(1).max(120),
  location: productionText,
  geo: productionText,
  lighting: productionText,
  axis: productionText,
  ambience: productionText,
  characterIds: z.array(idSchema).max(100).default([]),
}).strict();
export type SceneLocationContext = z.infer<typeof sceneLocationContextSchema>;

const sceneProductionContextObjectSchema = z.object({
  location: productionText,
  geo: productionText,
  lighting: productionText,
  axis: productionText,
  ambience: productionText,
  characterIds: z.array(idSchema).max(100).default([]),
  locations: z.array(sceneLocationContextSchema).max(100).default([]),
  defaultLocationId: idSchema.nullable().default(null),
}).strict();
export const sceneProductionContextSchema = sceneProductionContextObjectSchema.superRefine((context, refinement) => {
  const ids = new Set<string>();
  for (const [index, location] of context.locations.entries()) {
    if (ids.has(location.id)) refinement.addIssue({ code: 'custom', path: ['locations', index, 'id'], message: '地点 ID 不能重复' });
    ids.add(location.id);
  }
  if (context.defaultLocationId && !ids.has(context.defaultLocationId)) {
    refinement.addIssue({ code: 'custom', path: ['defaultLocationId'], message: '默认地点必须引用已有地点' });
  }
});
export const sceneProductionContextPatchSchema = z.object({
  location: productionTextInput.optional(),
  geo: productionTextInput.optional(),
  lighting: productionTextInput.optional(),
  axis: productionTextInput.optional(),
  ambience: productionTextInput.optional(),
  characterIds: z.array(idSchema).max(100).optional(),
  locations: z.array(sceneLocationContextSchema).max(100).optional(),
  defaultLocationId: idSchema.nullable().optional(),
}).strict();
export type SceneProductionContext = z.infer<typeof sceneProductionContextSchema>;

export const LEGACY_SCENE_LOCATION_ID = 'legacy-default-location';

function legacySceneLocationHasContent(scene: SceneProductionContext): boolean {
  return [scene.location, scene.geo, scene.lighting, scene.axis, scene.ambience].some((value) => value.trim().length > 0)
    || scene.characterIds.length > 0;
}

export function sceneLocationsForContext(input: SceneProductionContext): SceneLocationContext[] {
  const scene = sceneProductionContextSchema.parse(input);
  if (scene.locations.length) return scene.locations;
  if (!legacySceneLocationHasContent(scene)) return [];
  return [sceneLocationContextSchema.parse({
    id: LEGACY_SCENE_LOCATION_ID,
    name: '默认地点',
    location: scene.location,
    geo: scene.geo,
    lighting: scene.lighting,
    axis: scene.axis,
    ambience: scene.ambience,
    characterIds: scene.characterIds,
  })];
}

export function normalizeSceneProductionContext(input: SceneProductionContext): SceneProductionContext {
  const scene = sceneProductionContextSchema.parse(input);
  const locations = sceneLocationsForContext(scene);
  if (!locations.length) return { ...scene, defaultLocationId: null };
  const defaultLocation = locations.find((location) => location.id === scene.defaultLocationId) ?? locations[0]!;
  return sceneProductionContextSchema.parse({
    ...scene,
    location: defaultLocation.location,
    geo: defaultLocation.geo,
    lighting: defaultLocation.lighting,
    axis: defaultLocation.axis,
    ambience: defaultLocation.ambience,
    characterIds: defaultLocation.characterIds,
    locations,
    defaultLocationId: defaultLocation.id,
  });
}

export const productionVariablesSchema = z.object({
  purpose: productionText,
  locationId: idSchema.nullable().default(null),
  characterIds: z.array(idSchema).max(100).default([]),
  characterStates: productionText,
  firstFrameBlocking: productionText,
  timing: productionText,
  action: productionText,
  camera: productionText,
  performance: productionText,
  dialogue: productionText,
  audio: productionText,
}).strict();
export const productionVariablesPatchSchema = z.object({
  purpose: productionTextInput.optional(),
  locationId: idSchema.nullable().optional(),
  characterIds: z.array(idSchema).max(100).optional(),
  characterStates: productionTextInput.optional(),
  firstFrameBlocking: productionTextInput.optional(),
  timing: productionTextInput.optional(),
  action: productionTextInput.optional(),
  camera: productionTextInput.optional(),
  performance: productionTextInput.optional(),
  dialogue: productionTextInput.optional(),
  audio: productionTextInput.optional(),
}).strict();
export type ProductionVariables = z.infer<typeof productionVariablesSchema>;

export const productionContextSourceSchema = z.enum(['project', 'scene', 'group', 'node']);
export type ProductionContextSource = z.infer<typeof productionContextSourceSchema>;

const baseNode = {
  id: z.string().min(1).max(128),
  stableKey: z.string().trim().min(1).max(128).optional(),
  productionSource: z.object({
    planId: idSchema,
    planHash: productionHashSchema,
    compilerVersion: z.string().trim().min(1).max(64),
    artifactRefs: z.array(z.object({
      artifactId: idSchema,
      contentHash: productionHashSchema,
    }).strict()).max(512),
  }).strict().optional(),
  name: z.string().min(1).max(120),
  nameMode: canvasNodeNameModeSchema.optional(),
  resultSnapshot: canvasNodeResultSnapshotSchema.optional(),
  coverAssetId: idSchema.optional(),
  position: positionSchema,
  width: z.number().min(200).optional(),
  height: z.number().min(96).optional(),
  groupId: idSchema.optional(),
  disabled: z.boolean().optional(),
  productionContext: productionVariablesSchema.optional(),
};

const imageAnalysisSchema = z.object({
  assetId: idSchema,
  text: z.string().trim().min(1).max(20_000),
});

const currentCanvasNodeSchema = z.discriminatedUnion('type', [
  z.object({ ...baseNode, type: z.literal('input.text'), config: z.object({ text: z.string().max(20_000), content: richTextContentSchema.optional() }) }),
  z.object({ ...baseNode, type: z.literal('asset.reference'), config: z.object({ assetIds: z.array(z.string()).max(16), videoFrame: videoFrameSourceSchema.optional(), mediaRole: z.enum(['master-audio']).optional(), content: richTextContentSchema.optional(), imageAnalysis: imageAnalysisSchema.optional() }) }),
  z.object({
    ...baseNode,
    type: z.literal('generate.text'),
    config: z.object({
      ...textModelSelectionShape,
      prompt: z.string().max(20_000),
      systemPrompt: z.string().max(20_000).optional(),
      content: richTextContentSchema.optional(),
    }),
  }),
  z.object({
    ...baseNode,
    type: z.literal('generate.image'),
    config: z.object({
      prompt: z.string().max(20_000),
      imageProviderConfigId: idSchema.optional(),
      imageModelId: textModelIdSchema.optional(),
      imageVersion: apiMartImageVersionSchema.optional(),
      size: z.enum(['auto', '1:1', '3:2', '2:3', '4:3', '3:4', '5:4', '4:5', '16:9', '9:16', '2:1', '1:2', '21:9', '9:21']).default('1:1'),
      resolution: z.enum(['1k', '2k', '4k']).default('2k'),
      quality: imageQualitySchema.optional(),
      generationCount: mediaGenerationCountSchema.optional(),
      imageAssetIds: z.array(z.string()).max(16).default([]),
      productionRole: canvasImageProductionRoleSchema.optional(),
      continuityKey: canvasContinuityKeySchema.optional(),
      continuityKeys: z.array(canvasContinuityKeySchema).max(24).optional(),
      content: richTextContentSchema.optional(),
      imageAnalysis: imageAnalysisSchema.optional(),
    }),
  }),
  z.object({
    ...baseNode,
    type: z.literal('skill.prompt'),
    config: z.object({
      skillVersionId: z.string().min(1),
      input: z.string().max(20_000).default(''),
      content: richTextContentSchema.optional(),
      ...textModelSelectionShape,
    }),
  }),
  z.object({ ...baseNode, type: z.literal('output'), config: z.object({ content: richTextContentSchema.optional() }) }),
  z.object({
    ...baseNode,
    type: z.literal('generate.video'),
    config: z.object({
      prompt: z.string().max(20_000).default(''),
      content: richTextContentSchema.optional(),
      provider: videoProviderSchema.default('libtv'),
      comfyUiConfigId: idSchema.optional(),
      comfyUiMode: comfyUiVideoModeSchema.optional(),
      replaySourceAssetId: idSchema.optional(),
      autoDlModel: autoDlModelSchema.optional(),
      libtvModel: libTvModelSchema.default('seedance-2.5'),
      integration: videoIntegrationOptionsSchema.optional(),
      aspectRatio: videoAspectRatioSchema.default('16:9'),
      resolution: videoResolutionSchema.default('480p'),
      durationSeconds: videoDurationSecondsSchema.default(5),
      generationCount: mediaGenerationCountSchema.optional(),
      audioSlice: audioSliceSpecSchema.optional(),
      mv: mvShotSchema.optional(),
      productionCompilation: z.object({ authoredPrompt: z.string(), compiledPrompt: z.string() }).optional(),
      editMapping: z.object({
        timelineStartMs: z.number().int().nonnegative(),
        timelineEndMs: z.number().int().positive(),
        sourceStartMs: z.number().int().nonnegative(),
        sourceEndMs: z.number().int().positive(),
      }).strict().optional(),
      productionRole: canvasVideoProductionRoleSchema.optional(),
      productionPlanning: mvShotPlanningSchema.extend({ shotId: idSchema }).optional(),
      productionReadiness: z.object({
        status: z.enum(['PLANNED', 'AWAITING_PROMPT', 'AWAITING_REFERENCE', 'NEEDS_REPAIR', 'READY']),
        missing: z.array(z.string().min(1).max(300)).max(32),
      }).strict().optional(),
      promptOptimization: z.object({
        targetModel: promptOptimizerTargetSchema.default('minimax-h3'),
        textProviderConfigId: idSchema.optional(),
        textModelId: textModelIdSchema.optional(),
      }).optional(),
    }),
  }),
]);
// Normalize saved canvases and run snapshots before validating current node types.
export const canvasNodeSchema = z.preprocess((value) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const node = value as Record<string, unknown>;
  if (node.type === 'optimize.prompt') {
    return { ...node, type: 'generate.text', ...(node.name === '提示词优化' ? { name: '文字生成' } : {}) };
  }
  if (node.type === 'generate.image' && node.nameMode !== 'manual' && typeof node.name === 'string'
    && /^(?:文生图|图生图)(?:\s+副本(?:\s+\d+)?)*$/.test(node.name.trim())) {
    return { ...node, name: node.name.trim().replace(/^(?:文生图|图生图)/, '图片生成') };
  }
  return value;
}, currentCanvasNodeSchema);
export type CanvasNode = z.infer<typeof canvasNodeSchema>;

export function canvasNodeParameterSchema(type: CanvasNode['type'], fields: readonly string[]) {
  const definition = currentCanvasNodeSchema.options.find(option => option.shape.type.value === type)!;
  const shape = definition.shape.config.shape as Record<string, z.ZodType>;
  return z.object(Object.fromEntries(fields.filter(field => shape[field]).map(field => [field, shape[field]!.optional()]))).strict();
}

export function selectCoverArtifact<T extends { assetId: string | null }>(artifacts: readonly T[], coverAssetId?: string): T | undefined {
  return artifacts.find(artifact => artifact.assetId === coverAssetId) ?? artifacts[0];
}

export function nodeReferenceAssetIds(node: Pick<CanvasNode, 'type' | 'coverAssetId'>, assetIds: string[]): string[] {
  const ids = [...new Set(assetIds)];
  if (node.type !== 'generate.image' && node.type !== 'generate.video') return ids;
  const cover = node.coverAssetId && ids.includes(node.coverAssetId) ? node.coverAssetId : ids[0];
  return cover ? [cover] : [];
}

const automaticGeneratedNodeName = /^(?:图片生成|文生图|图生图|视频生成)(?:\s+副本(?:\s+\d+)?)*$/;

export function resolveCanvasNodeNameMode(node: Pick<CanvasNode, 'type' | 'name' | 'nameMode'>): CanvasNodeNameMode {
  if (node.nameMode) return node.nameMode;
  return (node.type === 'generate.image' || node.type === 'generate.video') && automaticGeneratedNodeName.test(node.name.trim()) ? 'auto' : 'manual';
}

export const canvasEdgeSchema = z.object({
  id: z.string().min(1).max(128),
  stableKey: z.string().trim().min(1).max(128).optional(),
  source: z.string().min(1).max(128),
  target: z.string().min(1).max(128),
  referenceRole: promptReferenceRoleSchema.optional(),
});
export type CanvasEdge = z.infer<typeof canvasEdgeSchema>;

export const canvasGroupSchema = z.object({
  id: idSchema,
  stableKey: z.string().trim().min(1).max(128).optional(),
  name: z.string().trim().min(1).max(120),
  position: positionSchema,
  width: z.number().min(240).max(8_000),
  height: z.number().min(140).max(8_000),
  productionContext: productionVariablesSchema.optional(),
});
export type CanvasGroup = z.infer<typeof canvasGroupSchema>;

export const canvasGraphSchema = z.object({
  nodes: z.array(canvasNodeSchema).max(500),
  edges: z.array(canvasEdgeSchema).max(2_000),
  groups: z.array(canvasGroupSchema).max(100).optional(),
  viewport: z.object({ x: z.number(), y: z.number(), zoom: z.number().min(0.05).max(4) }),
}).superRefine((graph, context) => {
  const groupIds = new Set<string>();
  for (const [index, group] of (graph.groups ?? []).entries()) {
    if (groupIds.has(group.id)) {
      context.addIssue({ code: 'custom', message: '分组 ID 不能重复', path: ['groups', index, 'id'] });
    }
    groupIds.add(group.id);
  }
  for (const [index, node] of graph.nodes.entries()) {
    if (node.groupId && !groupIds.has(node.groupId)) {
      context.addIssue({ code: 'custom', message: '节点引用了不存在的分组', path: ['nodes', index, 'groupId'] });
    }
  }
});
export type CanvasGraph = z.infer<typeof canvasGraphSchema>;

const projectPromptFields = [
  ['visualStyle', '视觉风格'],
  ['cameraLanguage', '镜头语言'],
  ['audioBaseline', '声音基线'],
  ['qualityRules', '质量规则'],
  ['negativePrompt', '禁用项'],
] as const;
const scenePromptFields = [
  ['location', '地点'],
  ['geo', 'GEO'],
  ['lighting', '灯光'],
  ['axis', '轴线'],
  ['ambience', '环境声'],
] as const;
const variablePromptFields = [
  ['purpose', '制作目的'],
  ['characterStates', '人物状态'],
  ['firstFrameBlocking', '首帧调度'],
  ['timing', '时间与节拍'],
  ['action', '动作'],
  ['camera', '机位'],
  ['performance', '表演'],
  ['dialogue', '对白'],
  ['audio', '声音'],
] as const;

export interface CompiledNodeProductionContext {
  authoredPrompt: string;
  prompt: string;
  effective: {
    project: ProjectProductionContext;
    scene: SceneProductionContext;
    location: SceneLocationContext | null;
    variables: ProductionVariables;
    characters: ProductionCharacterProfile[];
  };
  sources: Record<string, ProductionContextSource>;
}

export interface CompiledCanvasProductionContext {
  graph: CanvasGraph;
  nodes: Record<string, CompiledNodeProductionContext>;
}

function populated(value: string): boolean {
  return value.trim().length > 0;
}

export function resolveNodeProductionContext(input: {
  project?: ProjectProductionContext;
  scene?: SceneProductionContext;
  group?: ProductionVariables;
  node?: ProductionVariables;
}): Omit<CompiledNodeProductionContext, 'authoredPrompt' | 'prompt'> {
  const project = projectProductionContextSchema.parse(input.project ?? {});
  const scene = normalizeSceneProductionContext(sceneProductionContextSchema.parse(input.scene ?? {}));
  const group = productionVariablesSchema.parse(input.group ?? {});
  const node = productionVariablesSchema.parse(input.node ?? {});
  const sources: Record<string, ProductionContextSource> = {};

  for (const [field] of projectPromptFields) if (populated(project[field])) sources[`project.${field}`] = 'project';

  const variables = productionVariablesSchema.parse({});
  const locations = sceneLocationsForContext(scene);
  let location = node.locationId ? locations.find((candidate) => candidate.id === node.locationId) : undefined;
  if (location) {
    variables.locationId = location.id;
    sources['variables.locationId'] = 'node';
  } else {
    location = group.locationId ? locations.find((candidate) => candidate.id === group.locationId) : undefined;
    if (location) {
      variables.locationId = location.id;
      sources['variables.locationId'] = 'group';
    } else {
      location = (scene.defaultLocationId ? locations.find((candidate) => candidate.id === scene.defaultLocationId) : undefined) ?? locations[0];
      if (location) {
        variables.locationId = location.id;
        sources['variables.locationId'] = 'scene';
      }
    }
  }
  const effectiveScene = location ? sceneProductionContextSchema.parse({
    ...scene,
    location: location.location,
    geo: location.geo,
    lighting: location.lighting,
    axis: location.axis,
    ambience: location.ambience,
    characterIds: location.characterIds,
  }) : scene;
  for (const [field] of scenePromptFields) if (populated(effectiveScene[field])) sources[`scene.${field}`] = 'scene';

  for (const [field] of variablePromptFields) {
    if (populated(node[field])) {
      variables[field] = node[field];
      sources[`variables.${field}`] = 'node';
    } else if (populated(group[field])) {
      variables[field] = group[field];
      sources[`variables.${field}`] = 'group';
    }
  }
  if (node.characterIds.length) {
    variables.characterIds = node.characterIds;
    sources['variables.characterIds'] = 'node';
  } else if (group.characterIds.length) {
    variables.characterIds = group.characterIds;
    sources['variables.characterIds'] = 'group';
  } else if (effectiveScene.characterIds.length) {
    variables.characterIds = effectiveScene.characterIds;
    sources['variables.characterIds'] = 'scene';
  }

  const profiles = new Map(project.characters.map((character) => [character.id, character]));
  const characters = variables.characterIds.flatMap((id) => {
    const character = profiles.get(id);
    if (!character) return [];
    sources[`characters.${id}`] = 'project';
    return [character];
  });
  return { effective: { project, scene: effectiveScene, location: location ?? null, variables, characters }, sources };
}

function productionPromptLines(
  node: Extract<CanvasNode, { type: 'generate.image' | 'generate.video' }>,
  resolved: ReturnType<typeof resolveNodeProductionContext>,
): string[] {
  const neutralRole = node.type === 'generate.image' && ['character.turnaround', 'character-costume.turnaround', 'prop.turnaround'].includes(node.config.productionRole ?? '');
  if (neutralRole) return [];
  const sceneAnchor = node.type === 'generate.image' && node.config.productionRole === 'scene.anchor';
  const lines: string[] = [];
  for (const [field, label] of projectPromptFields) {
    if (sceneAnchor && !['visualStyle', 'qualityRules', 'negativePrompt'].includes(field)) continue;
    const value = resolved.effective.project[field];
    if (populated(value)) lines.push(`${label}：${value}`);
  }
  if (resolved.effective.location && (resolved.effective.scene.locations.length > 1 || resolved.effective.location.name !== '默认地点')) {
    lines.push(`地点条目：${resolved.effective.location.name}`);
  }
  for (const [field, label] of scenePromptFields) {
    const value = resolved.effective.scene[field];
    if (populated(value)) lines.push(`${label}：${value}`);
  }
  if (resolved.effective.characters.length) {
    lines.push(`人物固定档案：\n${resolved.effective.characters.map((character) => [
      `- ${character.name}`,
      populated(character.visualDescription) ? `外观：${character.visualDescription}` : '',
      populated(character.behaviorProfile) ? `行为：${character.behaviorProfile}` : '',
      populated(character.voiceProfile) ? `声音：${character.voiceProfile}` : '',
    ].filter(Boolean).join('｜')).join('\n')}`);
  }
  for (const [field, label] of variablePromptFields) {
    const value = resolved.effective.variables[field];
    if (populated(value)) lines.push(`${label}：${value}`);
  }
  return lines;
}

/** Final H3 sections are already authored against resolved production context.
 * Never append raw project rules here: global casts and Chinese planning notes can
 * contradict the shot or alter its audio after review. Context stays in metadata. */
function compileMinimaxH3ProductionPrompt(authoredPrompt: string): string | null {
  const sections = parseH3Sections(authoredPrompt);
  return sections ? serializeH3Sections(sections) : null;
}

function uniqueUpstreamLocationId(
  graph: CanvasGraph,
  nodeId: string,
  groups: ReadonlyMap<string, CanvasGroup>,
  scene: SceneProductionContext | undefined,
): string | undefined {
  if (!scene) return undefined;
  const validLocationIds = new Set(sceneLocationsForContext(scene).map((location) => location.id));
  const sourceIds = new Set(graph.edges.filter((edge) => edge.target === nodeId).map((edge) => edge.source));
  const directSources = graph.nodes.filter((node) => sourceIds.has(node.id));
  const spatialSources = directSources.filter((node) => node.type === 'generate.image'
    && (node.config.productionRole === 'scene.anchor' || node.config.productionRole === 'shot.keyframe'));
  const locationIds = new Set((spatialSources.length ? spatialSources : directSources).flatMap((node) => {
    const locationId = node.productionContext?.locationId
      ?? (node.groupId ? groups.get(node.groupId)?.productionContext?.locationId : undefined);
    return locationId && validLocationIds.has(locationId) ? [locationId] : [];
  }));
  return locationIds.size === 1 ? [...locationIds][0] : undefined;
}

export function compileCanvasProductionContext(input: {
  graph: CanvasGraph;
  project?: ProjectProductionContext;
  scene?: SceneProductionContext;
}): CompiledCanvasProductionContext {
  const graph = canvasGraphSchema.parse(input.graph);
  const groups = new Map((graph.groups ?? []).map((group) => [group.id, group]));
  const nodes: Record<string, CompiledNodeProductionContext> = {};
  graph.nodes = graph.nodes.map((node) => {
    if (node.type !== 'generate.image' && node.type !== 'generate.video') return node;
    const group = node.groupId ? groups.get(node.groupId) : undefined;
    const sceneAnchor = node.type === 'generate.image' && node.config.productionRole === 'scene.anchor';
    const inferredLocationId = node.type === 'generate.video' && !node.productionContext?.locationId && !group?.productionContext?.locationId
      ? uniqueUpstreamLocationId(graph, node.id, groups, input.scene)
      : undefined;
    const effectiveNodeContext = node.productionContext || inferredLocationId
      ? productionVariablesSchema.parse({ ...(node.productionContext ?? {}), ...(inferredLocationId ? { locationId: inferredLocationId } : {}) })
      : undefined;
    const resolved = resolveNodeProductionContext({
      ...(input.project ? { project: input.project } : {}),
      ...(input.scene ? { scene: input.scene } : {}),
      ...(!sceneAnchor && group?.productionContext ? { group: group.productionContext } : {}),
      ...(effectiveNodeContext ? { node: effectiveNodeContext } : {}),
    });
    const currentPrompt = node.config.content?.template ?? node.config.prompt;
    const prior = node.type === 'generate.video' ? node.config.productionCompilation : undefined;
    const authoredPrompt = prior?.compiledPrompt === currentPrompt ? prior.authoredPrompt : currentPrompt;
    const inherited = productionPromptLines(node, resolved);
    const structuredH3Prompt = node.type === 'generate.video'
      && (node.config.provider === 'autodl' || node.config.promptOptimization?.targetModel === 'minimax-h3')
      ? compileMinimaxH3ProductionPrompt(authoredPrompt)
      : null;
    const isH3 = node.type === 'generate.video' && (node.config.provider === 'autodl' || node.config.promptOptimization?.targetModel === 'minimax-h3');
    const prompt = structuredH3Prompt ?? (inherited.length && !isH3
      ? `${inherited.join('\n')}\n\n节点局部指令：\n${authoredPrompt}`.trim()
      : authoredPrompt);
    nodes[node.id] = { authoredPrompt, prompt, ...resolved };
    return canvasNodeSchema.parse({
      ...node,
      config: {
        ...node.config,
        prompt,
        ...(node.type === 'generate.video' ? { productionCompilation: { authoredPrompt, compiledPrompt: prompt } } : {}),
        ...(node.config.content ? { content: { ...node.config.content, template: prompt } } : {}),
      },
    });
  });
  return { graph, nodes };
}

export function generatedMediaNodeDimensions(aspectRatio: string | undefined): { width: number; height: number } {
  const match = /^(\d+):(\d+)$/.exec(aspectRatio ?? '');
  const widthRatio = Number(match?.[1]) || 1;
  const heightRatio = Number(match?.[2]) || 1;
  const ratio = widthRatio / heightRatio;
  if (ratio >= 1) return { width: 320, height: Math.round(320 / ratio) };
  const proportionalWidth = Math.round(320 * ratio);
  return proportionalWidth >= 200
    ? { width: proportionalWidth, height: 320 }
    : { width: 200, height: Math.round(200 / ratio) };
}

function rewriteProductionVariableReferences(
  context: ProductionVariables | undefined,
  resolveId: (id: string) => string,
): ProductionVariables | undefined {
  if (!context) return undefined;
  const rewritten = { ...context };
  for (const [field] of variablePromptFields) {
    rewritten[field] = context[field].replace(/\{\{node:([^{}]+)\}\}/g, (_token, nodeId: string) => `{{node:${resolveId(nodeId)}}}`);
  }
  return productionVariablesSchema.parse(rewritten);
}

function rewriteCanvasNodeReferences(node: CanvasNode, idMap: Readonly<Record<string, string>>): CanvasNode {
  const resolveId = (id: string) => idMap[id] ?? id;
  const rewriteTokens = (value: unknown) => typeof value === 'string'
    ? value.replace(/\{\{node:([^{}]+)\}\}/g, (_token, nodeId: string) => `{{node:${resolveId(nodeId)}}}`)
    : value;
  const config = { ...node.config } as Record<string, unknown>;
  if (node.type === 'asset.reference' && node.config.videoFrame) config.videoFrame = { ...node.config.videoFrame, sourceNodeId: resolveId(node.config.videoFrame.sourceNodeId) };
  for (const key of ['text', 'prompt', 'input']) {
    if (key in config) config[key] = rewriteTokens(config[key]);
  }
  if (config.content && typeof config.content === 'object' && !Array.isArray(config.content)) {
    const content = { ...(config.content as Record<string, unknown>) };
    content.template = rewriteTokens(content.template);
    content.html = typeof content.html === 'string'
      ? content.html.replace(/data-id=(['"])([^'"]+)\1/g, (_attribute, quote: string, nodeId: string) => `data-id=${quote}${resolveId(nodeId)}${quote}`)
      : content.html;
    if (Array.isArray(content.mentions)) {
      content.mentions = content.mentions.map((nodeId) => typeof nodeId === 'string' ? resolveId(nodeId) : nodeId);
    }
    config.content = content;
  }
  if (config.referenceRoles && typeof config.referenceRoles === 'object' && !Array.isArray(config.referenceRoles)) {
    config.referenceRoles = Object.fromEntries(
      Object.entries(config.referenceRoles as Record<string, unknown>).map(([nodeId, role]) => [resolveId(nodeId), role]),
    );
  }
  return canvasNodeSchema.parse({
    ...node,
    config,
    ...(node.productionContext ? { productionContext: rewriteProductionVariableReferences(node.productionContext, resolveId) } : {}),
  });
}

export function duplicateCanvasGraph(
  source: CanvasGraph,
  createId: (kind: 'node' | 'edge' | 'group', sourceId: string) => string = () => globalThis.crypto.randomUUID(),
): { graph: CanvasGraph; idMap: Record<string, string> } {
  const graph = canvasGraphSchema.parse(source);
  const idMap: Record<string, string> = {};
  for (const group of graph.groups ?? []) idMap[group.id] = createId('group', group.id);
  for (const node of graph.nodes) idMap[node.id] = createId('node', node.id);
  for (const edge of graph.edges) idMap[edge.id] = createId('edge', edge.id);

  const resolveId = (id: string) => idMap[id] ?? id;
  const groups = (graph.groups ?? []).map((group) => ({
    ...group,
    id: idMap[group.id]!,
    ...(group.productionContext ? { productionContext: rewriteProductionVariableReferences(group.productionContext, resolveId) } : {}),
  }));
  const nodes = graph.nodes.map((node) => {
    const { resultSnapshot: _resultSnapshot, ...withoutSnapshot } = node;
    return rewriteCanvasNodeReferences({
      ...withoutSnapshot,
      id: idMap[node.id]!,
      ...(node.groupId ? { groupId: idMap[node.groupId] ?? node.groupId } : {}),
    } as CanvasNode, idMap);
  });
  const edges = graph.edges.map((edge) => ({
    ...edge,
    id: idMap[edge.id]!,
    source: idMap[edge.source] ?? edge.source,
    target: idMap[edge.target] ?? edge.target,
  }));
  return { graph: canvasGraphSchema.parse({ nodes, edges, groups, viewport: graph.viewport }), idMap };
}

export const projectSchema = z.object({
  id: idSchema,
  name: z.string(),
  settingsRevision: z.number().int().nonnegative(),
  productionContext: projectProductionContextSchema,
  deletedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type ProjectDto = z.infer<typeof projectSchema>;

export const createProjectInputSchema = z.object({ name: z.string().trim().min(1).max(120) });
export type CreateProjectInput = z.infer<typeof createProjectInputSchema>;
export const updateProjectSettingsInputSchema = z.object({
  settingsRevision: z.number().int().nonnegative(),
  name: z.string().trim().min(1).max(120).optional(),
  productionContext: projectProductionContextSchema.optional(),
}).strict().refine((input) => input.name !== undefined || input.productionContext !== undefined, {
  message: '项目设置至少包含名称或制作常量',
});
export const renameProjectInputSchema = updateProjectSettingsInputSchema;
export type UpdateProjectSettingsInput = z.infer<typeof updateProjectSettingsInputSchema>;
export const canvasSchema = z.object({
  id: idSchema,
  projectId: idSchema,
  name: z.string().trim().min(1).max(120),
  sortOrder: z.number().int().nonnegative(),
  revision: z.number().int().nonnegative(),
  productionContext: sceneProductionContextSchema,
  deletedAt: z.string().nullable(),
  graph: canvasGraphSchema,
  updatedAt: z.string(),
});
export type CanvasDto = z.infer<typeof canvasSchema>;

export const canvasSummarySchema = canvasSchema.omit({ graph: true });
export type CanvasSummaryDto = z.infer<typeof canvasSummarySchema>;

export const createCanvasInputSchema = z.object({
  name: z.string().trim().min(1).max(120).default('新场景'),
}).strict().default({ name: '新场景' });
export type CreateCanvasInput = z.infer<typeof createCanvasInputSchema>;

export const updateCanvasSettingsInputSchema = z.object({
  revision: z.number().int().nonnegative(),
  name: z.string().trim().min(1).max(120).optional(),
  productionContext: sceneProductionContextSchema.optional(),
}).strict().refine((input) => input.name !== undefined || input.productionContext !== undefined, {
  message: '场景设置至少包含名称或制作常量',
});
export type UpdateCanvasSettingsInput = z.infer<typeof updateCanvasSettingsInputSchema>;

export const duplicateCanvasInputSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
}).strict().default({});
export type DuplicateCanvasInput = z.infer<typeof duplicateCanvasInputSchema>;

export const saveCanvasInputSchema = z.object({
  revision: z.number().int().nonnegative(),
  graph: canvasGraphSchema,
});
export type SaveCanvasInput = z.infer<typeof saveCanvasInputSchema>;

export const assetStatusSchema = z.enum(['UPLOADING', 'VERIFYING', 'READY', 'FAILED']);
export const assetImageAnalysisSchema = z.object({
  text: z.string().trim().min(1).max(20_000),
  updatedAt: z.string().datetime(),
}).strict();
export type AssetImageAnalysis = z.infer<typeof assetImageAnalysisSchema>;
export const assetSchema = z.object({
  id: idSchema,
  kind: assetKindSchema,
  status: assetStatusSchema,
  originalName: z.string(),
  mimeType: z.string(),
  size: z.string(),
  folderId: idSchema.nullable(),
  sourceProjectId: idSchema.nullable(),
  sourceType: z.enum(['UPLOAD', 'GENERATED']),
  createdAt: z.string(),
  imageAnalysis: assetImageAnalysisSchema.nullable().optional(),
  accessUrl: z.string().url().optional(),
});
export type AssetDto = z.infer<typeof assetSchema>;

export const assetFolderSchema = z.object({
  id: idSchema,
  kind: assetKindSchema,
  name: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type AssetFolderDto = z.infer<typeof assetFolderSchema>;

export const createAssetFolderInputSchema = z.object({
  kind: assetKindSchema,
  name: z.string().trim().min(1).max(120),
});
export const updateAssetFolderInputSchema = z.object({ name: z.string().trim().min(1).max(120) });
export type CreateAssetFolderInput = z.infer<typeof createAssetFolderInputSchema>;
export type UpdateAssetFolderInput = z.infer<typeof updateAssetFolderInputSchema>;

export const createAssetUploadInputSchema = z.object({
  projectId: idSchema.optional(),
  folderId: idSchema.optional(),
  kind: assetKindSchema,
  fileName: z.string().trim().min(1).max(255),
  mimeType: z.string().trim().min(1).max(127),
  size: z.number().int().positive(),
});
export type CreateAssetUploadInput = z.infer<typeof createAssetUploadInputSchema>;

export const completeAssetUploadInputSchema = z.object({ etag: z.string().max(255).optional() });
export const updateAssetInputSchema = z.object({
  name: z.string().trim().min(1).max(255).optional(),
  folderId: idSchema.nullable().optional(),
  imageAnalysis: z.object({ text: z.string().trim().min(1).max(20_000) }).strict().nullable().optional(),
}).refine((value) => value.name !== undefined || value.folderId !== undefined || value.imageAnalysis !== undefined, { message: '至少提供一个素材更新字段' });
export type UpdateAssetInput = z.infer<typeof updateAssetInputSchema>;

export const runModeSchema = z.enum(['NODE', 'THROUGH', 'ALL', 'BATCH', 'GROUP']);
export const runStatusSchema = z.enum(['QUEUED', 'RUNNING', 'PAUSED', 'SUCCEEDED', 'FAILED', 'CANCELLED', 'NEEDS_REVIEW']);
export const nodeRunStatusSchema = z.enum(['WAITING', 'SUBMITTING', 'RUNNING', 'SUCCEEDED', 'FAILED', 'BLOCKED', 'NEEDS_REVIEW', 'CANCELLED']);
export const artifactKindSchema = canvasResultArtifactKindSchema;

export const mediaDrawProgressSchema = z.object({
  completed: z.number().int().nonnegative(),
  requested: z.number().int().positive(),
  remaining: z.number().int().nonnegative(),
});
export type MediaDrawProgress = z.infer<typeof mediaDrawProgressSchema>;

export const runDiagnosticSchema = z.object({
  reason: z.string(),
  suggestion: z.string(),
  retryable: z.boolean(),
});
export type RunDiagnostic = z.infer<typeof runDiagnosticSchema>;

export function resolveRunDiagnostic(category: string | null, message: string | null): RunDiagnostic | null {
  if (!category && !message) return null;
  const reason = message || '节点执行失败';
  const guidance: Record<string, Omit<RunDiagnostic, 'reason'>> = {
    UPSTREAM_OUTPUT_REQUIRED: { suggestion: '先连接并运行所需上游，或改用“运行到此节点”。', retryable: true },
    APIMART_NOT_CONFIGURED: { suggestion: '在系统设置中添加并启用 APIMart 生图服务，然后在节点中选择服务和模型。', retryable: true },
    IMAGE_PROVIDER_NOT_CONFIGURED: { suggestion: '在系统设置中添加并启用生图服务，然后在节点中选择服务和模型。', retryable: true },
    IMAGE_PROVIDER_MODEL_UNAVAILABLE: { suggestion: '在节点设置中重新选择当前生图服务提供的模型。', retryable: true },
    IMAGE_PROVIDER_SUBMISSION_REJECTED: { suggestion: '检查生图服务地址、API Key、账户额度、模型和请求参数后重试。', retryable: true },
    IMAGE_PROVIDER_RESULT_MISSING: { suggestion: '生图服务未返回图片 URL 或 Base64 内容，请检查接口兼容性和模型响应。', retryable: true },
    IMAGE_PROVIDER_RESULT_DOWNLOAD_FAILED: { suggestion: '检查生图结果地址是否可由 Worker 访问，服务恢复后重试。', retryable: true },
    IMAGE_PROVIDER_RESULT_URL_REJECTED: { suggestion: '确认生图服务返回了有效的 HTTP(S) 下载地址。', retryable: true },
    IMAGE_PROVIDER_CONNECTION_FAILED: { suggestion: '按照错误中的 HTTP 状态和服务返回文字，检查地址、API Key、权限与网络。', retryable: true },
    TEXT_PROVIDER_CONFIG_NOT_FOUND: { suggestion: '在系统设置中添加生文服务，并在节点中重新选择服务和模型。', retryable: true },
    TEXT_PROVIDER_MODEL_UNAVAILABLE: { suggestion: '刷新模型列表，或在节点中重新选择可用模型。', retryable: true },
    APIMART_SUBMISSION_REJECTED: { suggestion: '检查 APIMart 密钥、账户额度、提示词和图片参数后重试。', retryable: true },
    TEXT_PROVIDER_REQUEST_FAILED: { suggestion: '检查生文配置的 API Key、账户状态和网络连接后重试。', retryable: true },
    TEXT_PROVIDER_MODEL_DISCOVERY_FAILED: { suggestion: '根据服务返回文字检查 API Key、Base URL 和 Models 接口兼容性。', retryable: true },
    TEXT_PROVIDER_EMPTY_RESULT: { suggestion: '生文服务没有返回内容，请调整提示词或更换模型后重试。', retryable: true },
    APIMART_TASK_FAILED: { suggestion: '在 APIMart 控制台查看任务原因，调整提示词或参考图后重试。', retryable: true },
    APIMART_TASK_TIMEOUT: { suggestion: '先在 APIMart 控制台确认原任务状态，避免重复提交付费任务。', retryable: false },
    APIMART_STATUS_QUERY_FAILED: { suggestion: '检查任务查询接口、API Key 和 Provider 状态；确认原任务后再决定是否重试。', retryable: true },
    APIMART_RESULT_DOWNLOAD_FAILED: { suggestion: '检查下载地址有效期和 Worker 网络后重试下载。', retryable: true },
    COMFYUI_REQUEST_FAILED: { suggestion: '检查系统设置中的 ComfyUI Proxy 地址、服务状态和网络可达性后重试。', retryable: true },
    COMFYUI_UNREACHABLE: { suggestion: '确认 ComfyUI 服务器已启动，并检查系统设置地址、端口及后端网络；服务恢复后可直接重试。', retryable: true },
    COMFYUI_ENDPOINT_INCOMPATIBLE: { suggestion: '原生 ComfyUI 通常使用 8188；API v2 Proxy 通常使用 8189。修正地址后重试。', retryable: true },
    COMFYUI_AUTH_FAILED: { suggestion: '检查 ComfyUI 或 Proxy 的鉴权配置，以及后端是否被允许访问。', retryable: true },
    COMFYUI_REQUEST_PREPARATION_FAILED: { suggestion: '检查工作流 API Format JSON、提示词插槽和媒体输入绑定；请求尚未提交，可修正后直接重试。', retryable: true },
    COMFYUI_TASK_FAILED: { suggestion: '在 ComfyUI 中检查失败节点、模型和自定义节点依赖，修正工作流后重试。', retryable: true },
    COMFYUI_TASK_TIMEOUT: { suggestion: '先在 ComfyUI 队列中确认原任务状态；任务仍在运行时不要重复提交。', retryable: false },
    COMFYUI_VIDEO_OUTPUT_MISSING: { suggestion: '确认工作流使用视频保存节点，并以 API Format 重新导出工作流。', retryable: true },
    COMFYUI_CONFIG_SNAPSHOT_MISSING: { suggestion: '重新保存画布并创建一次新运行，以冻结当前 ComfyUI 配置。', retryable: true },
    COMFYUI_CONFIG_SNAPSHOT_INVALID: { suggestion: '在系统设置中重新粘贴有效的 API Format JSON，保存画布后创建新运行。', retryable: true },
    COMFYUI_PROMPT_SLOT_MISSING: { suggestion: '在工作流中保留一个可识别的正向提示词输入，然后重新保存 ComfyUI 配置。', retryable: true },
    COMFYUI_INPUT_TYPE_UNSUPPORTED: { suggestion: '当前工作流缺少对应媒体分支原型；加入该类型的参考输入后重新导出 API Format JSON。', retryable: true },
    COMFYUI_INPUT_LIMIT_EXCEEDED: { suggestion: '减少直接连接到视频节点的素材数量；具体上限以当前 ComfyUI 工作流节点为准。', retryable: true },
    COMFYUI_INPUT_BINDING_FAILED: { suggestion: '检查视频节点的直接上游连接及工作流动态输入原型，然后重新运行。', retryable: true },
    COMFYUI_INPUT_UPLOAD_FAILED: { suggestion: '根据返回文字检查上传接口、工作流输入、文件大小和 ComfyUI 存储权限。', retryable: true },
    COMFYUI_OUTPUT_DOWNLOAD_FAILED: { suggestion: '检查 ComfyUI 输出文件是否存在、下载接口是否可达，然后重试。', retryable: true },
    H3_PROMPT_AUDIT_FAILED: { suggestion: '修正最终提示词格式、主体引用或音频区间后发起新运行；不会提交当前无效输入。', retryable: false },
    H3_PREFLIGHT_WARNING_CONFIRMATION_REQUIRED: { suggestion: '这些提示只影响成片质量：确认后会按当前提示词与参考绑定直接提交并产生费用，也可以先修正再运行。', retryable: false },
    H3_SEMANTIC_REVIEW_FAILED: { suggestion: '按独立审核指出的问题修改分镜或提示词，再发起新运行。', retryable: false },
    AUDIO_RANGE_INVALID: { suggestion: '重新选择原曲范围内 2–15 秒的音频片段。', retryable: false },
    AUDIO_TAKE_DURATION_MISMATCH: { suggestion: '音频选区必须覆盖完整生成母片时长。', retryable: false },
    ASTRA_HIGH_UNAVAILABLE: { suggestion: '刷新授权账号模型列表，确认 Astra high 可用后继续。', retryable: false },
    MINIMAX_H3_REFERENCE_BINDING_INVALID: { suggestion: '修正视频节点提示词中的 <Picture N> 标记或直接上游参考图连接，然后从该节点发起一次新运行；原运行快照不会吸收画布修改。', retryable: false },
    ASSET_DOWNLOAD_FAILED: { suggestion: '检查 R2 凭据、存储桶对象和 Worker 网络连接后重试。', retryable: true },
    R2_REQUEST_FAILED: { suggestion: '根据 R2 返回文字检查 Endpoint、Bucket、对象权限、凭据和后端网络。', retryable: true },
    SKILL_GIT_INSTALL_FAILED: { suggestion: '根据错误文字检查 Git 地址、仓库权限、DNS、代理和后端网络。', retryable: true },
    UPSTREAM_NODE_FAILED: { suggestion: '先修复或重试失败的上游节点；上游成功后再运行当前节点。', retryable: true },
    UPSTREAM_OUTPUT_UNAVAILABLE: { suggestion: '对应素材已删除或未就绪，请先重新运行提示中的上游节点。', retryable: true },
    LIBTV_PROVIDER_DISABLED: { suggestion: 'LibTV 当前只保存配置；请切换到 ComfyUI 后运行。', retryable: false },
    AMBIGUOUS_SUBMISSION: { suggestion: '可在画布节点上放弃本次提交，再修改或重新运行；服务商端任务可能仍在执行。', retryable: false },
    PROVIDER_SUBMISSION_ABANDONED: { suggestion: '已放弃本次提交，可修改画布节点后重新运行。', retryable: true },
    PROVIDER_SUBMISSION_NOT_CREATED: { suggestion: '已记录人工核实。可点击“继续未完成项”沿用原运行参数再次提交，可能产生费用；已完成结果会保留。', retryable: true },
    R2_NOT_CONFIGURED: { suggestion: '在服务器初始化配置中重新填写 R2 存储信息。', retryable: true },
    PROVIDER_RESULT_INVALID: { suggestion: '检查 Provider 返回的 MIME 类型与响应内容是否为有效媒体文件。', retryable: true },
  };
  return { reason, ...(guidance[category ?? ''] ?? { suggestion: '先阅读上方具体错误文字；再检查本次输入、服务配置和 Provider 控制台日志后重试。', retryable: true }) };
}

export const h3PreflightWarningSchema = z.object({
  nodeId: idSchema,
  nodeName: z.string(),
  code: z.string(),
  message: z.string(),
  path: z.string(),
});
export type H3PreflightWarning = z.infer<typeof h3PreflightWarningSchema>;

export const h3PreflightWarningsSchema = z.array(h3PreflightWarningSchema);

export const createRunInputSchema = z.object({
  projectId: idSchema,
  canvasId: idSchema.optional(),
  mode: runModeSchema.default('ALL'),
  targetNodeId: idSchema.optional(),
  targetGroupId: idSchema.optional(),
  variables: z.record(z.string(), z.unknown()).optional(),
  /** Set only after the operator confirmed the H3 prompt warnings of this run. */
  acknowledgeH3Warnings: z.boolean().optional(),
}).superRefine((value, context) => {
  if (value.mode === 'GROUP') {
    if (!value.targetGroupId) context.addIssue({ code: 'custom', path: ['targetGroupId'], message: '请选择要运行的分组' });
    if (value.targetNodeId) context.addIssue({ code: 'custom', path: ['targetNodeId'], message: '运行分组时不能指定单个节点' });
  } else if (value.targetGroupId) {
    context.addIssue({ code: 'custom', path: ['targetGroupId'], message: '仅运行分组时可指定分组' });
  }
});
export type CreateRunInput = z.infer<typeof createRunInputSchema>;

export const confirmSubmissionNotCreatedInputSchema = z.object({
  attempt: z.number().int().positive(),
  confirmedNotCreated: z.literal(true),
  evidence: z.string().trim().min(10).max(2_000),
}).strict();
export type ConfirmSubmissionNotCreatedInput = z.infer<typeof confirmSubmissionNotCreatedInputSchema>;

export const abandonSubmissionInputSchema = z.object({ attempt: z.number().int().positive() }).strict();
export type AbandonSubmissionInput = z.infer<typeof abandonSubmissionInputSchema>;

export const runSchema = z.object({
  stopScheduling: z.boolean().optional(),
  id: idSchema,
  projectId: idSchema,
  canvasId: idSchema,
  mode: runModeSchema,
  targetNodeId: idSchema.nullable(),
  targetGroupId: idSchema.nullable().optional(),
  status: runStatusSchema,
  progress: z.number().int(),
  attempt: z.number().int(),
  errorCategory: z.string().nullable(),
  errorMessage: z.string().nullable(),
  diagnostic: runDiagnosticSchema.nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type RunDto = z.infer<typeof runSchema>;

export const nodeRunSchema = z.object({
  id: idSchema,
  runId: idSchema.optional(),
  nodeId: idSchema,
  nodeType: z.string(),
  status: nodeRunStatusSchema,
  attempt: z.number().int(),
  provider: z.string().nullable(),
  providerTaskId: z.string().nullable().optional(),
  input: z.unknown().nullable(),
  output: z.unknown().nullable(),
  errorCategory: z.string().nullable(),
  errorMessage: z.string().nullable(),
  diagnostic: runDiagnosticSchema.nullable(),
  mediaProgress: mediaDrawProgressSchema.nullable().optional(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
  updatedAt: z.string(),
});
export type NodeRunDto = z.infer<typeof nodeRunSchema>;

export const runArtifactSchema = z.object({
  id: idSchema,
  nodeRunId: idSchema.nullable(),
  assetId: idSchema.nullable(),
  kind: artifactKindSchema,
  name: z.string(),
  mimeType: z.string(),
  textContent: z.string().nullable(),
  jsonContent: z.unknown().nullable(),
  url: z.string().optional(),
  createdAt: z.string(),
});
export type RunArtifactDto = z.infer<typeof runArtifactSchema>;

export const runDetailSchema = runSchema.extend({
  nodeRuns: z.array(nodeRunSchema),
  artifacts: z.array(runArtifactSchema),
});
export type RunDetailDto = z.infer<typeof runDetailSchema>;

export const candidateProvenanceSchema = z.object({
  assetId: idSchema,
  nodeRunId: idSchema.nullable(),
  generationInputSnapshot: z.record(z.string(), z.unknown()).nullable(),
  audioPreview: z.object({
    assetId: idSchema,
    url: z.string(),
    sourceAssetId: idSchema,
    sourceStartMs: z.number().nonnegative(),
    sourceEndMs: z.number().positive(),
    durationMs: z.number().positive(),
  }).nullable(),
  audioUnavailableReason: z.string().nullable(),
});
export type CandidateProvenanceDto = z.infer<typeof candidateProvenanceSchema>;

export const nodeRuntimeSchema = nodeRunSchema.extend({
  artifacts: z.array(runArtifactSchema),
  candidateAssetIds: z.array(idSchema).optional(),
});
export type NodeRuntimeDto = z.infer<typeof nodeRuntimeSchema>;

export const installGitSkillInputSchema = z.object({
  url: z.string().url().max(1_000),
  ref: z.string().max(255).optional(),
});
export type InstallGitSkillInput = z.infer<typeof installGitSkillInputSchema>;

export const skillSourceTypeSchema = z.enum(['ZIP', 'GIT', 'SYSTEM']);
export const skillVersionSchema = z.object({
  id: idSchema,
  version: z.string().min(1).max(64),
  sourceType: skillSourceTypeSchema,
  createdAt: z.string().optional(),
});
export const skillSchema = z.object({
  id: idSchema,
  name: z.string().min(1).max(120),
  description: z.string(),
  enabled: z.boolean(),
  readOnly: z.boolean().default(false),
  versions: z.array(skillVersionSchema),
});
export type SkillDto = z.infer<typeof skillSchema>;

export const comfyUiWorkflowSchema = z.record(z.string(), z.unknown())
  .refine((workflow) => Object.keys(workflow).length > 0, '工作流 JSON 不能为空')
  .refine((workflow) => !('nodes' in workflow && 'links' in workflow), '请使用 ComfyUI 的 API Format 工作流，而不是界面格式')
  .refine((workflow) => JSON.stringify(workflow).length <= 1_000_000, '工作流 JSON 不能超过 1 MB');

export const comfyUiInputKindSchema = z.enum(['prompt', 'image', 'video', 'audio']);
export type ComfyUiInputKind = z.infer<typeof comfyUiInputKindSchema>;
export const COMFYUI_MEDIA_INPUT_LIMITS = { image: 10, video: 1, audio: 3 } as const;
const COMFYUI_NODE_MEDIA_INPUT_LIMITS: Record<string, Partial<Record<AssetKind, number>>> = {
  MiniMaxH3ReferenceToVideo: { image: 9, video: 3, audio: 3 },
};
export const comfyUiInputBindingSchema = z.object({
  id: z.string().min(1).max(64),
  kind: comfyUiInputKindSchema,
  nodeId: idSchema,
  inputName: z.string().min(1).max(200),
  label: z.string().min(1).max(120),
  classType: z.string().min(1).max(200),
  nodeTitle: z.string().min(1).max(200),
  required: z.boolean(),
});
export type ComfyUiInputBinding = z.infer<typeof comfyUiInputBindingSchema>;
export type ComfyUiMediaInputBinding = ComfyUiInputBinding & { kind: AssetKind };

export const comfyUiTemplateTargetSchema = z.object({
  targetNodeId: idSchema,
  inputNamePattern: z.string().min(1).max(200),
  sourceNodeId: idSchema,
  outputIndex: z.number().int().nonnegative(),
});
export const comfyUiTemplateMediaSlotSchema = z.object({
  index: z.number().int().nonnegative(),
  loaderNodeId: idSchema,
  loaderInputName: z.string().min(1).max(200),
  loaderClassType: z.string().min(1).max(200),
  loaderTitle: z.string().min(1).max(200),
  branchNodeIds: z.array(idSchema).min(1).max(64),
  targets: z.array(comfyUiTemplateTargetSchema).min(1).max(8),
});
export type ComfyUiTemplateMediaSlot = z.infer<typeof comfyUiTemplateMediaSlotSchema>;
export const comfyUiTemplateMediaGroupSchema = z.object({
  kind: assetKindSchema,
  capacity: z.number().int().positive().max(10),
  slots: z.array(comfyUiTemplateMediaSlotSchema).min(1).max(10),
});
export type ComfyUiTemplateMediaGroup = z.infer<typeof comfyUiTemplateMediaGroupSchema>;
export const comfyUiScalarInputBindingSchema = z.object({
  nodeId: idSchema,
  inputName: z.string().min(1).max(200),
  classType: z.string().min(1).max(200),
  nodeTitle: z.string().min(1).max(200),
});
export type ComfyUiScalarInputBinding = z.infer<typeof comfyUiScalarInputBindingSchema>;
export const comfyUiWorkflowTemplateSchema = z.object({
  prompt: comfyUiInputBindingSchema.optional(),
  media: z.array(comfyUiTemplateMediaGroupSchema).max(3),
  video: z.object({
    duration: comfyUiScalarInputBindingSchema.optional(),
    aspectRatio: comfyUiScalarInputBindingSchema.optional(),
    resolution: comfyUiScalarInputBindingSchema.optional(),
  }).optional(),
});
export type ComfyUiWorkflowTemplate = z.infer<typeof comfyUiWorkflowTemplateSchema>;

export interface InstantiatedComfyUiWorkflow {
  workflow: Record<string, unknown>;
  mediaBindings: ComfyUiMediaInputBinding[];
}

export interface ComfyUiVideoParameterValues {
  durationSeconds?: number;
  aspectRatio?: VideoAspectRatio;
  resolution?: VideoResolution;
}

interface ComfyUiApiNode {
  classType: string;
  title: string;
  inputs: Record<string, unknown>;
}

function comfyUiApiNodes(workflow: Record<string, unknown>): Map<string, ComfyUiApiNode> {
  const result = new Map<string, ComfyUiApiNode>();
  for (const [nodeId, value] of Object.entries(workflow)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    const record = value as Record<string, unknown>;
    if (typeof record.class_type !== 'string' || !record.inputs || typeof record.inputs !== 'object' || Array.isArray(record.inputs)) continue;
    const meta = record._meta && typeof record._meta === 'object' && !Array.isArray(record._meta) ? record._meta as Record<string, unknown> : {};
    result.set(nodeId, {
      classType: record.class_type,
      title: typeof meta.title === 'string' && meta.title.trim() ? meta.title.trim() : record.class_type,
      inputs: record.inputs as Record<string, unknown>,
    });
  }
  return result;
}

function comfyUiReference(value: unknown): { nodeId: string; outputIndex: number } | null {
  if (!Array.isArray(value) || value.length !== 2 || typeof value[0] !== 'string' || typeof value[1] !== 'number') return null;
  return { nodeId: value[0], outputIndex: value[1] };
}

function compareComfyNodeIds(left: string, right: string): number {
  const leftNumber = Number(left);
  const rightNumber = Number(right);
  if (Number.isFinite(leftNumber) && Number.isFinite(rightNumber) && leftNumber !== rightNumber) return leftNumber - rightNumber;
  return left.localeCompare(right, undefined, { numeric: true });
}

function promptScore(node: ComfyUiApiNode, inputName: string, value: unknown): number {
  if (typeof value !== 'string') return Number.NEGATIVE_INFINITY;
  const classType = node.classType.toLowerCase();
  const title = node.title.toLowerCase();
  const field = inputName.toLowerCase();
  if (/negative|负面|反向/.test(title)) return Number.NEGATIVE_INFINITY;
  let score = 0;
  if (field === 'prompt') score += 100;
  if (field === 'text' || field === 'value') score += 20;
  if (/prompt|提示词|input text|positive|正向/.test(title)) score += 80;
  if (/primitivestringmultiline|stringmultiline/.test(classType)) score += 50;
  if (/cliptextencode/.test(classType)) score += 30;
  return score;
}

function mediaInput(node: ComfyUiApiNode): { kind: Exclude<ComfyUiInputKind, 'prompt'>; inputName: string } | null {
  const classType = node.classType.toLowerCase();
  const candidates: Array<{ kind: Exclude<ComfyUiInputKind, 'prompt'>; inputNames: string[]; classPattern: RegExp }> = [
    { kind: 'image', inputNames: ['image'], classPattern: /load.*image|image.*loader/ },
    { kind: 'video', inputNames: ['video'], classPattern: /load.*video|video.*loader/ },
    { kind: 'audio', inputNames: ['audio'], classPattern: /load.*audio|audio.*loader/ },
  ];
  for (const candidate of candidates) {
    if (!candidate.classPattern.test(classType)) continue;
    const inputName = candidate.inputNames.find((name) => name in node.inputs && !comfyUiReference(node.inputs[name]));
    if (inputName) return { kind: candidate.kind, inputName };
  }
  return null;
}

function findComfyUiPrompt(nodes: Map<string, ComfyUiApiNode>): ComfyUiInputBinding | undefined {
  const promptCandidates = [...nodes.entries()].flatMap(([nodeId, node]) => Object.entries(node.inputs).map(([inputName, value]) => ({
    nodeId,
    node,
    inputName,
    score: promptScore(node, inputName, value),
  }))).filter((candidate) => candidate.score >= 50)
    .sort((left, right) => right.score - left.score || compareComfyNodeIds(left.nodeId, right.nodeId));
  const prompt = promptCandidates[0];
  if (!prompt) return undefined;
  return {
    id: 'prompt',
    kind: 'prompt',
    nodeId: prompt.nodeId,
    inputName: prompt.inputName,
    label: '提示词',
    classType: prompt.node.classType,
    nodeTitle: prompt.node.title,
    required: false,
  };
}

function findComfyUiVideoParameter(nodes: Map<string, ComfyUiApiNode>, kind: 'duration' | 'aspectRatio' | 'resolution'): ComfyUiScalarInputBinding | undefined {
  const candidates = [...nodes.entries()].flatMap(([nodeId, node]) => Object.entries(node.inputs).map(([inputName, value]) => {
    if (kind === 'aspectRatio' ? typeof value !== 'string' : typeof value !== 'number' || !Number.isFinite(value)) return null;
    const field = inputName.toLowerCase();
    const title = node.title.toLowerCase();
    const classType = node.classType.toLowerCase();
    let score = 0;
    if (kind === 'duration') {
      if (/duration|时长/.test(title)) score += 120;
      if (/duration|seconds?/.test(field)) score += 100;
      if (field === 'value') score += 25;
      if (/primitive(?:float|int)/.test(classType)) score += 20;
    } else if (kind === 'aspectRatio') {
      if (field === 'aspect_ratio') score += 180;
      if (/aspect|画幅|宽高比/.test(title)) score += 120;
      if (/resolution/.test(classType)) score += 60;
    } else {
      if (/resolution|分辨率/.test(title)) score += 120;
      if (/resolution/.test(classType)) score += 100;
      if (field === 'megapixels') score += 160;
    }
    return score >= 100 ? { nodeId, node, inputName, score } : null;
  }).filter((candidate): candidate is { nodeId: string; node: ComfyUiApiNode; inputName: string; score: number } => Boolean(candidate)))
    .sort((left, right) => right.score - left.score || compareComfyNodeIds(left.nodeId, right.nodeId));
  const selected = candidates[0];
  return selected ? {
    nodeId: selected.nodeId,
    inputName: selected.inputName,
    classType: selected.node.classType,
    nodeTitle: selected.node.title,
  } : undefined;
}

interface DynamicComfyTarget {
  kind: AssetKind;
  index: number;
  role: 'primary' | 'companion';
  targetNodeId: string;
  inputName: string;
  inputNamePattern: string;
  sourceNodeId: string;
  outputIndex: number;
}

function dynamicComfyTarget(targetNodeId: string, inputName: string, value: unknown): DynamicComfyTarget | null {
  const reference = comfyUiReference(value);
  if (!reference) return null;
  const patterns: Array<{ kind: AssetKind; role: DynamicComfyTarget['role']; pattern: RegExp }> = [
    { kind: 'image', role: 'primary', pattern: /^ref_images?\.ref_image_(\d+)$/i },
    { kind: 'video', role: 'primary', pattern: /^ref_videos?\.ref_video_(\d+)$/i },
    { kind: 'video', role: 'companion', pattern: /^ref_video_audios?\.ref_video_audio_(\d+)$/i },
    { kind: 'audio', role: 'primary', pattern: /^ref_audios?\.ref_audio_(\d+)$/i },
  ];
  for (const candidate of patterns) {
    const match = candidate.pattern.exec(inputName);
    if (!match?.[1]) continue;
    const index = Number(match[1]);
    return {
      kind: candidate.kind,
      index,
      role: candidate.role,
      targetNodeId,
      inputName,
      inputNamePattern: `${inputName.slice(0, inputName.length - match[1].length)}{index}`,
      sourceNodeId: reference.nodeId,
      outputIndex: reference.outputIndex,
    };
  }
  return null;
}

function dynamicComfyTargets(nodes: Map<string, ComfyUiApiNode>): DynamicComfyTarget[] {
  return [...nodes.entries()].flatMap(([targetNodeId, node]) => Object.entries(node.inputs)
    .map(([inputName, value]) => dynamicComfyTarget(targetNodeId, inputName, value))
    .filter((target): target is DynamicComfyTarget => Boolean(target)));
}

function comfyUiMediaInputLimitFromTargets(
  kind: AssetKind,
  nodes: Map<string, ComfyUiApiNode>,
  targets: DynamicComfyTarget[],
): number {
  const nodeLimits = targets
    .filter((target) => target.kind === kind && target.role === 'primary')
    .map((target) => COMFYUI_NODE_MEDIA_INPUT_LIMITS[nodes.get(target.targetNodeId)?.classType ?? '']?.[kind])
    .filter((limit): limit is number => limit !== undefined);
  return Math.min(COMFYUI_MEDIA_INPUT_LIMITS[kind], ...nodeLimits);
}

export function comfyUiMediaInputLimit(workflow: Record<string, unknown>, kind: AssetKind): number {
  const nodes = comfyUiApiNodes(workflow);
  return comfyUiMediaInputLimitFromTargets(kind, nodes, dynamicComfyTargets(nodes));
}

function findMediaBranch(nodes: Map<string, ComfyUiApiNode>, sourceNodeId: string, kind: AssetKind, visiting = new Set<string>()): string[] | null {
  if (visiting.has(sourceNodeId)) return null;
  const node = nodes.get(sourceNodeId);
  if (!node) return null;
  const detected = mediaInput(node);
  if (detected?.kind === kind) return [sourceNodeId];
  const nextVisiting = new Set(visiting).add(sourceNodeId);
  for (const value of Object.values(node.inputs)) {
    const reference = comfyUiReference(value);
    if (!reference) continue;
    const upstream = findMediaBranch(nodes, reference.nodeId, kind, nextVisiting);
    if (upstream) return [...upstream, sourceNodeId];
  }
  return null;
}

export function compileComfyUiWorkflowTemplate(workflow: Record<string, unknown>): ComfyUiWorkflowTemplate {
  const nodes = comfyUiApiNodes(workflow);
  const prompt = findComfyUiPrompt(nodes);
  const duration = findComfyUiVideoParameter(nodes, 'duration');
  const aspectRatio = findComfyUiVideoParameter(nodes, 'aspectRatio');
  const resolution = findComfyUiVideoParameter(nodes, 'resolution');
  const targets = dynamicComfyTargets(nodes);
  const media: ComfyUiTemplateMediaGroup[] = [];

  for (const kind of ['image', 'video', 'audio'] as const) {
    const primaryTargets = targets.filter((target) => target.kind === kind && target.role === 'primary')
      .sort((left, right) => left.index - right.index || compareComfyNodeIds(left.sourceNodeId, right.sourceNodeId));
    const slots: ComfyUiTemplateMediaSlot[] = [];
    for (const primary of primaryTargets) {
      const branch = findMediaBranch(nodes, primary.sourceNodeId, kind);
      if (!branch?.length) continue;
      const loaderNodeId = branch[0]!;
      const loader = nodes.get(loaderNodeId)!;
      const loaderInput = mediaInput(loader);
      if (!loaderInput || loaderInput.kind !== kind) continue;
      const companionTargets = targets.filter((target) => target.kind === kind && target.index === primary.index && target.role === 'companion');
      const slotTargets = [primary, ...companionTargets.filter((target) => findMediaBranch(nodes, target.sourceNodeId, kind)?.[0] === loaderNodeId)];
      const branchNodeIds = new Set(branch);
      for (const target of slotTargets) for (const nodeId of findMediaBranch(nodes, target.sourceNodeId, kind) ?? []) branchNodeIds.add(nodeId);
      slots.push({
        index: primary.index,
        loaderNodeId,
        loaderInputName: loaderInput.inputName,
        loaderClassType: loader.classType,
        loaderTitle: loader.title,
        branchNodeIds: [...branchNodeIds],
        targets: slotTargets.map((target) => ({
          targetNodeId: target.targetNodeId,
          inputNamePattern: target.inputNamePattern,
          sourceNodeId: target.sourceNodeId,
          outputIndex: target.outputIndex,
        })),
      });
    }
    const capacity = comfyUiMediaInputLimitFromTargets(kind, nodes, primaryTargets);
    if (slots.length) media.push({ kind, capacity, slots: slots.slice(0, capacity) });
  }
  return comfyUiWorkflowTemplateSchema.parse({
    ...(prompt ? { prompt } : {}),
    media,
    ...(duration || aspectRatio || resolution ? { video: { ...(duration ? { duration } : {}), ...(aspectRatio ? { aspectRatio } : {}), ...(resolution ? { resolution } : {}) } } : {}),
  });
}

function formatComfyInputName(pattern: string, index: number): string {
  return pattern.replace('{index}', String(index));
}

function rewriteComfyBranchReferences(value: unknown, nodeIds: Map<string, string>): unknown {
  const reference = comfyUiReference(value);
  if (reference) return [nodeIds.get(reference.nodeId) ?? reference.nodeId, reference.outputIndex];
  if (Array.isArray(value)) return value.map((item) => rewriteComfyBranchReferences(item, nodeIds));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, item]) => [key, rewriteComfyBranchReferences(item, nodeIds)]));
  return value;
}

function removeDynamicComfyTargets(graph: Record<string, unknown>): void {
  for (const value of Object.values(graph)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    const inputs = (value as { inputs?: unknown }).inputs;
    if (!inputs || typeof inputs !== 'object' || Array.isArray(inputs)) continue;
    for (const inputName of Object.keys(inputs)) {
      if (/^(?:ref_images?\.ref_image_|ref_videos?\.ref_video_|ref_video_audios?\.ref_video_audio_|ref_audios?\.ref_audio_)\d+$/i.test(inputName)) {
        delete (inputs as Record<string, unknown>)[inputName];
      }
    }
  }
}

function uniqueComfyNodeId(graph: Record<string, unknown>, base: string): string {
  if (!(base in graph)) return base;
  let suffix = 2;
  while (`${base}_${suffix}` in graph) suffix += 1;
  return `${base}_${suffix}`;
}

export function randomizeComfyUiWorkflowSeeds(
  workflow: Record<string, unknown>,
  nextSeed: () => number = () => Math.floor(Math.random() * (COMFYUI_MAX_SAFE_SEED + 1)),
  excludedSeeds: Iterable<number> = [],
): { workflow: Record<string, unknown>; seeds: ComfyUiSeedValue[] } {
  const graph = structuredClone(workflow);
  const seeds: ComfyUiSeedValue[] = [];
  const used = new Set(excludedSeeds);
  for (const [nodeId, value] of Object.entries(graph)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    const inputs = (value as { inputs?: unknown }).inputs;
    if (!inputs || typeof inputs !== 'object' || Array.isArray(inputs)) continue;
    for (const [inputName, current] of Object.entries(inputs)) {
      if (!/(?:^|_)seed$/i.test(inputName) || typeof current !== 'number') continue;
      let generated = nextSeed();
      if (!Number.isSafeInteger(generated) || generated < 0 || generated > COMFYUI_MAX_SAFE_SEED) {
        throw new Error(`ComfyUI 随机种必须是 0-${COMFYUI_MAX_SAFE_SEED} 的安全整数`);
      }
      while (used.has(generated)) generated = generated === COMFYUI_MAX_SAFE_SEED ? 0 : generated + 1;
      used.add(generated);
      (inputs as Record<string, unknown>)[inputName] = generated;
      seeds.push({ nodeId, inputName, value: generated });
    }
  }
  return { workflow: graph, seeds };
}

export function applyComfyUiWorkflowSeeds(
  workflow: Record<string, unknown>,
  seedValues: readonly ComfyUiSeedValue[],
): { workflow: Record<string, unknown>; seeds: ComfyUiSeedValue[] } {
  const graph = structuredClone(workflow);
  const seeds = comfyUiSeedValuesSchema.parse(seedValues);
  const targets = new Set<string>();
  for (const seed of seeds) {
    const target = `${seed.nodeId}\u0000${seed.inputName}`;
    if (targets.has(target)) throw new Error(`随机种目标重复：${seed.nodeId}.${seed.inputName}`);
    targets.add(target);
    const node = graph[seed.nodeId];
    if (!node || typeof node !== 'object' || Array.isArray(node)) throw new Error(`找不到随机种节点 ${seed.nodeId}`);
    const inputs = (node as { inputs?: unknown }).inputs;
    if (!inputs || typeof inputs !== 'object' || Array.isArray(inputs)) throw new Error(`随机种节点 ${seed.nodeId} 缺少 inputs`);
    const current = (inputs as Record<string, unknown>)[seed.inputName];
    if (!/(?:^|_)seed$/i.test(seed.inputName) || typeof current !== 'number') {
      throw new Error(`找不到随机种输入 ${seed.nodeId}.${seed.inputName}`);
    }
    (inputs as Record<string, unknown>)[seed.inputName] = seed.value;
  }
  return { workflow: graph, seeds };
}

export function instantiateComfyUiWorkflow(
  workflow: Record<string, unknown>,
  template: ComfyUiWorkflowTemplate,
  counts: Partial<Record<AssetKind, number>>,
  videoParameters: ComfyUiVideoParameterValues = {},
): InstantiatedComfyUiWorkflow {
  const graph = structuredClone(workflow);
  const mediaBindings: ComfyUiMediaInputBinding[] = [];
  removeDynamicComfyTargets(graph);
  for (const group of template.media) {
    const count = counts[group.kind] ?? 0;
    const capacity = Math.min(group.capacity, comfyUiMediaInputLimit(workflow, group.kind));
    if (!Number.isInteger(count) || count < 0 || count > capacity) throw new Error(`${group.kind} 输入数量超过模板支持范围 0-${capacity}`);
    for (let index = 0; index < count; index += 1) {
      const sourceSlot = group.slots[index] ?? group.slots[0]!;
      let loaderNodeId = sourceSlot.loaderNodeId;
      let targets = sourceSlot.targets;
      if (index >= group.slots.length) {
        const nodeIds = new Map<string, string>();
        for (const nodeId of sourceSlot.branchNodeIds) {
          const generatedId = uniqueComfyNodeId(graph, `uvb_${group.kind}_${index}_${nodeId}`);
          nodeIds.set(nodeId, generatedId);
          graph[generatedId] = null;
        }
        for (const nodeId of sourceSlot.branchNodeIds) {
          const sourceNode = graph[nodeId];
          if (!sourceNode || typeof sourceNode !== 'object' || Array.isArray(sourceNode)) throw new Error(`ComfyUI 输入原型节点不存在：${nodeId}`);
          graph[nodeIds.get(nodeId)!] = rewriteComfyBranchReferences(structuredClone(sourceNode), nodeIds);
        }
        loaderNodeId = nodeIds.get(sourceSlot.loaderNodeId)!;
        targets = sourceSlot.targets.map((target) => ({ ...target, sourceNodeId: nodeIds.get(target.sourceNodeId) ?? target.sourceNodeId }));
      }
      for (const target of targets) {
        const targetNode = graph[target.targetNodeId] as { inputs?: Record<string, unknown> } | undefined;
        if (!targetNode?.inputs) throw new Error(`ComfyUI 动态输入目标不存在：${target.targetNodeId}`);
        targetNode.inputs[formatComfyInputName(target.inputNamePattern, index)] = [target.sourceNodeId, target.outputIndex];
      }
      mediaBindings.push({
        id: `${group.kind}-${index + 1}`,
        kind: group.kind,
        nodeId: loaderNodeId,
        inputName: sourceSlot.loaderInputName,
        label: `${group.kind === 'image' ? '参考图' : group.kind === 'video' ? '参考视频' : '参考音频'} ${index + 1}`,
        classType: sourceSlot.loaderClassType,
        nodeTitle: sourceSlot.loaderTitle,
        required: false,
      });
    }
  }
  const scalarValues: Array<[ComfyUiScalarInputBinding | undefined, unknown]> = [
    [template.video?.duration, videoParameters.durationSeconds === undefined ? undefined : videoDurationSecondsSchema.parse(videoParameters.durationSeconds)],
    [template.video?.aspectRatio, videoParameters.aspectRatio === undefined ? undefined : VIDEO_ASPECT_RATIO_COMFYUI_VALUES[videoAspectRatioSchema.parse(videoParameters.aspectRatio)]],
    [template.video?.resolution, videoParameters.resolution === undefined ? undefined : VIDEO_RESOLUTION_MEGAPIXELS[videoResolutionSchema.parse(videoParameters.resolution)]],
  ];
  for (const [binding, value] of scalarValues) {
    if (!binding || value === undefined) continue;
    const target = graph[binding.nodeId] as { inputs?: Record<string, unknown> } | undefined;
    if (!target?.inputs || !(binding.inputName in target.inputs)) throw new Error(`ComfyUI 参数输入不存在：${binding.nodeTitle}.${binding.inputName}`);
    target.inputs[binding.inputName] = value;
  }
  return { workflow: graph, mediaBindings };
}

const comfyUiServerUrlSchema = z.string().trim().url().max(1_000).superRefine((value, context) => {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    context.addIssue({ code: 'custom', message: '服务器地址必须是无凭据、无查询参数的 HTTP(S) URL' });
  }
});

export const createComfyUiConfigInputSchema = z.object({
  name: z.string().trim().min(1).max(120),
  serverUrl: comfyUiServerUrlSchema,
  workflow: comfyUiWorkflowSchema,
});
export type CreateComfyUiConfigInput = z.infer<typeof createComfyUiConfigInputSchema>;
export const updateComfyUiConfigInputSchema = createComfyUiConfigInputSchema;
export type UpdateComfyUiConfigInput = z.infer<typeof updateComfyUiConfigInputSchema>;

export const comfyUiConfigSchema = createComfyUiConfigInputSchema.extend({
  id: idSchema,
  template: comfyUiWorkflowTemplateSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type ComfyUiConfigDto = z.infer<typeof comfyUiConfigSchema>;

const apiKeySchema = z.string().trim().min(1).max(2_000);
const textProviderBaseUrlSchema = z.string().trim().url().max(1_000).superRefine((value, context) => {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    context.addIssue({ code: 'custom', message: 'Base URL 必须是无凭据、无查询参数的 HTTP(S) URL' });
  }
});
const manualModelIdsSchema = z.array(textModelIdSchema).max(100).default([]);
const visionModelIdsSchema = z.array(textModelIdSchema).max(100).default([]);
const audioModelIdsSchema = z.array(textModelIdSchema).max(100).optional();

export const createTextProviderConfigInputSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('deepseek'), apiKey: apiKeySchema, visionModelIds: visionModelIdsSchema, audioModelIds: audioModelIdsSchema }),
  z.object({
    kind: z.literal('openai-compatible'),
    name: z.string().trim().min(1).max(120),
    baseUrl: textProviderBaseUrlSchema,
    apiKey: apiKeySchema,
    manualModelIds: manualModelIdsSchema,
    visionModelIds: visionModelIdsSchema,
    audioModelIds: audioModelIdsSchema,
  }),
]);
export type CreateTextProviderConfigInput = z.infer<typeof createTextProviderConfigInputSchema>;

export const updateTextProviderConfigInputSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('deepseek'), apiKey: apiKeySchema.optional(), visionModelIds: visionModelIdsSchema.optional(), audioModelIds: audioModelIdsSchema }),
  z.object({
    kind: z.literal('openai-compatible'),
    name: z.string().trim().min(1).max(120),
    baseUrl: textProviderBaseUrlSchema,
    apiKey: apiKeySchema.optional(),
    manualModelIds: manualModelIdsSchema,
    visionModelIds: visionModelIdsSchema.optional(),
    audioModelIds: audioModelIdsSchema,
  }),
]);
export type UpdateTextProviderConfigInput = z.infer<typeof updateTextProviderConfigInputSchema>;

export const textProviderModelSchema = z.object({
  id: textModelIdSchema,
  source: z.enum(['discovered', 'manual']),
  supportsVision: z.boolean(),
  supportsAudio: z.boolean().optional(),
});
export type TextProviderModelDto = z.infer<typeof textProviderModelSchema>;

export const textProviderConfigSchema = z.object({
  id: idSchema,
  name: z.string(),
  kind: textProviderKindSchema,
  baseUrl: z.string(),
  apiKeyHint: z.string(),
  models: z.array(textProviderModelSchema),
  modelsFetchedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type TextProviderConfigDto = z.infer<typeof textProviderConfigSchema>;

export const mediaNamingModelPreferenceSchema = z.object({
  textProviderConfigId: idSchema.nullable(),
  textModelId: textModelIdSchema.nullable(),
}).superRefine((value, context) => {
  if (Boolean(value.textProviderConfigId) !== Boolean(value.textModelId)) {
    context.addIssue({ code: 'custom', message: '自动命名供应商和模型必须同时设置或同时清空' });
  }
});
export type MediaNamingModelPreference = z.infer<typeof mediaNamingModelPreferenceSchema>;
export const updateMediaNamingModelPreferenceInputSchema = mediaNamingModelPreferenceSchema;
export type UpdateMediaNamingModelPreferenceInput = z.infer<typeof updateMediaNamingModelPreferenceInputSchema>;

export const optimizeVideoPromptInputSchema = z.object({
  projectId: idSchema,
  canvasId: idSchema.optional(),
  nodeId: idSchema,
  canvasRevision: z.number().int().nonnegative(),
  content: richTextContentSchema,
  targetModel: promptOptimizerTargetSchema,
  textProviderConfigId: idSchema,
  textModelId: textModelIdSchema,
});
export type OptimizeVideoPromptInput = z.infer<typeof optimizeVideoPromptInputSchema>;
export const optimizeVideoPromptResultSchema = z.object({ text: z.string(), providerText: z.string() });
export type OptimizeVideoPromptResult = z.infer<typeof optimizeVideoPromptResultSchema>;

export const serverSetupStateSchema = z.enum(['REQUIRED', 'INITIALIZING', 'READY', 'DEGRADED']);
export type ServerSetupState = z.infer<typeof serverSetupStateSchema>;

const databaseUrlSchema = z.string().trim().min(1).max(2_000);
export const serverDatabaseConfigSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('sqlite') }),
  z.object({ kind: z.literal('mysql'), url: databaseUrlSchema.refine((value) => value.startsWith('mysql://') || value.startsWith('mariadb://'), '请输入 MySQL/MariaDB 连接地址') }),
  z.object({ kind: z.literal('postgresql'), url: databaseUrlSchema.refine((value) => value.startsWith('postgresql://') || value.startsWith('postgres://'), '请输入 PostgreSQL 连接地址') }),
]);
export type ServerDatabaseConfig = z.infer<typeof serverDatabaseConfigSchema>;

export const serverStorageConfigSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('local') }),
  z.object({
    kind: z.literal('r2'),
    accountId: z.string().trim().min(1).max(128),
    endpoint: z.string().trim().url().max(1_000),
    region: z.string().trim().min(1).max(64).default('auto'),
    accessKeyId: z.string().trim().min(1).max(512),
    secretAccessKey: z.string().trim().min(1).max(2_000),
    bucketName: z.string().trim().min(1).max(255),
    keyPrefix: z.string().trim().min(1).max(128).default('users'),
  }),
]);
export type ServerStorageConfig = z.infer<typeof serverStorageConfigSchema>;

export const initializeServerInputSchema = z.object({
  database: serverDatabaseConfigSchema,
  storage: serverStorageConfigSchema,
});
export type InitializeServerInput = z.infer<typeof initializeServerInputSchema>;
export const testServerDatabaseInputSchema = z.object({ database: serverDatabaseConfigSchema });
export type TestServerDatabaseInput = z.infer<typeof testServerDatabaseInputSchema>;
export const testServerStorageInputSchema = z.object({ storage: serverStorageConfigSchema });
export type TestServerStorageInput = z.infer<typeof testServerStorageInputSchema>;

export const serverSetupStatusSchema = z.object({
  state: serverSetupStateSchema,
  runtime: z.enum(['local', 'docker']),
  databaseKind: z.enum(['sqlite', 'mysql', 'postgresql']).nullable(),
  storageKind: z.enum(['local', 'r2']).nullable(),
  issue: z.string().nullable(),
});
export type ServerSetupStatus = z.infer<typeof serverSetupStatusSchema>;

export const serverConnectionTestResultSchema = z.object({ ok: z.literal(true), message: z.string() });
export type ServerConnectionTestResult = z.infer<typeof serverConnectionTestResultSchema>;

export const imageProviderProtocolSchema = z.enum(['apimart-async', 'openai-images']);
export type ImageProviderProtocol = z.infer<typeof imageProviderProtocolSchema>;
export const createImageProviderConfigInputSchema = z.object({
  name: z.string().trim().min(1).max(120),
  protocol: imageProviderProtocolSchema,
  baseUrl: z.string().trim().url().max(1_000),
  apiKey: z.string().trim().min(1).max(2_000),
  models: z.array(textModelIdSchema).min(1).max(100),
  enabled: z.boolean().default(true),
});
export type CreateImageProviderConfigInput = z.infer<typeof createImageProviderConfigInputSchema>;
export const updateImageProviderConfigInputSchema = z.object({
  name: z.string().trim().min(1).max(120),
  baseUrl: z.string().trim().url().max(1_000),
  apiKey: z.string().trim().min(1).max(2_000).optional(),
  models: z.array(textModelIdSchema).min(1).max(100),
  enabled: z.boolean(),
});
export type UpdateImageProviderConfigInput = z.infer<typeof updateImageProviderConfigInputSchema>;
export const testImageProviderConnectionInputSchema = createImageProviderConfigInputSchema.pick({ protocol: true, baseUrl: true, apiKey: true });
export type TestImageProviderConnectionInput = z.infer<typeof testImageProviderConnectionInputSchema>;
export const imageProviderConfigSchema = z.object({
  id: idSchema,
  name: z.string().trim().min(1).max(120),
  protocol: imageProviderProtocolSchema,
  baseUrl: z.string().trim().url().max(1_000),
  apiKeyHint: z.string(),
  models: z.array(textModelIdSchema).min(1).max(100),
  enabled: z.boolean(),
});
export type ImageProviderConfigDto = z.infer<typeof imageProviderConfigSchema>;

export const autoDlApiTokenSchema = z.string().trim().min(1).max(2_000);
export const updateAutoDlConfigInputSchema = z.object({
  apiToken: z.string().trim().min(1).max(50_000).optional(),
  apiTokens: z.array(autoDlApiTokenSchema).min(1).max(100).optional(),
  enabled: z.boolean(),
});
export type UpdateAutoDlConfigInput = z.infer<typeof updateAutoDlConfigInputSchema>;
export const testAutoDlConnectionInputSchema = z.object({
  apiToken: z.string().trim().min(1).max(50_000).optional(),
  apiTokens: z.array(autoDlApiTokenSchema).min(1).max(100).optional(),
});
export type TestAutoDlConnectionInput = z.infer<typeof testAutoDlConnectionInputSchema>;
export const autoDlConfigSchema = z.object({
  id: idSchema,
  apiTokenHint: z.string(),
  apiTokenHints: z.array(z.string()).default([]).optional(),
  tokenCount: z.number().int().min(1).default(1).optional(),
  enabled: z.boolean(),
  models: z.array(autoDlModelSchema).length(autoDlModelSchema.options.length),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type AutoDlConfigDto = z.infer<typeof autoDlConfigSchema>;

export const generationSettingsSchema = z.object({
  concurrency: z.number().int().min(1).max(64),
});
export type GenerationSettings = z.infer<typeof generationSettingsSchema>;

export const generationDefaultsSchema = z.object({
  text: z.object({
    textProviderConfigId: idSchema,
    textModelId: textModelIdSchema,
  }).nullable(),
  image: z.object({
    imageProviderConfigId: idSchema,
    imageModelId: textModelIdSchema,
    imageVersion: apiMartImageVersionSchema.optional(),
  }).nullable(),
  video: z.discriminatedUnion('provider', [
    z.object({ provider: z.literal('comfyui'), comfyUiConfigId: idSchema }),
    z.object({ provider: z.literal('autodl'), autoDlModel: autoDlModelSchema }),
    z.object({ provider: z.literal('libtv'), libtvModel: libTvModelSchema }),
    z.object({ provider: z.literal('wan'), integration: videoIntegrationOptionsSchema.optional() }),
    z.object({ provider: z.literal('scail'), integration: videoIntegrationOptionsSchema.optional() }),
  ]).nullable(),
});
export type GenerationDefaults = z.infer<typeof generationDefaultsSchema>;
export const updateGenerationDefaultsInputSchema = generationDefaultsSchema;
export type UpdateGenerationDefaultsInput = z.infer<typeof updateGenerationDefaultsInputSchema>;

export const capabilitiesSchema = z.object({
  image: z.object({ model: z.string().nullable(), models: z.array(z.string()), maxReferenceImages: z.literal(16), enabled: z.boolean() }),
  video: z.object({
    comfyui: z.object({ enabled: z.boolean(), reason: z.string().nullable() }),
    autodl: z.object({ enabled: z.boolean(), reason: z.string().nullable(), models: z.array(autoDlModelSchema) }),
    libtv: z.object({ enabled: z.boolean(), reason: z.string().nullable(), models: z.array(z.string()) }),
    wan: z.object({ enabled: z.boolean(), reason: z.string().nullable(), models: z.array(z.string()) }).optional(),
    scail: z.object({ enabled: z.boolean(), reason: z.string().nullable(), models: z.array(z.string()) }).optional(),
  }),
});
export type Capabilities = z.infer<typeof capabilitiesSchema>;

export interface GraphValidationResult {
  valid: boolean;
  errors: string[];
  order: string[];
}

export function validateRunnableGraph(graph: CanvasGraph): GraphValidationResult {
  const nodeIds = new Set(graph.nodes.map((node) => node.id));
  const indegree = new Map(graph.nodes.map((node) => [node.id, 0]));
  const targets = new Map(graph.nodes.map((node) => [node.id, [] as string[]]));
  const incoming = new Map(graph.nodes.map((node) => [node.id, [] as string[]]));
  const errors: string[] = [];

  if (graph.nodes.some((node) => node.type === 'skill.prompt' && !node.disabled && node.config.skillVersionId === 'unconfigured')) {
    errors.push('Skill 节点尚未选择版本');
  }
  if (graph.nodes.some((node) => (node.type === 'generate.text' || node.type === 'skill.prompt')
    && !node.disabled
    && (!node.config.textProviderConfigId || !(node.config.textModelId ?? node.config.model)))) {
    errors.push('生文节点尚未选择生文服务和模型');
  }
  if (graph.nodes.some((node) => (node.type === 'generate.text' || node.type === 'generate.image') && !node.disabled
    && !(node.config.content?.template ?? node.config.prompt).trim()
    && !(node.type === 'generate.text' && node.config.content?.skillVersionIds?.length))) {
    errors.push('生成节点内容不能为空');
  }
  if (graph.nodes.some((node) => node.type === 'generate.image' && node.config.imageAssetIds.length > 0)) {
    errors.push('生图节点的参考图片必须来自上游素材节点');
  }

  for (const edge of graph.edges) {
    if (!nodeIds.has(edge.source) || !nodeIds.has(edge.target)) {
      errors.push(`连线 ${edge.id} 引用了不存在的节点`);
      continue;
    }
    targets.get(edge.source)?.push(edge.target);
    incoming.get(edge.target)?.push(edge.source);
    indegree.set(edge.target, (indegree.get(edge.target) ?? 0) + 1);
  }

  const ancestorCache = new Map<string, Set<string>>();
  const ancestorsOf = (nodeId: string, visiting = new Set<string>()): Set<string> => {
    const cached = ancestorCache.get(nodeId);
    if (cached) return cached;
    if (visiting.has(nodeId)) return new Set();
    const nextVisiting = new Set(visiting).add(nodeId);
    const ancestors = new Set<string>();
    for (const sourceId of incoming.get(nodeId) ?? []) {
      ancestors.add(sourceId);
      for (const ancestorId of ancestorsOf(sourceId, nextVisiting)) ancestors.add(ancestorId);
    }
    ancestorCache.set(nodeId, ancestors);
    return ancestors;
  };
  for (const node of graph.nodes) {
    const allowed = ancestorsOf(node.id);
    for (const mentionId of node.config.content?.mentions ?? []) {
      if (!allowed.has(mentionId)) errors.push(`节点 ${node.name} 引用了非上游节点`);
    }
  }

  const queue = graph.nodes.filter((node) => indegree.get(node.id) === 0).map((node) => node.id);
  const order: string[] = [];
  for (let index = 0; index < queue.length; index += 1) {
    const id = queue[index];
    if (!id) continue;
    order.push(id);
    for (const target of targets.get(id) ?? []) {
      const remaining = (indegree.get(target) ?? 1) - 1;
      indegree.set(target, remaining);
      if (remaining === 0) queue.push(target);
    }
  }
  if (order.length !== graph.nodes.length) errors.push('画布包含循环依赖');

  return { valid: errors.length === 0, errors, order };
}

export function renderRichTextTemplate(template: string, resolveMention: (nodeId: string) => string): string {
  return template.replace(/\{\{node:([^{}]+)\}\}/g, (_token, nodeId: string) => resolveMention(nodeId));
}
export * from './canvas-operations.js';
export * from './canvas-agent.js';
export * from './canvas-layout.js';
