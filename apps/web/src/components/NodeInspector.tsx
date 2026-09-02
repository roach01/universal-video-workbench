import {
  VIDEO_RESOLUTION_MEGAPIXELS,
  normalizeComfyUiReferenceRole,
  promptOptimizerTargetSchema,
  richTextContentSchema,
  videoAspectRatioSchema,
  videoDimensions,
  videoResolutionSchema,
  type ComfyUiConfigDto,
  type ImageProviderConfigDto,
  type OptimizeVideoPromptInput,
  type OptimizeVideoPromptResult,
  type PromptReferenceRole,
  type RichTextContent,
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
import MediaPreview from './MediaPreview';
import RichTextEditor, { richTextContentFromTemplate } from './RichTextEditor';
import AppSelect from './ui/AppSelect';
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
}));

function Mention({ node, onHighlight }: { node: WorkflowNode; onHighlight: (id: string) => void }) {
  const output = node.data.output;
  if (!output) return null;
  return <NodeReferenceButton name={node.data.name} source={referencePreviewForNode(node)} side="left" className="mention" onClick={() => onHighlight(node.id)} />;
}

function NodeNameField({ value, onCommit, readOnly = false }: { value: string; onCommit: (value: string) => void; readOnly?: boolean }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const commit = () => {
    const next = draft.trim();
    if (next && next !== value) onCommit(next);
    else setDraft(value);
  };
  return <label className="field inspector-name-field"><span>节点名称</span><input aria-label="节点名称" value={draft} readOnly={readOnly} maxLength={80} onChange={(event) => setDraft(event.target.value)} onBlur={commit} onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur(); if (event.key === 'Escape') { setDraft(value); event.currentTarget.blur(); } }} /></label>;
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
  textProviderConfigs?: TextProviderConfigDto[];
  imageProviderConfigs?: ImageProviderConfigDto[];
  referenceRoles?: Record<string, PromptReferenceRole>;
  onChangeReferenceRole?: (sourceNodeId: string, role: PromptReferenceRole) => void;
  onOptimizeVideoPrompt?: (input: Omit<OptimizeVideoPromptInput, 'projectId' | 'canvasRevision'>) => Promise<OptimizeVideoPromptResult>;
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

