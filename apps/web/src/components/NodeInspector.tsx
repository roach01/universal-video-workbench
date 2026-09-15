import AudioRangeEditor from './AudioRangeEditor';
import { productionRunDisabledReason } from '../lib/production-run-readiness';
import {
  AUTO_DL_DEFAULT_MODEL,
  AUTO_DL_MODEL_CAPABILITIES,
  autoDlModelSchema,
  autoDlVideoDimensions,
  isApiMartGptImage25,
  VIDEO_RESOLUTION_MEGAPIXELS,
  normalizeComfyUiReferenceRole,
  productionVariablesSchema,
  promptOptimizerTargetSchema,
  resolveNodeProductionContext,
  richTextContentSchema,
  sceneLocationsForContext,
  videoAspectRatioSchema,
  videoDimensions,
  videoResolutionSchema,
  type ComfyUiConfigDto,
  type AutoDlConfigDto,
  type CompiledNodeProductionContext,
  type ImageProviderConfigDto,
  type OptimizeVideoPromptInput,
  type OptimizeVideoPromptResult,
  type PromptReferenceRole,
  type ProductionVariables,
  type ProjectProductionContext,
  type RichTextContent,
  type SceneProductionContext,
  type TextProviderConfigDto,
  type VideoAspectRatio,
  type VideoResolution,
} from '@uvb/contracts';
import { Check, ChevronDown, CircleAlert, Copy, LoaderCircle, Pencil, Play, Sparkles, Trash2, Undo2, Ungroup, X } from 'lucide-react';
import { memo, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { referenceNamesForRun } from '../lib/node-references';
import type { MediaAsset, SkillOption, WorkflowNode, WorkflowNodeData } from '../types';
import ArtifactPreviewList from './ArtifactPreviewList';
import SubmissionReviewAction, { submissionRunBlockedReason } from './SubmissionReviewAction';
import MediaPreview from './MediaPreview';
import NodeReferenceText from './NodeReferenceText';
import ProductionVariablesEditor from './ProductionVariablesEditor';
import RichTextEditor, { richTextContentFromTemplate } from './RichTextEditor';
import AppSelect from './ui/AppSelect';
import VideoIntegrationFields from './VideoIntegrationFields';
import type { VideoIntegrationOptions } from '@uvb/contracts';
import { NodeReferenceButton } from './ui/NodeReference';
import { referencePreviewForNode } from './ui/ReferenceTooltip';

const videoAspectRatioOptions: Array<{ value: VideoAspectRatio; label: string; description: string }> = [
  { value: '16:9', label: '16:9 横屏', description: '宽银幕' },
  { value: '9:16', label: '9:16 竖屏', description: '竖版宽银幕' },
  { value: '1:1', label: '1:1 方形', description: '方形画布' },
  { value: '4:3', label: '4:3 横屏', description: '标准画幅' },
  { value: '3:4', label: '3:4 竖屏', description: '竖版标准画幅' },
  { value: '3:2', label: '3:2 横屏', description: '照片画幅' },
  { value: '2:3', label: '2:3 竖屏', description: '竖版照片画幅' },
  { value: '21:9', label: '21:9 超宽屏', description: '电影宽银幕' },
];
const mediaGenerationCountOptions = Array.from({ length: 10 }, (_, index) => ({
  value: String(index + 1),
  label: index === 0 ? '单张 / 单条' : `${index + 1} 连抽`,
  description: index === 0 ? '完成后立即显示' : '逐抽返回；续跑只补未完成项',
}));

function Mention({ node, onHighlight }: { node: WorkflowNode; onHighlight: (id: string) => void }) {
  const output = node.data.output;
  if (!output) return null;
  return <NodeReferenceButton name={node.data.name} source={referencePreviewForNode(node)} side="left" className="mention" onClick={() => onHighlight(node.id)} />;
}

interface NodeInspectorProps {
  readOnly?: boolean;
  node: WorkflowNode | null;
  upstream: WorkflowNode[];
  directUpstream?: WorkflowNode[];
  replacementCandidates?: WorkflowNode[];
  assets: MediaAsset[];
  onChange: (patch: Partial<WorkflowNodeData>) => void;
  onRun: () => void;
  onReview?: (nodeId: string, assetId: string, status: 'selected' | 'accepted' | 'rejected', note: string) => Promise<void>;
  onDuplicate: () => void;
  onRemoveFromGroup: () => void;
  onDelete: () => void;
  onChooseAssets: () => void;
  onHighlight: (id: string) => void;
  onReplaceReference?: (previousNodeId: string, nextNodeId: string) => void;
  onRenameAsset: (assetId: string, name: string) => Promise<void>;
  onClearAssetImageAnalysis?: (assetId: string) => Promise<void>;
  skills?: SkillOption[];
  comfyUiConfigs?: ComfyUiConfigDto[];
  autoDlConfig?: AutoDlConfigDto | null;
  textProviderConfigs?: TextProviderConfigDto[];
  imageProviderConfigs?: ImageProviderConfigDto[];
  referenceRoles?: Record<string, PromptReferenceRole>;
  onChangeReferenceRole?: (sourceNodeId: string, role: PromptReferenceRole) => void;
  onOptimizeVideoPrompt?: (input: Omit<OptimizeVideoPromptInput, 'projectId' | 'canvasRevision'>) => Promise<OptimizeVideoPromptResult>;
  projectContext?: ProjectProductionContext;
  sceneContext?: SceneProductionContext;
  groupContext?: ProductionVariables;
  compiledProduction?: CompiledNodeProductionContext;
}

function TextModelFields({ configs, providerConfigId, modelId, onChange, prefix = '' }: {
  configs: TextProviderConfigDto[];
  providerConfigId: string | undefined;
  modelId: string | undefined;
  onChange: (providerConfigId: string | undefined, modelId: string | undefined) => void;
  prefix?: string;
}) {
  const selectedConfig = configs.find((config) => config.id === providerConfigId);
  const missingConfig = Boolean(providerConfigId && !selectedConfig);
  const available = selectedConfig?.models.some((model) => model.id === modelId) ?? false;
  const modelOptions = [
    { value: 'unconfigured', label: selectedConfig ? '请选择模型' : '请先选择生文服务' },
    ...(modelId && !available ? [{ value: modelId, label: modelId, description: '当前不可用' }] : []),
    ...(selectedConfig?.models.map((model) => ({ value: model.id, label: model.id, ...(model.source === 'manual' ? { description: '手动模型' } : {}) })) ?? []),
  ];
  const providerOptions = [
    { value: 'unconfigured', label: '请选择生文服务' },
    ...(missingConfig ? [{ value: providerConfigId!, label: '待重新配置', description: '原配置已删除' }] : []),
    ...configs.map((config) => ({ value: config.id, label: config.name, description: config.kind === 'deepseek' ? 'DeepSeek' : 'OpenAI 通用' })),
  ];
  return <>
    <div className="field"><span>{prefix}生文服务</span><AppSelect ariaLabel={`${prefix}生文服务`} value={providerConfigId ?? 'unconfigured'} onValueChange={(value) => {
      if (value === 'unconfigured') { onChange(undefined, undefined); return; }
      const next = configs.find((config) => config.id === value);
      onChange(value, next?.models.length === 1 ? next.models[0]!.id : undefined);
    }} options={providerOptions} /></div>
    <div className="field"><span>{prefix}生文模型</span><AppSelect ariaLabel={`${prefix}生文模型`} value={modelId ?? 'unconfigured'} disabled={!selectedConfig} onValueChange={(value) => onChange(selectedConfig?.id, value === 'unconfigured' ? undefined : value)} options={modelOptions} /></div>
    {!configs.length && <div className="provider-note muted">尚无生文配置，<a href="/settings">前往系统设置</a>。</div>}
  </>;
}

function ImageModelFields({ configs, providerConfigId, modelId, onChange }: {
  configs: ImageProviderConfigDto[];
  providerConfigId: string | undefined;
  modelId: string | undefined;
  onChange: (providerConfigId: string | undefined, modelId: string | undefined) => void;
}) {
  const selectedConfig = configs.find((config) => config.id === providerConfigId);
  const missingConfig = Boolean(providerConfigId && !selectedConfig);
  const modelAvailable = Boolean(selectedConfig && modelId && selectedConfig.models.includes(modelId));
  return <>
    <div className="field"><span>生图服务</span><AppSelect ariaLabel="生图服务" value={providerConfigId ?? 'automatic'} onValueChange={(value) => {
      if (value === 'automatic') { onChange(undefined, undefined); return; }
      const next = configs.find((config) => config.id === value);
      onChange(value, next?.models.length === 1 ? next.models[0] : undefined);
    }} options={[
      { value: 'automatic', label: '自动选择', description: '使用首个已启用服务' },
      ...(missingConfig ? [{ value: providerConfigId!, label: '待重新配置', description: '原配置已删除或停用' }] : []),
      ...configs.filter((config) => config.enabled).map((config) => ({ value: config.id, label: config.name, description: config.protocol === 'apimart-async' ? 'APIMart 异步任务' : 'OpenAI Images 兼容' })),
    ]} /></div>
    <div className="field"><span>生图模型</span><AppSelect ariaLabel="生图模型" value={modelId ?? 'automatic'} disabled={!selectedConfig} onValueChange={(value) => onChange(selectedConfig?.id, value === 'automatic' ? undefined : value)} options={[
      { value: 'automatic', label: selectedConfig ? '自动选择' : '先选择具体服务', ...(selectedConfig ? { description: '使用该服务的首个模型' } : {}) },
      ...(modelId && !modelAvailable ? [{ value: modelId, label: modelId, description: '当前不可用' }] : []),
      ...(selectedConfig?.models.map((model) => ({ value: model, label: model })) ?? []),
    ]} /></div>
    {!configs.length && <div className="provider-note muted">尚无服务器生图配置；管理员可在 <a href="/settings">系统设置</a> 中添加并启用服务。</div>}
  </>;
}

function AssetReferenceCard({ asset, onRename }: { asset: MediaAsset; onRename: (asset: MediaAsset, name: string) => Promise<void> }) {
  const [name, setName] = useState(asset.name);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  useEffect(() => setName(asset.name), [asset.name]);
  const save = async () => {
    const next = name.trim();
    if (!next || next === asset.name) { setEditing(false); return; }
    setSaving(true);
    try { await onRename(asset, next); setEditing(false); } finally { setSaving(false); }
  };
  return <div className="inspector-asset"><MediaPreview asset={asset} compact showLoading expandable={asset.kind === 'image'} /><div>{editing ? <form onSubmit={(event) => { event.preventDefault(); void save(); }} onKeyDown={(event) => { if (event.key === 'Escape') { setName(asset.name); setEditing(false); } }}><input aria-label={`重命名 ${asset.name}`} autoFocus value={name} onChange={(event) => setName(event.target.value)} /><button className="confirm" aria-label="保存名称" disabled={saving}>{saving ? <LoaderCircle className="spin" size={13} /> : <Check size={13} />}</button><button type="button" aria-label="取消重命名" onClick={() => { setName(asset.name); setEditing(false); }}><X size={13} /></button></form> : <button className="inspector-asset-name" onClick={() => setEditing(true)} title="重命名素材"><code>{asset.name}</code><Pencil size={12} /></button>}<span>{asset.meta}</span></div></div>;
}

function NodeInspector({ readOnly = false, node, upstream, directUpstream = [], replacementCandidates = [], assets, onChange, onRun, onReview, onDuplicate, onRemoveFromGroup, onDelete, onChooseAssets, onHighlight, onReplaceReference, onRenameAsset, onClearAssetImageAnalysis, skills = [], comfyUiConfigs = [], autoDlConfig = null, textProviderConfigs = [], imageProviderConfigs = [], referenceRoles = {}, onChangeReferenceRole, onOptimizeVideoPrompt, projectContext, sceneContext, groupContext, compiledProduction }: NodeInspectorProps) {
  const promptOptimization = (node?.data.config.promptOptimization && typeof node.data.config.promptOptimization === 'object'
    ? node.data.config.promptOptimization
    : { targetModel: 'minimax-h3' }) as { targetModel?: string; textProviderConfigId?: string; textModelId?: string };
  const optimizationProvider = textProviderConfigs.find((config) => config.id === promptOptimization.textProviderConfigId);
  const optimizationModelAvailable = Boolean(optimizationProvider && promptOptimization.textModelId && optimizationProvider.models.some((model) => model.id === promptOptimization.textModelId));
  const [optimizingPrompt, setOptimizingPrompt] = useState(false);
  const [optimizationError, setOptimizationError] = useState('');
  const [optimizationUndo, setOptimizationUndo] = useState<RichTextContent | null>(null);
  const [optimizedPrompt, setOptimizedPrompt] = useState(false);
  const [optimizationSettingsOverride, setOptimizationSettingsOverride] = useState<boolean | null>(null);
  const [editorRevision, setEditorRevision] = useState(0);
  const [clearingImageAnalysis, setClearingImageAnalysis] = useState(false);
  const [reviewBusy, setReviewBusy] = useState(false);
  const [reviewError, setReviewError] = useState('');
  async function saveReview(assetId: string, status: 'selected' | 'accepted' | 'rejected') {
    if (!node || !assetId) return;
    const note = status === 'accepted' ? '用户初审通过' : status === 'rejected' ? '用户标记需调整' : '';
    if (!onReview) { onChange({ ...(status === 'rejected' ? {} : { selectedOutputAssetId: assetId }), mediaReview: status === 'selected' ? undefined : { assetId, status, findings: [], note, reviewedAt: new Date().toISOString() } }); return; }
    setReviewBusy(true); setReviewError('');
    try { await onReview(node.id, assetId, status, note); }
    catch (error) { setReviewError(error instanceof Error ? error.message : '初审保存失败'); }
    finally { setReviewBusy(false); }
  }
  useEffect(() => {
    setOptimizingPrompt(false);
    setOptimizationError('');
    setOptimizationUndo(null);
    setOptimizedPrompt(false);
    setOptimizationSettingsOverride(null);
    setEditorRevision(0);
    setClearingImageAnalysis(false);
  }, [node?.id]);
  useEffect(() => {
    if (!optimizationModelAvailable) setOptimizationSettingsOverride(null);
  }, [optimizationModelAvailable]);
  if (!node) return <aside className="node-inspector"><div className="panel-title"><strong>节点设置</strong></div><div className="empty-inspector">选择节点后进行配置</div></aside>;
  const productionContext = productionVariablesSchema.parse(node.data.productionContext ?? {});
  const resolvedProduction = resolveNodeProductionContext({
    ...(projectContext ? { project: projectContext } : {}),
    ...(sceneContext ? { scene: sceneContext } : {}),
    ...(groupContext ? { group: groupContext } : {}),
    node: productionContext,
  });
  const inheritedProduction = resolveNodeProductionContext({
    ...(projectContext ? { project: projectContext } : {}),
    ...(sceneContext ? { scene: sceneContext } : {}),
    ...(groupContext ? { group: groupContext } : {}),
  });
  const isMedia = node.data.kind === 'MEDIA';
  const isAigc = ['generate.text', 'generate.image', 'generate.video', 'optimize.prompt', 'skill.prompt'].includes(node.data.nodeType);
  const isRunning = Boolean(node.data.runtime && ['WAITING', 'SUBMITTING', 'RUNNING'].includes(node.data.runtime.status));
  const videoProvider = String(node.data.config.provider ?? 'libtv');
  const parsedAutoDlModel = autoDlModelSchema.safeParse(node.data.config.autoDlModel);
  const autoDlModel = parsedAutoDlModel.success ? parsedAutoDlModel.data : AUTO_DL_DEFAULT_MODEL;
  const autoDlCapability = AUTO_DL_MODEL_CAPABILITIES[autoDlModel];
  const autoDlEnabled = Boolean(autoDlConfig?.enabled);
  const comfyUiMode = node.data.config.comfyUiMode === 'replay' ? 'replay' : 'draw';
  const replaySourceAssetId = typeof node.data.config.replaySourceAssetId === 'string' ? node.data.config.replaySourceAssetId : undefined;
  const isComfyUiOmniReference = node.data.nodeType === 'generate.video' && videoProvider === 'comfyui';
  const selectedComfyUiConfigId = String(node.data.config.comfyUiConfigId ?? 'unconfigured');
  const selectedComfyUiConfig = comfyUiConfigs.find((config) => config.id === selectedComfyUiConfigId);
  const hasSelectedComfyUiConfig = Boolean(selectedComfyUiConfig);
  const isTextNode = node.data.nodeType === 'generate.text' || node.data.nodeType === 'optimize.prompt' || node.data.nodeType === 'skill.prompt';
  const selectedTextProviderConfigId = typeof node.data.config.textProviderConfigId === 'string' ? node.data.config.textProviderConfigId : undefined;
  const selectedTextModelId = typeof node.data.config.textModelId === 'string' ? node.data.config.textModelId : typeof node.data.config.model === 'string' ? node.data.config.model : undefined;
  const selectedTextProvider = textProviderConfigs.find((config) => config.id === selectedTextProviderConfigId);
  const textUnavailable = isTextNode && (!selectedTextProvider || !selectedTextModelId || !selectedTextProvider.models.some((model) => model.id === selectedTextModelId));
  const productionBlockedReason = productionRunDisabledReason(node.data.nodeType, node.data.config);
  const baseRunDisabledReason = productionBlockedReason ? productionBlockedReason : readOnly && node.data.nodeType !== 'generate.image' && node.data.nodeType !== 'generate.video'
    ? 'Agent 编排期间只能运行图片或视频节点'
    : isRunning ? '节点正在运行'
    : textUnavailable ? '请选择生文服务和模型'
        : node.data.nodeType === 'generate.video' && videoProvider === 'autodl' && !autoDlEnabled ? '请先配置并启用 AutoDL'
          : node.data.nodeType === 'generate.video' && videoProvider === 'comfyui' && !hasSelectedComfyUiConfig ? '请选择 ComfyUI 配置'
          : node.data.nodeType === 'generate.video' && videoProvider === 'comfyui' && comfyUiMode === 'replay' && !replaySourceAssetId ? '请先从抽卡产物中选择一条视频'
          : '';
  const runButtonLabel = isRunning ? '运行中' : '运行此节点';
  const parsedVideoAspectRatio = videoAspectRatioSchema.safeParse(node.data.config.aspectRatio);
  const videoAspectRatio = parsedVideoAspectRatio.success ? parsedVideoAspectRatio.data : '16:9';
  const parsedVideoResolution = videoResolutionSchema.safeParse(node.data.config.resolution);
  const configuredVideoResolution = parsedVideoResolution.success ? parsedVideoResolution.data : '480p';
  const videoResolution = videoProvider === 'comfyui' ? comfyUiMode === 'replay' ? '1080p' : '480p' : configuredVideoResolution;
  const videoMinDurationSeconds = videoProvider === 'autodl' ? autoDlCapability.minDurationSeconds : 5;
  const videoMaxDurationSeconds = videoProvider === 'autodl' ? autoDlCapability.maxDurationSeconds : 15;
  const videoDurationSeconds = Math.min(videoMaxDurationSeconds, Math.max(videoMinDurationSeconds, Number(node.data.config.durationSeconds) || 5));
  const mediaGenerationCount = String(Math.min(10, Math.max(1, Number(node.data.config.generationCount) || 1)));
  const videoGenerationCount = comfyUiMode === 'replay' ? '1' : mediaGenerationCount;
  const autoDlDimensionAspect = ['16:9', '9:16', '1:1'].includes(videoAspectRatio) ? videoAspectRatio as '16:9' | '9:16' | '1:1' : '16:9';
  const currentVideoDimensions = videoProvider === 'autodl' && videoResolution !== '720p'
    ? autoDlVideoDimensions(autoDlDimensionAspect, videoResolution)
    : videoDimensions(videoAspectRatio, videoResolution);
  const allowedVideoResolutions = videoProvider === 'autodl'
    ? autoDlCapability.resolutions
    : (Object.keys(VIDEO_RESOLUTION_MEGAPIXELS) as VideoResolution[]).filter((resolution) => resolution !== '768p');
  const videoResolutionOptions = allowedVideoResolutions.map((resolution) => {
    const dimensions = videoProvider === 'autodl' ? autoDlVideoDimensions(autoDlDimensionAspect, resolution) : videoDimensions(videoAspectRatio, resolution);
    return { value: resolution, label: `${dimensions.width} × ${dimensions.height}`, description: `${resolution} · ${VIDEO_RESOLUTION_MEGAPIXELS[resolution]} MP` };
  });
  const selectedAssets = (node.data.assets || []).slice(0, 1).map(id => assets.find(asset => asset.id === id)).filter((asset): asset is MediaAsset => Boolean(asset));
  const selectedAsset = selectedAssets[0];
  const generatedImageAssetId = node.data.nodeType === 'generate.image'
    ? node.data.resultSnapshot?.artifacts.find((artifact) => artifact.kind === 'IMAGE' && artifact.assetId)?.assetId
    : undefined;
  const analysisAssetId = selectedAsset?.id ?? generatedImageAssetId;
  const analysisAsset = analysisAssetId ? assets.find((asset) => asset.id === analysisAssetId) : undefined;
  const artifactMentionNames = referenceNamesForRun(node.data.runtime?.input, node.data.mentionNames);
  const updateConfig = (patch: Record<string, unknown>) => onChange({ config: { ...node.data.config, ...patch } });
  const rawImageAnalysis = node.data.config.imageAnalysis;
  const nodeImageAnalysis = rawImageAnalysis && typeof rawImageAnalysis === 'object' && !Array.isArray(rawImageAnalysis)
    && typeof (rawImageAnalysis as { text?: unknown }).text === 'string'
    ? rawImageAnalysis as { assetId?: string; text: string }
    : null;
  const matchingNodeImageAnalysis = nodeImageAnalysis && (!analysisAssetId || !nodeImageAnalysis.assetId || nodeImageAnalysis.assetId === analysisAssetId)
    ? nodeImageAnalysis
    : null;
  const imageAnalysis = analysisAsset?.imageAnalysis ?? matchingNodeImageAnalysis;
  const clearImageAnalysis = async () => {
    if (analysisAsset?.imageAnalysis && onClearAssetImageAnalysis) {
      setClearingImageAnalysis(true);
      try { await onClearAssetImageAnalysis(analysisAsset.id); } catch { /* caller reports the API error */ }
      finally { setClearingImageAnalysis(false); }
      return;
    }
    updateConfig({ imageAnalysis: undefined });
  };
  const parsedContent = richTextContentSchema.safeParse(node.data.config.content);
  const richContent = parsedContent.success ? parsedContent.data : undefined;
  const fallbackContent = node.data.nodeType === 'input.text' ? String(node.data.config.text ?? '')
    : node.data.nodeType === 'skill.prompt' ? String(node.data.config.input ?? '')
      : ['generate.text', 'generate.image', 'generate.video', 'optimize.prompt'].includes(node.data.nodeType) ? String(node.data.config.prompt ?? '') : '';
  const updateContent = (content: RichTextContent) => {
    if (optimizationUndo || optimizedPrompt) {
      setOptimizationUndo(null);
      setOptimizedPrompt(false);
    }
    setOptimizationError('');
    const legacy = node.data.nodeType === 'input.text' ? { text: content.template }
      : node.data.nodeType === 'skill.prompt' ? { input: content.template }
        : ['generate.text', 'generate.image', 'generate.video', 'optimize.prompt'].includes(node.data.nodeType) ? { prompt: content.template } : {};
    updateConfig({ content, ...legacy });
  };
  const upstreamImages = upstream.filter((item) => item.data.previewAsset?.kind === 'image' || item.data.output?.kind === 'image');
  const mvConfig = node.data.config.mv as import('@uvb/contracts').MvShot | undefined;
  const legacyReferenceRoles = (node.data.config.referenceRoles ?? {}) as Record<string, PromptReferenceRole>;
  const referenceKind = (item: WorkflowNode) => item.data.nodeType === 'asset.reference' && item.data.config.videoFrame ? 'image'
    : item.data.previewAsset?.kind ?? item.data.output?.kind
      ?? (item.data.nodeType === 'generate.image' ? 'image' : item.data.nodeType === 'generate.video' ? 'video' : undefined);
  const defaultReferenceRole = (item: WorkflowNode) => referenceKind(item) === 'image' ? 'subject' : referenceKind(item) === 'video' ? (item.data.nodeType === 'generate.video' && node.data.nodeType === 'generate.video' ? 'first-frame' : 'motion') : referenceKind(item) === 'audio' ? 'audio' : 'context';
  const selectedReferenceRole = (item: WorkflowNode) => {
    const role = referenceRoles[item.id] ?? legacyReferenceRoles[item.id] ?? defaultReferenceRole(item);
    if (referenceKind(item) === 'video' && role === 'first-frame') return 'first-frame';
    return isComfyUiOmniReference ? normalizeComfyUiReferenceRole(role) : role;
  };
  const referenceRoleOptions = (item: WorkflowNode) => referenceKind(item) === 'image'
    ? isComfyUiOmniReference
      ? [{ value: 'subject', label: '人物 / 服装 / 物件' }, { value: 'first-frame', label: '首帧' }, { value: 'last-frame', label: '尾帧' }, { value: 'keyframe', label: '画面 / 构图' }, { value: 'style', label: '风格' }, { value: 'scene', label: '场景' }, { value: 'reference', label: '普通参考' }]
      : [{ value: 'subject', label: '人物 / 服装 / 物件' }, { value: 'first-frame', label: '首帧' }, { value: 'last-frame', label: '尾帧' }, { value: 'keyframe', label: '关键帧' }, { value: 'style', label: '风格' }, { value: 'scene', label: '场景' }, { value: 'reference', label: '普通参考' }]
    : referenceKind(item) === 'video'
      ? [...(item.data.nodeType === 'generate.video' ? [{ value: 'first-frame', label: '首帧（上一镜尾帧）' }] : []), { value: 'motion', label: '动作参考' }, { value: 'reference', label: '普通参考' }]
      : referenceKind(item) === 'audio'
        ? [{ value: 'audio', label: '声音参考' }, { value: 'reference', label: '普通参考' }]
        : [{ value: 'context', label: '文字上下文' }, { value: 'reference', label: '普通参考' }];
  const parsedOptimizationTarget = promptOptimizerTargetSchema.safeParse(promptOptimization.targetModel);
  const optimizationTarget = parsedOptimizationTarget.success ? parsedOptimizationTarget.data : 'minimax-h3';
  const optimizationSettingsOpen = optimizationSettingsOverride ?? !optimizationModelAvailable;
  const optimizationSelectionSummary = optimizationModelAvailable
    ? `MiniMax H3 · ${optimizationProvider!.name} / ${promptOptimization.textModelId}`
    : !promptOptimization.textProviderConfigId || !promptOptimization.textModelId
      ? '未配置生文模型'
      : !optimizationProvider ? '生文服务已失效' : '生文模型不可用';
  const currentEditorContent = richContent ?? richTextContentFromTemplate(fallbackContent, [...upstream, ...replacementCandidates]);
  const referencedInputIds = new Set([
    ...currentEditorContent.mentions,
    ...directUpstream.map((item) => item.id),
  ]);
  const seenReferencedInputIds = new Set<string>();
  const referencedInputs = [...upstream, ...directUpstream].filter((item) => {
    if (!referencedInputIds.has(item.id) || seenReferencedInputIds.has(item.id)) return false;
    seenReferencedInputIds.add(item.id);
    return true;
  });
  let pictureIndex = 0;
  let subjectIndex = 0;
  let videoIndex = 0;
  let audioIndex = 0;
  const h3ReferenceTags = new Map(referencedInputs.map((item) => {
    const kind = referenceKind(item);
    const role = selectedReferenceRole(item);
    const tags: string[] = [];
    const mediaCount = item.data.nodeType === 'asset.reference' && Array.isArray(item.data.config.assetIds)
      ? Math.max(1, item.data.config.assetIds.length)
      : 1;
    if (kind === 'image') {
      for (let index = 0; index < mediaCount; index += 1) tags.push(`<Picture ${++pictureIndex}>`);
      if (['subject', 'scene', 'style'].includes(role)) tags.push(`<Subject ${++subjectIndex}>`);
    } else if (kind === 'video') {
      if (role === 'first-frame') {
        for (let index = 0; index < mediaCount; index += 1) tags.push(`<Picture ${++pictureIndex}>`);
      } else {
        for (let index = 0; index < mediaCount; index += 1) tags.push(`<Video ${++videoIndex}>`);
      }
    } else if (kind === 'audio') {
      for (let index = 0; index < mediaCount; index += 1) tags.push(`<Audio ${++audioIndex}>`);
    }
    return [item.id, tags] as const;
  }));
  const applyEditorContent = (content: RichTextContent) => {
    updateConfig({ content, prompt: content.template });
    setEditorRevision((revision) => revision + 1);
  };
  const optimizeCurrentVideoPrompt = async () => {
    if (!onOptimizeVideoPrompt || node.data.nodeType !== 'generate.video' || !promptOptimization.textProviderConfigId || !promptOptimization.textModelId) return;
    setOptimizationUndo(null);
    setOptimizedPrompt(false);
    setOptimizingPrompt(true);
    setOptimizationError('');
    try {
      const result = await onOptimizeVideoPrompt({
        nodeId: node.id,
        content: currentEditorContent,
        targetModel: optimizationTarget,
        textProviderConfigId: promptOptimization.textProviderConfigId,
        textModelId: promptOptimization.textModelId,
      });
      setOptimizationUndo(currentEditorContent);
      applyEditorContent(richTextContentFromTemplate(result.text, [...upstream, ...replacementCandidates]));
      setOptimizedPrompt(true);
    } catch (error) {
      setOptimizationError(error instanceof Error ? error.message : '提示词优化失败');
    } finally {
      setOptimizingPrompt(false);
    }
  };
  const referencedMediaCounts = referencedInputs.reduce((counts, item) => {
    const outputKind = item.data.previewAsset?.kind ?? item.data.output?.kind
      ?? (item.data.nodeType === 'generate.image' ? 'image' : item.data.nodeType === 'generate.video' ? 'video' : undefined);
    if (item.data.nodeType === 'asset.reference' && Array.isArray(item.data.config.assetIds)) {
      if (item.data.config.videoFrame) { counts.image += 1; return counts; }
      let unresolved = item.data.config.assetIds.length;
      for (const assetId of item.data.config.assetIds) {
        const asset = assets.find((candidate) => candidate.id === assetId);
        if (!asset || !['image', 'video', 'audio'].includes(asset.kind)) continue;
        counts[asset.kind] += 1;
        unresolved -= 1;
      }
      if (unresolved > 0 && (outputKind === 'image' || outputKind === 'video' || outputKind === 'audio')) counts[outputKind] += unresolved;
      return counts;
    }
    const runtimeOutput = item.data.runtime?.output;
    const runtimeAssetIds = runtimeOutput && typeof runtimeOutput === 'object' && 'assetIds' in runtimeOutput && Array.isArray(runtimeOutput.assetIds)
      ? runtimeOutput.assetIds
      : undefined;
    const snapshotArtifacts = item.data.resultSnapshot?.artifacts.filter((artifact) => artifact.assetId && ['IMAGE', 'VIDEO', 'AUDIO'].includes(artifact.kind)) ?? [];
    const outputCount = runtimeAssetIds
      ? runtimeAssetIds.length
      : snapshotArtifacts.length
        ? snapshotArtifacts.length
        : item.data.nodeType === 'generate.image' || item.data.nodeType === 'generate.video'
          ? item.data.nodeType === 'generate.video' && item.data.config.comfyUiMode === 'replay' ? 1 : Number(item.data.config.generationCount) || 1
          : 1;
    if (outputKind === 'image' || outputKind === 'video' || outputKind === 'audio') counts[outputKind] += outputCount;
    return counts;
  }, { image: 0, video: 0, audio: 0 });
  const mediaLabels = { image: '图片', video: '视频', audio: '音频' } as const;
  const comfyInputViolation = isComfyUiOmniReference && selectedComfyUiConfig
    ? (['image', 'video', 'audio'] as const).map((kind) => {
      const count = referencedMediaCounts[kind];
      const group = selectedComfyUiConfig.template.media.find((item) => item.kind === kind);
      if (count > 0 && !group) return `当前工作流不支持${mediaLabels[kind]}引用（本次 ${count} 个）`;
      return group && count > group.capacity ? `${mediaLabels[kind]}引用 ${count} 个，当前工作流最多支持 ${group.capacity} 个` : '';
    }).find(Boolean) ?? ''
    : '';
  const autoDlInputViolation = node.data.nodeType === 'generate.video' && videoProvider === 'autodl'
    ? referencedMediaCounts.video > 0 ? 'AutoDL 这三个模型不支持视频参考输入'
      : referencedMediaCounts.image > autoDlCapability.maxImages ? `图片引用 ${referencedMediaCounts.image} 个，当前模型最多支持 ${autoDlCapability.maxImages} 个`
        : autoDlCapability.imageRequired && referencedMediaCounts.image === 0 ? '当前 AutoDL 模型至少需要 1 张参考图'
          : referencedMediaCounts.audio > autoDlCapability.maxAudio ? autoDlCapability.maxAudio ? `音频引用 ${referencedMediaCounts.audio} 个，当前模型最多支持 ${autoDlCapability.maxAudio} 个` : '当前 AutoDL 模型不支持参考音频'
            : !autoDlCapability.resolutions.includes(videoResolution as '480p' | '768p' | '1080p') ? `当前 AutoDL 模型不支持 ${videoResolution}`
              : !autoDlCapability.aspectRatios.includes(videoAspectRatio as '16:9' | '9:16' | '1:1') ? `当前 AutoDL 模型不支持 ${videoAspectRatio} 画幅`
                : videoDurationSeconds > autoDlCapability.maxDurationSeconds ? `当前 AutoDL 模型最长支持 ${autoDlCapability.maxDurationSeconds} 秒`
                  : ''
    : '';
  const runDisabledReason = submissionRunBlockedReason(node.data.runtime) || baseRunDisabledReason || comfyInputViolation || autoDlInputViolation;
  const runtimeOutputText = node.data.runtime?.output && typeof node.data.runtime.output === 'object' && 'text' in node.data.runtime.output && typeof node.data.runtime.output.text === 'string'
    ? node.data.runtime.output.text
    : '';
  return (
    <aside className="node-inspector" data-od-id="node-inspector">
      <div className="panel-title">
        <strong>节点设置</strong>
        {isAigc && <span className="inspector-run-action" title={runDisabledReason || undefined}>
          <button className="button primary inspector-run-button" aria-label={runDisabledReason && !isRunning ? `${runButtonLabel}：${runDisabledReason}` : runButtonLabel} onClick={onRun} disabled={Boolean(runDisabledReason)}>{isRunning ? <LoaderCircle className="spin" size={14} /> : <Play size={14} fill="currentColor" />}{runButtonLabel}</button>
        </span>}
      </div>
      <div className="inspector-scroll" role="region" aria-label="节点设置滚动区" tabIndex={0}>
      <fieldset className="inspector-fields" disabled={readOnly} aria-label={readOnly ? '节点只读设置' : undefined}>
        <details className="inspector-section" open key={`${node.id}-base`}>
          <summary><span>基础配置</span><small>内容、素材与引用</small><ChevronDown size={14} /></summary>
          <div className="inspector-section-body">
        {isMedia && !node.data.config.videoFrame && <><div className="selected-assets">{selectedAssets.map((asset) => <AssetReferenceCard key={asset.id} asset={asset} onRename={async (current, name) => { await onRenameAsset(current.id, name); if (node.data.name === current.name) onChange({ name, output: { ...node.data.output!, file: name } }); }} />)}</div><button className="button secondary full asset-replace-button" onClick={onChooseAssets}>{selectedAsset ? `替换${selectedAsset.kind === 'image' ? '图片' : selectedAsset.kind === 'audio' ? '声音' : '视频'}素材` : '选择素材'}</button>{selectedAsset && <small className="asset-replace-hint">替换时只显示同类型素材</small>}</>}
        <div className="field rich-editor-field">
          <span className="rich-editor-label">节点内容
            {node.data.nodeType === 'input.text' && <small>可连接图片、音频、视频或文本，再用 @ 插入引用</small>}
            {node.data.nodeType === 'generate.video' && <small>{['wan','libtv','scail'].includes(videoProvider) ? '先连接参考并用 @ 选择；运行时转换为服务所需的引用格式' : '先连接参考并用 @ 选择；H3 标签由引用用途和工作流输入顺序确定'}</small>}
          </span>
          <RichTextEditor key={node.id} {...(richContent ? { value: richContent } : {})} fallback={fallbackContent} upstream={upstream} replacementCandidates={replacementCandidates} skills={skills} enableSkills={node.data.nodeType === 'generate.text'} externalRevision={editorRevision} onChange={updateContent} onHighlight={onHighlight} {...(onReplaceReference ? { onReplaceReference } : {})} />
        </div>
        {node.data.nodeType === 'asset.reference' && Boolean(node.data.config.videoFrame) && <section className="field"><span>视频抽帧衔接</span><small>来源：{directUpstream.find(item => item.id === (node.data.config.videoFrame as { sourceNodeId: string }).sourceNodeId)?.data.name ?? (node.data.config.videoFrame as { sourceNodeId: string }).sourceNodeId}</small><small>{(node.data.config.videoFrame as { selection: { position: string; timeMs?: number } }).selection.position === 'last' ? '取来源视频的实际尾帧' : '取来源视频的指定画面'} · 生成时自动提取，不另收生图费用</small><small>连接下一镜作首帧参考；当前 H3 多参考不保证严格首帧锁定。</small></section>}
        {imageAnalysis && (node.data.nodeType === 'asset.reference' || node.data.nodeType === 'generate.image') && <section className="image-analysis-card">
          <header><span><Sparkles size={13} />识图结果</span><button type="button" aria-label="删除识图结果" title="删除识图结果" disabled={clearingImageAnalysis} onClick={() => void clearImageAnalysis()}>{clearingImageAnalysis ? <LoaderCircle className="spin" size={13} /> : <Trash2 size={13} />}</button></header>
          <p>{imageAnalysis.text}</p>
        </section>}
        {upstream.length > 0 && <div className="reference-list"><span>可用引用</span>{upstream.map(item => <Mention key={item.id} node={item} onHighlight={onHighlight} />)}</div>}
          </div>
        </details>
        <details className="inspector-section" open key={`${node.id}-production`}>
          <summary><span>制作变量</span><small>{node.parentId ? '空值继承所属组与场景' : '空值继承当前场景'}</small><ChevronDown size={14} /></summary>
          <div className="inspector-section-body node-production-context">
          <ProductionVariablesEditor
            scope="node"
            value={productionContext}
            onChange={(value) => onChange({ productionContext: value })}
            characters={projectContext?.characters ?? []}
            locations={sceneContext ? sceneLocationsForContext(sceneContext) : []}
            inheritedLocationId={inheritedProduction.effective.variables.locationId}
            inheritedCharacterIds={resolvedProduction.effective.variables.characterIds}
            sources={compiledProduction?.sources ?? resolvedProduction.sources}
            readOnly={readOnly}
          />
          </div>
        </details>
        <details className="inspector-section" open={Boolean(compiledProduction)} key={`${node.id}-compiled`}>
          <summary><span>编译预览</span><small>创作编译预览 · 最终提交见运行快照</small><ChevronDown size={14} /></summary>
          <div className="inspector-section-body compiled-production-preview">
            {compiledProduction ? <><div className="production-source-map">{Object.entries(compiledProduction.sources).map(([field, source]) => <span key={field}><code>{field.replace(/^variables\./, '')}</code><small>{source === 'project' ? '项目' : source === 'scene' ? '场景' : source === 'group' ? '组' : '节点'}</small></span>)}</div>
            <NodeReferenceText value={compiledProduction.prompt} mentionNames={node.data.mentionNames} mentionSources={node.data.mentionSources} preformatted /></> : <p className="inspector-section-empty">保存画布后显示完整编译结果和字段来源。</p>}
          </div>
        </details>
        {node.data.runtime?.input != null && <details className="inspector-section"><summary>上次实际提交快照</summary><pre className="mv-frozen-input">{JSON.stringify(node.data.runtime.input, null, 2)}</pre></details>}
        {isAigc && <details className="inspector-section" open key={`${node.id}-generation`}>
          <summary><span>生成设置</span><small>模型、参数与优化</small><ChevronDown size={14} /></summary>
          <div className="inspector-section-body inspector-generation-settings">
        {node.data.nodeType === 'generate.video' && !['wan','libtv','scail'].includes(videoProvider) && <>
        <AudioRangeEditor assets={assets} value={node.data.config.audioSlice as import('@uvb/contracts').AudioSliceSpec | undefined} durationSeconds={videoDurationSeconds} disabled={readOnly} onChange={(audioSlice) => updateConfig({ audioSlice, ...(audioSlice ? { autoDlModel: 'minimax_h3_image_audio_to_video_v2_15s' } : {}) })} />
        {mvConfig?.mode === 'performance' && <div className="field"><span>表演方式</span><AppSelect ariaLabel="表演方式" value={mvConfig.performanceMode ?? 'lip-sync'} onValueChange={(performanceMode) => updateConfig({ mv: { ...mvConfig, performanceMode } })} options={[{ value: 'lip-sync', label: '跟原曲对口型', description: '仅制作嘴部表演，成片使用原曲' }, { value: 'generated-vocal', label: '生成新歌声', description: '需要明确的歌词与声源' }]} /></div>}
        <section className="video-prompt-optimizer">
          <header className="video-prompt-optimizer-header"><span>提示词优化</span><small>仅改写提示词，不改变视频模型</small></header>
          <div className="video-prompt-optimizer-actions">
            <button type="button" className="button secondary optimize-prompt-button" disabled={optimizingPrompt || !currentEditorContent.template.trim() || !optimizationModelAvailable || !onOptimizeVideoPrompt} onClick={() => void optimizeCurrentVideoPrompt()}>{optimizingPrompt ? <LoaderCircle className="spin" size={14} /> : <Sparkles size={14} />}{optimizingPrompt ? '优化中…' : '优化提示词'}</button>
            {optimizedPrompt && optimizationUndo && <span className="optimization-success"><Check size={12} />已优化<button type="button" onClick={() => { applyEditorContent(optimizationUndo); setOptimizationUndo(null); setOptimizedPrompt(false); }}><Undo2 size={12} />撤销</button></span>}
          </div>
          {optimizationError && <div className="form-error compact"><CircleAlert size={13} />{optimizationError}</div>}
          <button type="button" className="video-prompt-settings-toggle" aria-label={optimizationSettingsOpen ? '收起优化设置' : '展开优化设置'} aria-expanded={optimizationSettingsOpen} onClick={() => setOptimizationSettingsOverride(!optimizationSettingsOpen)}>
            <span>优化设置</span><strong title={optimizationSelectionSummary}>{optimizationSelectionSummary}</strong><ChevronDown size={14} />
          </button>
          {optimizationSettingsOpen && <div className="video-prompt-optimizer-fields">
            <div className="field"><span>提示词规范</span><AppSelect ariaLabel="提示词规范" value={optimizationTarget} onValueChange={(value) => updateConfig({ promptOptimization: { ...promptOptimization, targetModel: value } })} options={[{ value: 'minimax-h3', label: 'MiniMax H3' }]} /></div>
            <TextModelFields configs={textProviderConfigs} providerConfigId={promptOptimization.textProviderConfigId} modelId={promptOptimization.textModelId} onChange={(textProviderConfigId, textModelId) => updateConfig({ promptOptimization: { ...promptOptimization, textProviderConfigId, textModelId } })} />
          </div>}
          <div className="optimizer-video-constraints"><span>当前视频</span><strong>{videoDurationSeconds} 秒 · {videoAspectRatio} · {currentVideoDimensions.width} × {currentVideoDimensions.height}</strong></div>
        </section>
        <section className="optimizer-reference-roles video-optimizer-reference-roles"><header><span>{isComfyUiOmniReference ? '全能参考映射' : 'H3 引用映射'}</span><small>{isComfyUiOmniReference ? '可将图片指定为首帧或尾帧，并在提示词中写明连续动作；Picture 编号按实际输入顺序' : '@ 选择画布节点；Picture 编号不跟随文字中的 @ 顺序'}</small></header>{referencedInputs.length ? referencedInputs.map((item) => <div className="optimizer-reference-role" key={item.id}><Mention node={item} onHighlight={onHighlight} /><span className="h3-reference-tags">{h3ReferenceTags.get(item.id)?.map((tag) => <code key={tag}>{tag}</code>)}</span><AppSelect ariaLabel={`${item.data.name} 引用用途`} value={selectedReferenceRole(item)} onValueChange={(value) => onChangeReferenceRole?.(item.id, value as PromptReferenceRole)} options={referenceRoleOptions(item)} /></div>) : <p>先连接关键画面和本镜使用的人物、服装、场景、物件，再在提示词中用 @ 绑定。</p>}</section>
        </>}
        {node.data.nodeType === 'optimize.prompt' && <><div className="field"><span>提示词规范</span><AppSelect ariaLabel="提示词规范" value={String(node.data.config.targetModel ?? 'minimax-h3')} onValueChange={(value) => updateConfig({ targetModel: value })} options={[{ value: 'minimax-h3', label: 'MiniMax H3' }]} /></div><div className="optimizer-reference-roles"><header><span>引用用途</span><small>用途保存在引用源通向当前节点的连线上；图片默认作为人物 / 主体参考</small></header>{upstream.length ? upstream.map((item) => <div className="optimizer-reference-role" key={item.id}><Mention node={item} onHighlight={onHighlight} /><AppSelect ariaLabel={`${item.data.name} 引用用途`} value={referenceRoles[item.id] ?? legacyReferenceRoles[item.id] ?? defaultReferenceRole(item)} onValueChange={(value) => onChangeReferenceRole?.(item.id, value as PromptReferenceRole)} options={referenceRoleOptions(item)} /></div>) : <p>连接需求文本或参考素材后，可在这里指定用途。</p>}</div></>}
        {(node.data.nodeType === 'generate.text' || node.data.nodeType === 'optimize.prompt') && <TextModelFields configs={textProviderConfigs} providerConfigId={selectedTextProviderConfigId} modelId={selectedTextModelId} onChange={(textProviderConfigId, textModelId) => updateConfig({ textProviderConfigId, textModelId, model: undefined })} />}
        {node.data.nodeType === 'generate.image' && <>
          <ImageModelFields configs={imageProviderConfigs} providerConfigId={typeof node.data.config.imageProviderConfigId === 'string' ? node.data.config.imageProviderConfigId : undefined} modelId={typeof node.data.config.imageModelId === 'string' ? node.data.config.imageModelId : undefined} onChange={(imageProviderConfigId, imageModelId) => updateConfig({ imageProviderConfigId, imageModelId })} />
          <div className="upstream-image-source"><span>参考图片来自上游</span>{upstreamImages.length ? upstreamImages.map((item) => <Mention key={item.id} node={item} onHighlight={onHighlight} />) : <small>请连接图片素材或生图节点</small>}</div>
          <div className="field"><span>画幅</span><AppSelect ariaLabel="画幅" value={String(node.data.config.size ?? '1:1')} onValueChange={(value) => updateConfig({ size: value })} options={['auto','1:1','3:2','2:3','4:3','3:4','16:9','9:16','21:9','9:21'].map((size) => ({ value: size, label: size }))} /></div>
          <div className="field"><span>分辨率</span><AppSelect ariaLabel="分辨率" value={String(node.data.config.resolution ?? '2k')} onValueChange={(value) => updateConfig({ resolution: value })} options={['1k', '2k', '4k'].map((resolution) => ({ value: resolution, label: resolution }))} /></div>
          {(() => {
            const provider = node.data.config.imageProviderConfigId
              ? imageProviderConfigs.find((config) => config.id === node.data.config.imageProviderConfigId)
              : imageProviderConfigs.find((config) => config.enabled);
            const model = String(node.data.config.imageModelId ?? provider?.models[0] ?? '');
            return provider?.protocol === 'apimart-async' && isApiMartGptImage25(model)
              ? <div className="field"><span>图片质量</span><AppSelect ariaLabel="图片质量" value={String(node.data.config.quality ?? 'high')} onValueChange={(value) => updateConfig({ quality: value })} options={[
                { value: 'low', label: '低 · 最省费用' }, { value: 'medium', label: '中' }, { value: 'high', label: '高' },
                { value: 'xhigh', label: '超高' }, { value: 'max', label: '最高' }, { value: 'auto', label: '自动', description: '按最高档预占余额，实际用量结算' },
              ]} /></div>
              : null;
          })()}
          <div className="field"><span>生成数量</span><AppSelect ariaLabel="图片生成数量" value={mediaGenerationCount} onValueChange={(value) => updateConfig({ generationCount: Number(value) })} options={mediaGenerationCountOptions} /></div>
        </>}
        {node.data.nodeType === 'skill.prompt' && <><div className="field"><span>Skill 版本</span><AppSelect ariaLabel="Skill 版本" value={String(node.data.config.skillVersionId ?? 'unconfigured')} onValueChange={(value) => updateConfig({ skillVersionId: value })} options={[{ value: 'unconfigured', label: '请选择' }, ...skills.filter(skill => skill.enabled).flatMap(skill => skill.versions.map(version => ({ value: version.id, label: `${skill.name} / ${version.version}` })))]} /></div><TextModelFields configs={textProviderConfigs} providerConfigId={selectedTextProviderConfigId} modelId={selectedTextModelId} onChange={(textProviderConfigId, textModelId) => updateConfig({ textProviderConfigId, textModelId, model: undefined })} /></>}
        {node.data.nodeType === 'generate.video' && <div className="video-provider-settings">
          {videoProvider === 'comfyui' && <div className="comfy-generation-mode">
            <div className="field"><span>生成模式</span><AppSelect ariaLabel="ComfyUI 生成模式" value={comfyUiMode} onValueChange={(value) => updateConfig(value === 'replay'
              ? { comfyUiMode: 'replay', resolution: '1080p', generationCount: 1 }
              : { comfyUiMode: 'draw', resolution: '480p' })} options={[
              { value: 'draw', label: '抽卡模式', description: '低清、多次随机' },
              { value: 'replay', label: '高清复现', description: '固定所选视频的随机种' },
            ]} /></div>
            <div className="provider-note">{comfyUiMode === 'draw'
              ? '固定使用 480p；每一抽都会使用不同随机种。满意后可在下方产物中选择“高清复现”。'
              : replaySourceAssetId ? '固定使用所选抽卡结果的随机种，以 1080p 单条生成。' : '请先从下方抽卡产物中选择一条视频作为复现来源。'}</div>
          </div>}
          <header className="video-settings-section-header"><span>生成参数</span><small>控制实际视频生成</small></header>
          {!['wan', 'libtv', 'scail'].includes(videoProvider) && <div className="video-parameter-grid">
            <div className="field"><span>画幅</span><AppSelect ariaLabel="视频画幅" value={videoAspectRatio} onValueChange={(value) => updateConfig({ aspectRatio: value })} options={videoProvider === 'autodl' ? videoAspectRatioOptions.filter((option) => autoDlCapability.aspectRatios.includes(option.value as '16:9' | '9:16' | '1:1')) : videoAspectRatioOptions} /></div>
            <div className="field"><span>具体分辨率</span><AppSelect ariaLabel="视频分辨率" value={videoResolution} disabled={videoProvider === 'comfyui'} onValueChange={(value) => updateConfig({ resolution: value })} options={videoResolutionOptions} /></div>
            <div className="field"><span>生成数量</span><AppSelect ariaLabel="视频生成数量" value={videoGenerationCount} disabled={videoProvider === 'comfyui' && comfyUiMode === 'replay'} onValueChange={(value) => updateConfig({ generationCount: Number(value) })} options={mediaGenerationCountOptions} /></div>
          </div>}
          {!['wan', 'libtv', 'scail'].includes(videoProvider) && <label className="field video-duration-field">
            <span className="video-duration-heading"><span>时长</span><output>{videoDurationSeconds} 秒</output></span>
            <input aria-label="视频时长" type="range" min={videoMinDurationSeconds} max={videoMaxDurationSeconds} step="1" value={videoDurationSeconds} onChange={(event) => updateConfig({ durationSeconds: Number(event.target.value) })} />
            <span className="video-duration-scale" aria-hidden="true"><span>{videoMinDurationSeconds}</span><span>{Math.round((videoMinDurationSeconds + videoMaxDurationSeconds) / 2)}</span><span>{videoMaxDurationSeconds} 秒</span></span>
          </label>}
          <div className="field"><span>视频 Provider</span><AppSelect ariaLabel="视频 Provider" value={videoProvider} onValueChange={(value) => updateConfig(value === 'autodl'
            ? { provider: value, autoDlModel: AUTO_DL_DEFAULT_MODEL, resolution: '768p', aspectRatio: '16:9', durationSeconds: Math.min(videoDurationSeconds, 15) }
            : value === 'comfyui' ? { provider: value, resolution: '480p', durationSeconds: Math.max(5, videoDurationSeconds) }
              : { provider: value, integration: undefined, resolution: '720p', durationSeconds: 5 })} options={[{ value: 'comfyui', label: 'ComfyUI' }, { value: 'autodl', label: 'AutoDL' }, { value: 'libtv', label: 'LibTV CLI' }, { value: 'wan', label: 'Wan CLI' }, { value: 'scail', label: 'Scail Web' }]} /></div>
          {videoProvider === 'comfyui' ? <>
            <div className="field"><span>ComfyUI 配置</span><AppSelect ariaLabel="ComfyUI 配置" value={hasSelectedComfyUiConfig ? selectedComfyUiConfigId : 'unconfigured'} onValueChange={(value) => updateConfig({ comfyUiConfigId: value })} options={[{ value: 'unconfigured', label: '请选择工作站' }, ...comfyUiConfigs.map((config) => ({ value: config.id, label: config.name, description: config.serverUrl }))]} /></div>
            {selectedComfyUiConfig && <><div className="comfy-input-capacity"><span>本次引用</span>{(['image', 'video', 'audio'] as const).map((kind) => {
              const group = selectedComfyUiConfig.template.media.find((item) => item.kind === kind);
              return <small className={referencedMediaCounts[kind] > (group?.capacity ?? 0) ? 'over-limit' : ''} key={kind}>{mediaLabels[kind]} {referencedMediaCounts[kind]} / {group?.capacity ?? 0}</small>;
            })}</div>{comfyInputViolation && <div className="provider-note error" role="alert"><CircleAlert size={13} />无法运行：{comfyInputViolation}</div>}{(!selectedComfyUiConfig.template.video?.duration || !selectedComfyUiConfig.template.video?.aspectRatio || !selectedComfyUiConfig.template.video?.resolution) && <div className="provider-note muted">当前工作流未完整识别时长、画幅或分辨率插槽；未识别的参数会沿用工作流 JSON 默认值。</div>}</>}
            <div className="provider-note">系统以设置中的 JSON 为模板，运行时写入时长、画幅和分辨率，并按提示词引用与连线素材动态增删输入分支。{!comfyUiConfigs.length && <>尚无可用配置，<Link to="/settings">前往系统设置</Link>。</>}</div>
          </> : videoProvider === 'autodl' ? <>
            <div className="field"><span>AutoDL 模型</span><AppSelect ariaLabel="AutoDL 模型" value={autoDlModel} onValueChange={(value) => {
              const nextModel = autoDlModelSchema.parse(value);
              const next = AUTO_DL_MODEL_CAPABILITIES[nextModel];
              updateConfig({
                autoDlModel: nextModel,
                resolution: next.resolutions.includes(videoResolution as '480p' | '768p' | '1080p') ? videoResolution : '768p',
                aspectRatio: next.aspectRatios.includes(videoAspectRatio as '16:9' | '9:16' | '1:1') ? videoAspectRatio : '16:9',
                durationSeconds: Math.min(Math.max(videoDurationSeconds, next.minDurationSeconds), next.maxDurationSeconds),
              });
            }} options={Object.entries(AUTO_DL_MODEL_CAPABILITIES).map(([value, capability]) => ({ value, label: capability.label, description: `${capability.maxImages} 图${capability.maxAudio ? ` + ${capability.maxAudio} 音频` : ''} · ${capability.minDurationSeconds}–${capability.maxDurationSeconds} 秒` }))} /></div>
            <div className="comfy-input-capacity"><span>本次引用</span><small className={referencedMediaCounts.image > autoDlCapability.maxImages || (autoDlCapability.imageRequired && !referencedMediaCounts.image) ? 'over-limit' : ''}>图片 {referencedMediaCounts.image} / {autoDlCapability.maxImages}</small><small className={referencedMediaCounts.audio > autoDlCapability.maxAudio ? 'over-limit' : ''}>音频 {referencedMediaCounts.audio} / {autoDlCapability.maxAudio}</small></div>
            {autoDlInputViolation && <div className="provider-note error" role="alert"><CircleAlert size={13} />无法运行：{autoDlInputViolation}</div>}
            <div className={`provider-note${autoDlEnabled ? '' : ' muted'}`}>{autoDlEnabled ? `使用已保存 Token ${autoDlConfig?.apiTokenHint}；参考素材会通过对象存储临时 HTTPS 地址提交。` : <>尚未配置可用 Token，<Link to="/settings">前往系统设置</Link>。</>}</div>
          </> : <><VideoIntegrationFields key={videoProvider} provider={videoProvider} value={node.data.config.integration as VideoIntegrationOptions | undefined} legacyModel={String(node.data.config.libtvModel ?? '')} references={referencedInputs.filter(item => ['asset.reference','generate.image','generate.video'].includes(item.data.nodeType)).map(item => ({ id: item.id, name: item.data.name }))} onChange={integration => updateConfig({ integration })} /><div className="field"><span>生成数量</span><AppSelect ariaLabel="视频生成数量" value={videoGenerationCount} onValueChange={value => updateConfig({ generationCount: Number(value) })} options={mediaGenerationCountOptions} /></div></>}
        </div>}
          </div>
        </details>}
      </fieldset>
      <div className="inspector-fields">
        <details className="inspector-section" open={Boolean(node.data.runtime)} key={`${node.id}-runtime`}>
          <summary><span>运行与产物</span><small>{node.data.runtime?.status ?? '尚未运行'}</small><ChevronDown size={14} /></summary>
          <div className="inspector-section-body inspector-runtime-content">
        {node.data.runtime && <section className="inspector-runtime-summary">
          <header><span>运行状态</span><code>{node.data.runtime.status}</code></header>
          {node.data.runtime.diagnostic && <div className="detail-diagnostic" role="alert"><header><CircleAlert size={15} /><strong>{node.data.runtime.diagnostic.reason}</strong><code>{node.data.runtime.errorCategory}</code></header><p>{node.data.runtime.diagnostic.suggestion}</p><small>{node.data.runtime.diagnostic.retryable ? '修复后可从最近运行中继续未完成项' : '请先人工确认，不要直接重新提交'}</small></div>}
          {node.data.runtime.mediaProgress && <small>候选进度：{node.data.runtime.mediaProgress.completed} / {node.data.runtime.mediaProgress.requested}{node.data.runtime.mediaProgress.remaining > 0 ? `，剩余 ${node.data.runtime.mediaProgress.remaining}` : '，已全部完成'}</small>}
          {!node.data.runtime.diagnostic && <small>Provider：{node.data.runtime.provider || '未调用'}</small>}
        </section>}
        <SubmissionReviewAction runtime={node.data.runtime} readOnly={readOnly} />
        {['generate.image', 'generate.video'].includes(node.data.nodeType) && Boolean(node.data.runtime?.artifacts.some((item) => item.assetId)) && <label className="field"><span>采纳候选（下游只使用这一份）</span><select disabled={reviewBusy || (readOnly && !onReview)} value={node.data.selectedOutputAssetId ?? ''} onChange={(event) => void saveReview(event.target.value, 'selected')}><option value="">尚未采纳</option>{node.data.runtime!.artifacts.filter((item) => item.assetId).map((item, index) => <option key={item.id} value={item.assetId!}>候选 {index + 1}</option>)}</select></label>}
        {['generate.image', 'generate.video'].includes(node.data.nodeType) && Boolean(node.data.runtime?.artifacts.some(item => item.assetId)) && <div className="mv-review-actions">
          <button className="button secondary" disabled={reviewBusy || (readOnly && !onReview)} onClick={() => void saveReview(node.data.selectedOutputAssetId ?? node.data.runtime?.artifacts.find(item => item.assetId)?.assetId ?? '', 'accepted')}>初审通过</button>
          <button className="button secondary" disabled={reviewBusy || (readOnly && !onReview)} onClick={() => void saveReview(node.data.selectedOutputAssetId ?? node.data.runtime?.artifacts.find(item => item.assetId)?.assetId ?? '', 'rejected')}>需调整</button>
          {reviewError && <small role="alert">{reviewError}</small>}
        </div>}
        {Boolean(node.data.runtime?.artifacts.length) && <section className="inspector-artifacts"><span>本次运行产物</span><ArtifactPreviewList artifacts={node.data.runtime!.artifacts} mode={node.data.nodeType === 'generate.image' || node.data.nodeType === 'generate.video' ? 'carousel' : 'list'} mentionNames={artifactMentionNames} mentionSources={node.data.mentionSources} {...(!readOnly && node.data.nodeType === 'generate.video' && videoProvider === 'comfyui' ? { replaySelection: {
          ...(replaySourceAssetId ? { selectedAssetId: replaySourceAssetId } : {}),
          onSelect: (artifact: { assetId: string | null }) => {
            if (!artifact.assetId) return;
            updateConfig({ comfyUiMode: 'replay', replaySourceAssetId: artifact.assetId, resolution: '1080p', generationCount: 1 });
          },
        } } : {})} compact /></section>}
        {!node.data.runtime?.artifacts.length && runtimeOutputText && <section className="inspector-artifacts"><span>本次文本产物</span><NodeReferenceText value={runtimeOutputText} mentionNames={artifactMentionNames} mentionSources={node.data.mentionSources} preformatted /></section>}
        {!node.data.runtime && <p className="inspector-section-empty">运行后在这里查看状态、失败诊断和本次产物。</p>}
          </div>
        </details>
      </div>
      </div>
      <div className={`inspector-actions ${node.parentId ? 'has-group-action' : ''}`}>{node.parentId && <button className="button secondary" disabled={readOnly} onClick={onRemoveFromGroup}><Ungroup size={14} />移出分组</button>}<button className="button secondary" disabled={readOnly} onClick={onDuplicate}><Copy size={14} />复制节点</button><button className="button secondary" disabled={readOnly} onClick={onDelete}><Trash2 size={14} />删除节点</button></div>
    </aside>
  );
}

export default memo(NodeInspector);