function NodeInspector({ readOnly = false, node, upstream, directUpstream = [], replacementCandidates = [], assets, onChange, onRun, onDuplicate, onRemoveFromGroup, onDelete, onChooseAssets, onHighlight, onReplaceReference, onRenameAsset, onClearAssetImageAnalysis, skills = [], comfyUiConfigs = [], textProviderConfigs = [], imageProviderConfigs = [], referenceRoles = {}, onChangeReferenceRole, onOptimizeVideoPrompt }: NodeInspectorProps) {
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
  const isMedia = node.data.kind === 'MEDIA';
  const isAigc = ['generate.text', 'generate.image', 'generate.video', 'optimize.prompt', 'skill.prompt'].includes(node.data.nodeType);
  const isRunning = Boolean(node.data.runtime && ['WAITING', 'SUBMITTING', 'RUNNING'].includes(node.data.runtime.status));
  const videoProvider = String(node.data.config.provider ?? 'libtv');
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
  const baseRunDisabledReason = readOnly && node.data.nodeType !== 'generate.image' && node.data.nodeType !== 'generate.video'
    ? 'Agent 编排期间只能运行图片或视频节点'
    : isRunning ? '节点正在运行'
    : textUnavailable ? '请选择生文服务和模型'
      : node.data.nodeType === 'generate.video' && videoProvider === 'libtv' ? 'LibTV 暂不可运行'
        : node.data.nodeType === 'generate.video' && !hasSelectedComfyUiConfig ? '请选择 ComfyUI 配置'
          : node.data.nodeType === 'generate.video' && videoProvider === 'comfyui' && comfyUiMode === 'replay' && !replaySourceAssetId ? '请先从抽卡产物中选择一条视频'
          : '';
  const runButtonLabel = isRunning ? '运行中' : '运行此节点';
  const parsedVideoAspectRatio = videoAspectRatioSchema.safeParse(node.data.config.aspectRatio);
  const videoAspectRatio = parsedVideoAspectRatio.success ? parsedVideoAspectRatio.data : '16:9';
  const parsedVideoResolution = videoResolutionSchema.safeParse(node.data.config.resolution);
  const configuredVideoResolution = parsedVideoResolution.success ? parsedVideoResolution.data : '480p';
  const videoResolution = videoProvider === 'comfyui' ? comfyUiMode === 'replay' ? '1080p' : '480p' : configuredVideoResolution;
  const videoDurationSeconds = Math.min(15, Math.max(5, Number(node.data.config.durationSeconds) || 5));
  const mediaGenerationCount = String(Math.min(10, Math.max(1, Number(node.data.config.generationCount) || 1)));
  const videoGenerationCount = comfyUiMode === 'replay' ? '1' : mediaGenerationCount;
  const currentVideoDimensions = videoDimensions(videoAspectRatio, videoResolution);
  const videoResolutionOptions = (Object.keys(VIDEO_RESOLUTION_MEGAPIXELS) as VideoResolution[]).map((resolution) => {
    const dimensions = videoDimensions(videoAspectRatio, resolution);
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
  const legacyReferenceRoles = (node.data.config.referenceRoles ?? {}) as Record<string, PromptReferenceRole>;
  const referenceKind = (item: WorkflowNode) => item.data.previewAsset?.kind ?? item.data.output?.kind;
  const defaultReferenceRole = (item: WorkflowNode) => referenceKind(item) === 'image' ? 'subject' : referenceKind(item) === 'video' ? 'motion' : referenceKind(item) === 'audio' ? 'audio' : 'context';
  const selectedReferenceRole = (item: WorkflowNode) => {
    const role = referenceRoles[item.id] ?? legacyReferenceRoles[item.id] ?? defaultReferenceRole(item);
    return isComfyUiOmniReference ? normalizeComfyUiReferenceRole(role) : role;
  };
  const referenceRoleOptions = (item: WorkflowNode) => referenceKind(item) === 'image'
    ? isComfyUiOmniReference
      ? [{ value: 'subject', label: '人物 / 服装 / 物件' }, { value: 'keyframe', label: '画面 / 构图' }, { value: 'style', label: '风格' }, { value: 'scene', label: '场景' }, { value: 'reference', label: '普通参考' }]
      : [{ value: 'subject', label: '人物 / 服装 / 物件' }, { value: 'first-frame', label: '首帧' }, { value: 'last-frame', label: '尾帧' }, { value: 'keyframe', label: '关键帧' }, { value: 'style', label: '风格' }, { value: 'scene', label: '场景' }, { value: 'reference', label: '普通参考' }]
    : referenceKind(item) === 'video'
      ? [{ value: 'motion', label: '动作参考' }, { value: 'reference', label: '普通参考' }]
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
      for (let index = 0; index < mediaCount; index += 1) tags.push(`<Video ${++videoIndex}>`);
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
  const runDisabledReason = baseRunDisabledReason || comfyInputViolation;
  return (
    <aside className="node-inspector" data-od-id="node-inspector">
      <div className="panel-title">
        <strong>节点设置</strong>
        {isAigc && <span className="inspector-run-action" title={runDisabledReason || undefined}>
          <button className="button primary inspector-run-button" aria-label={runDisabledReason && !isRunning ? `${runButtonLabel}：${runDisabledReason}` : runButtonLabel} onClick={onRun} disabled={Boolean(runDisabledReason)}>{isRunning ? <LoaderCircle className="spin" size={14} /> : <Play size={14} fill="currentColor" />}{runButtonLabel}</button>
        </span>}
      </div>
      <fieldset className="inspector-scroll" disabled={readOnly} aria-label={readOnly ? '节点只读设置' : undefined}>
        <NodeNameField value={node.data.name} readOnly={readOnly} onCommit={(name) => onChange({ name })} />
        {isMedia && <><div className="selected-assets">{selectedAssets.map((asset) => <AssetReferenceCard key={asset.id} asset={asset} onRename={async (current, name) => { await onRenameAsset(current.id, name); if (node.data.name === current.name) onChange({ name, output: { ...node.data.output!, file: name } }); }} />)}</div><button className="button secondary full asset-replace-button" onClick={onChooseAssets}>{selectedAsset ? `替换${selectedAsset.kind === 'image' ? '图片' : selectedAsset.kind === 'audio' ? '声音' : '视频'}素材` : '选择素材'}</button>{selectedAsset && <small className="asset-replace-hint">替换时只显示同类型素材</small>}</>}
        <div className="field rich-editor-field">
          <span className="rich-editor-label">节点内容
            {node.data.nodeType === 'input.text' && <small>可连接图片、音频、视频或文本，再用 @ 插入引用</small>}
            {node.data.nodeType === 'generate.video' && <small>先连接参考并用 @ 选择；H3 标签由引用用途和工作流输入顺序确定</small>}
          </span>
          <RichTextEditor key={node.id} {...(richContent ? { value: richContent } : {})} fallback={fallbackContent} upstream={upstream} replacementCandidates={replacementCandidates} skills={skills} enableSkills={node.data.nodeType === 'generate.text'} externalRevision={editorRevision} onChange={updateContent} onHighlight={onHighlight} {...(onReplaceReference ? { onReplaceReference } : {})} />
        </div>
        {imageAnalysis && (node.data.nodeType === 'asset.reference' || node.data.nodeType === 'generate.image') && <section className="image-analysis-card">
          <header><span><Sparkles size={13} />识图结果</span><button type="button" aria-label="删除识图结果" title="删除识图结果" disabled={clearingImageAnalysis} onClick={() => void clearImageAnalysis()}>{clearingImageAnalysis ? <LoaderCircle className="spin" size={13} /> : <Trash2 size={13} />}</button></header>
          <p>{imageAnalysis.text}</p>
        </section>}
        {node.data.nodeType === 'generate.video' && <>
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
        <section className="optimizer-reference-roles video-optimizer-reference-roles"><header><span>{isComfyUiOmniReference ? '全能参考映射' : 'H3 引用映射'}</span><small>{isComfyUiOmniReference ? '所有图片均为全能参考，不绑定首帧或尾帧；Picture 编号按工作流输入顺序' : '@ 选择画布节点；Picture 编号不跟随文字中的 @ 顺序'}</small></header>{referencedInputs.length ? referencedInputs.map((item) => <div className="optimizer-reference-role" key={item.id}><Mention node={item} onHighlight={onHighlight} /><span className="h3-reference-tags">{h3ReferenceTags.get(item.id)?.map((tag) => <code key={tag}>{tag}</code>)}</span><AppSelect ariaLabel={`${item.data.name} 引用用途`} value={selectedReferenceRole(item)} onValueChange={(value) => onChangeReferenceRole?.(item.id, value as PromptReferenceRole)} options={referenceRoleOptions(item)} /></div>) : <p>先连接关键画面和本镜使用的人物、服装、场景、物件，再在提示词中用 @ 绑定。</p>}</section>
        </>}
        {node.data.nodeType === 'optimize.prompt' && <><div className="field"><span>提示词规范</span><AppSelect ariaLabel="提示词规范" value={String(node.data.config.targetModel ?? 'minimax-h3')} onValueChange={(value) => updateConfig({ targetModel: value })} options={[{ value: 'minimax-h3', label: 'MiniMax H3' }]} /></div><div className="optimizer-reference-roles"><header><span>引用用途</span><small>用途保存在引用源通向当前节点的连线上；图片默认作为人物 / 主体参考</small></header>{upstream.length ? upstream.map((item) => <div className="optimizer-reference-role" key={item.id}><Mention node={item} onHighlight={onHighlight} /><AppSelect ariaLabel={`${item.data.name} 引用用途`} value={referenceRoles[item.id] ?? legacyReferenceRoles[item.id] ?? defaultReferenceRole(item)} onValueChange={(value) => onChangeReferenceRole?.(item.id, value as PromptReferenceRole)} options={referenceRoleOptions(item)} /></div>) : <p>连接需求文本或参考素材后，可在这里指定用途。</p>}</div></>}
        {(node.data.nodeType === 'generate.text' || node.data.nodeType === 'optimize.prompt') && <TextModelFields configs={textProviderConfigs} providerConfigId={selectedTextProviderConfigId} modelId={selectedTextModelId} onChange={(textProviderConfigId, textModelId) => updateConfig({ textProviderConfigId, textModelId, model: undefined })} />}
        {node.data.nodeType === 'generate.image' && <>
          <ImageModelFields configs={imageProviderConfigs} providerConfigId={typeof node.data.config.imageProviderConfigId === 'string' ? node.data.config.imageProviderConfigId : undefined} modelId={typeof node.data.config.imageModelId === 'string' ? node.data.config.imageModelId : undefined} onChange={(imageProviderConfigId, imageModelId) => updateConfig({ imageProviderConfigId, imageModelId })} />
          <div className="upstream-image-source"><span>参考图片来自上游</span>{upstreamImages.length ? upstreamImages.map((item) => <Mention key={item.id} node={item} onHighlight={onHighlight} />) : <small>请连接图片素材或生图节点</small>}</div>
          <div className="field"><span>画幅</span><AppSelect ariaLabel="画幅" value={String(node.data.config.size ?? '1:1')} onValueChange={(value) => updateConfig({ size: value })} options={['auto','1:1','3:2','2:3','4:3','3:4','16:9','9:16','21:9','9:21'].map((size) => ({ value: size, label: size }))} /></div>
          <div className="field"><span>分辨率</span><AppSelect ariaLabel="分辨率" value={String(node.data.config.resolution ?? '1k')} onValueChange={(value) => updateConfig({ resolution: value })} options={['1k', '2k', '4k'].map((resolution) => ({ value: resolution, label: resolution }))} /></div>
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
          <div className="video-parameter-grid">
            <div className="field"><span>画幅</span><AppSelect ariaLabel="视频画幅" value={videoAspectRatio} onValueChange={(value) => updateConfig({ aspectRatio: value })} options={videoAspectRatioOptions} /></div>
            <div className="field"><span>具体分辨率</span><AppSelect ariaLabel="视频分辨率" value={videoResolution} disabled={videoProvider === 'comfyui'} onValueChange={(value) => updateConfig({ resolution: value })} options={videoResolutionOptions} /></div>
            <div className="field"><span>生成数量</span><AppSelect ariaLabel="视频生成数量" value={videoGenerationCount} disabled={videoProvider === 'comfyui' && comfyUiMode === 'replay'} onValueChange={(value) => updateConfig({ generationCount: Number(value) })} options={mediaGenerationCountOptions} /></div>
          </div>
          <label className="field video-duration-field">
            <span className="video-duration-heading"><span>时长</span><output>{videoDurationSeconds} 秒</output></span>
            <input aria-label="视频时长" type="range" min="5" max="15" step="1" value={videoDurationSeconds} onChange={(event) => updateConfig({ durationSeconds: Number(event.target.value) })} />
            <span className="video-duration-scale" aria-hidden="true"><span>5</span><span>10</span><span>15 秒</span></span>
          </label>
          <div className="field"><span>视频 Provider</span><AppSelect ariaLabel="视频 Provider" value={videoProvider} onValueChange={(value) => updateConfig({ provider: value })} options={[{ value: 'comfyui', label: 'ComfyUI' }, { value: 'libtv', label: 'LibTV' }]} /></div>
          {videoProvider === 'comfyui' ? <>
            <div className="field"><span>ComfyUI 配置</span><AppSelect ariaLabel="ComfyUI 配置" value={hasSelectedComfyUiConfig ? selectedComfyUiConfigId : 'unconfigured'} onValueChange={(value) => updateConfig({ comfyUiConfigId: value })} options={[{ value: 'unconfigured', label: '请选择工作站' }, ...comfyUiConfigs.map((config) => ({ value: config.id, label: config.name, description: config.serverUrl }))]} /></div>
            {selectedComfyUiConfig && <><div className="comfy-input-capacity"><span>本次引用</span>{(['image', 'video', 'audio'] as const).map((kind) => {
              const group = selectedComfyUiConfig.template.media.find((item) => item.kind === kind);
              return <small className={referencedMediaCounts[kind] > (group?.capacity ?? 0) ? 'over-limit' : ''} key={kind}>{mediaLabels[kind]} {referencedMediaCounts[kind]} / {group?.capacity ?? 0}</small>;
            })}</div>{comfyInputViolation && <div className="provider-note error" role="alert"><CircleAlert size={13} />无法运行：{comfyInputViolation}</div>}{(!selectedComfyUiConfig.template.video?.duration || !selectedComfyUiConfig.template.video?.aspectRatio || !selectedComfyUiConfig.template.video?.resolution) && <div className="provider-note muted">当前工作流未完整识别时长、画幅或分辨率插槽；未识别的参数会沿用工作流 JSON 默认值。</div>}</>}
            <div className="provider-note">系统以设置中的 JSON 为模板，运行时写入时长、画幅和分辨率，并按提示词引用与连线素材动态增删输入分支。{!comfyUiConfigs.length && <>尚无可用配置，<Link to="/settings">前往系统设置</Link>。</>}</div>
          </> : <>
            <div className="field"><span>LibTV 模型</span><AppSelect ariaLabel="LibTV 模型" value={String(node.data.config.libtvModel ?? 'seedance-2.5')} onValueChange={(value) => updateConfig({ libtvModel: value })} options={[{ value: 'seedance-2.5', label: 'Seedance 2.5' }, { value: 'wan-3.0', label: 'Wan 3.0' }]} /></div>
            <div className="provider-note muted">LibTV 当前仅保存节点配置，执行逻辑尚未开放。</div>
          </>}
        </div>}
        {Boolean(node.data.runtime?.artifacts.length) && <section className="inspector-artifacts"><span>本次运行产物</span><ArtifactPreviewList artifacts={node.data.runtime!.artifacts} mode={node.data.nodeType === 'generate.image' || node.data.nodeType === 'generate.video' ? 'carousel' : 'list'} mentionNames={artifactMentionNames} mentionSources={node.data.mentionSources} {...(node.data.nodeType === 'generate.video' && videoProvider === 'comfyui' ? { replaySelection: {
          ...(replaySourceAssetId ? { selectedAssetId: replaySourceAssetId } : {}),
          onSelect: (artifact: { assetId: string | null }) => {
            if (!artifact.assetId) return;
            updateConfig({ comfyUiMode: 'replay', replaySourceAssetId: artifact.assetId, resolution: '1080p', generationCount: 1 });
          },
        } } : {})} compact /></section>}
        {upstream.length > 0 && <div className="reference-list"><span>可用引用</span>{upstream.map(item => <Mention key={item.id} node={item} onHighlight={onHighlight} />)}</div>}
      </fieldset>
      <div className={`inspector-actions ${node.parentId ? 'has-group-action' : ''}`}>{node.parentId && <button className="button secondary" disabled={readOnly} onClick={onRemoveFromGroup}><Ungroup size={14} />移出分组</button>}<button className="button secondary" disabled={readOnly} onClick={onDuplicate}><Copy size={14} />复制节点</button><button className="button secondary" disabled={readOnly} onClick={onDelete}><Trash2 size={14} />删除节点</button></div>
    </aside>
  );
}

export default memo(NodeInspector);
