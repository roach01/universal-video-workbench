import { Handle, Position, type NodeProps } from '@xyflow/react';
import { autoDlVideoDimensions, renderRichTextTemplate, selectCoverArtifact, videoAspectRatioSchema, videoDimensions, videoResolutionSchema } from '@uvb/contracts';
import { CircleAlert, Film, Image as ImageIcon, LoaderCircle, Play, Volume2 } from 'lucide-react';
import { memo, type CSSProperties } from 'react';
import { generatedNodeSize } from '../lib/canvas-layout';
import type { WorkflowNode } from '../types';
import ImageLightboxPreview from './ImageLightboxPreview';
import MediaPreview from './MediaPreview';
import NodeReferenceText from './NodeReferenceText';
import { AbandonSubmissionAction, submissionRunBlockedReason } from './SubmissionReviewAction';
import VideoPlayer from './VideoPlayer';
import AppTooltip from './ui/AppTooltip';
import InlineEdit from './ui/InlineEdit';
import NodeResizeHandles from './ui/NodeResizeHandles';

const plainText = (value: unknown) => typeof value === 'string' ? value.trim() : '';
function videoResolutionLabel(config: Record<string, unknown>): string {
  if (['wan','libtv','scail'].includes(String(config.provider))) {
    const parameters = (config.integration as { parameters?: Record<string, unknown> } | undefined)?.parameters;
    if (config.provider === 'scail') return `短边 ${parameters?.short_side ?? 720}px`;
    return `${parameters?.resolution ?? '模型默认'}${parameters?.ratio ? ` · ${parameters.ratio}` : ''}`;
  }
  const aspectRatio = videoAspectRatioSchema.safeParse(config.aspectRatio);
  const resolution = videoResolutionSchema.safeParse(config.resolution);
  const size = resolution.success ? resolution.data : '480p';
  const aspect = aspectRatio.success ? aspectRatio.data : '16:9';
  const dimensions = config.provider === 'autodl' && size !== '720p'
    ? autoDlVideoDimensions(['16:9', '9:16', '1:1'].includes(aspect) ? aspect : '16:9', size)
    : videoDimensions(aspect, size);
  return `${dimensions.width} × ${dimensions.height}`;
}
function videoDurationLabel(config: Record<string, unknown>): string {
  if (config.provider === 'scail') return '随驱动视频';
  if (['wan','libtv'].includes(String(config.provider))) {
    const p = (config.integration as { parameters?: Record<string, unknown> } | undefined)?.parameters;
    return p?.smartDuration || p?.duration === 0 ? '智能时长' : p?.duration ? `${p.duration}s` : '模型默认时长';
  }
  return `${config.durationSeconds ?? 5}s`;
}
function videoProviderLabel(config: Record<string, unknown>): string {
  const provider = plainText(config.provider);
  return provider === 'autodl' ? 'AutoDL' : provider === 'libtv' ? 'LibTV' : provider === 'wan' ? 'Wan CLI' : provider === 'scail' ? 'Scail Web' : 'ComfyUI';
}
export const promptPreview = (value: unknown, mentionNames: Record<string, string> = {}) => renderRichTextTemplate(
  plainText(value),
  (nodeId) => `@${mentionNames[nodeId] ?? '已删除节点'}`,
);

function nodePreview(data: WorkflowNode['data']): string {
  const content = data.config.content as { template?: unknown } | undefined;
  const authored = promptPreview(content?.template, data.mentionNames ?? {});
  switch (data.nodeType) {
    case 'input.text':
      return authored || plainText(data.config.text) || '输入文本内容';
    case 'generate.text':
      return authored || promptPreview(data.config.prompt, data.mentionNames ?? {}) || '填写生成提示词';
    case 'generate.image':
      return authored || promptPreview(data.config.prompt, data.mentionNames ?? {}) || '填写图片提示词';
    case 'skill.prompt':
      return authored || plainText(data.config.input) || '填写 Skill 输入';
    case 'output':
      return data.output?.file || '等待上游输出';
    case 'generate.video':
      return authored || promptPreview(data.config.prompt, data.mentionNames ?? {}) || `配置 ${videoProviderLabel(data.config)} 视频模型`;
    default:
      return data.summary;
  }
}

function authoredTemplate(data: WorkflowNode['data']): string {
  const content = data.config.content as { template?: unknown } | undefined;
  if (typeof content?.template === 'string' && content.template.trim()) return content.template.trim();
  if (data.nodeType === 'input.text') return plainText(data.config.text);
  if (data.nodeType === 'skill.prompt') return plainText(data.config.input);
  if (['generate.text', 'generate.image', 'generate.video'].includes(data.nodeType)) return plainText(data.config.prompt);
  return '';
}

function PromptText({ data, value, template = authoredTemplate(data), className = '' }: { data: WorkflowNode['data']; value: string; template?: string; className?: string }) {
  return <NodeReferenceText
    value={value}
    template={template}
    mentionNames={data.mentionNames}
    mentionSources={data.mentionSources}
    className={className}
    showFullTextTooltip
  />;
}

const runtimeLabels = {
  WAITING: '等待中',
  SUBMITTING: '提交中',
  RUNNING: '运行中',
  SUCCEEDED: '完成',
  FAILED: '失败',
  BLOCKED: '已阻塞',
  NEEDS_REVIEW: '需复核',
  CANCELLED: '已取消',
} as const;

const runnableNodeTypes = new Set<WorkflowNode['data']['nodeType']>(['generate.text', 'generate.image', 'generate.video', 'skill.prompt', 'output']);

function runtimeValue(value: unknown, key: string): string {
  if (!value || typeof value !== 'object' || !(key in value)) return '';
  const current = (value as Record<string, unknown>)[key];
  return typeof current === 'string' ? current.trim() : '';
}

function WorkbenchNode({ id, data, selected, height }: NodeProps<WorkflowNode>) {
  const extractedFrame = data.nodeType === 'asset.reference' && Boolean(data.config.videoFrame);
  const sourceOnly = data.nodeType === 'asset.reference' && !extractedFrame;
  const missingMasterAudio = sourceOnly && data.config.mediaRole === 'master-audio' && (!Array.isArray(data.config.assetIds) || !data.config.assetIds.length);
  const preview = nodePreview(data);
  const runtime = data.runtime;
  const submissionBlocked = submissionRunBlockedReason(runtime);
  const abandoned = runtime?.errorCategory === 'PROVIDER_SUBMISSION_ABANDONED';
  const canAbandon = Boolean(runtime?.runId && runtime.providerTaskId == null && submissionBlocked);
  const abandonControl = selected && canAbandon ? <AbandonSubmissionAction runtime={runtime} /> : null;
  const waitingForVideo = runtime?.status === 'RUNNING' && runtime.provider === 'autodl' && Boolean(runtimeValue(runtime.output, 'providerCompletedAt'));
  const runtimeLabel = abandoned ? '已放弃' : waitingForVideo ? '等待视频返回' : missingMasterAudio ? '待导入' : runtime?.status === 'SUCCEEDED' && runtime.provider === 'cache' ? '已复用' : runtime ? runtimeLabels[runtime.status] : data.status;
  const prompt = preview;
  const generatedMediaNode = data.nodeType === 'generate.image' || data.nodeType === 'generate.video' || extractedFrame;
  const mediaArtifacts = runtime?.artifacts.filter((artifact) => artifact.kind === (data.nodeType === 'generate.video' ? 'VIDEO' : 'IMAGE')) ?? [];
  const coverArtifact = selectCoverArtifact(mediaArtifacts, data.coverAssetId);
  const imageArtifact = data.nodeType === 'generate.image' || extractedFrame ? coverArtifact : undefined;
  const videoArtifact = data.nodeType === 'generate.video' ? coverArtifact : undefined;
  const textArtifact = runtime?.artifacts.find((artifact) => artifact.kind === 'TEXT');
  const outputText = textArtifact?.textContent || runtimeValue(runtime?.output, 'text');
  const failed = runtime && ['FAILED', 'BLOCKED', 'NEEDS_REVIEW'].includes(runtime.status);
  const mediaOnlyResult = generatedMediaNode;
  const running = Boolean(runtime && ['WAITING', 'SUBMITTING', 'RUNNING'].includes(runtime.status));
  const runnable = runnableNodeTypes.has(data.nodeType);
  const videoProvider = plainText(data.config.provider) || 'comfyui';
  const videoUnavailable = data.nodeType === 'generate.video' && (
    (videoProvider === 'comfyui' && (!data.config.comfyUiConfigId || data.config.comfyUiConfigId === 'unconfigured'))
    || (videoProvider === 'autodl' && !plainText(data.config.autoDlModel))
  );
  const videoUnavailableMessage = videoProvider === 'autodl' ? '请先选择 AutoDL 模型' : '请先选择 ComfyUI 配置';
  const textProviderUnavailable = ['generate.text', 'skill.prompt'].includes(data.nodeType)
    && (!plainText(data.config.textProviderConfigId) || !(plainText(data.config.textModelId) || plainText(data.config.model)));
  const mediaClass = data.previewAsset ? `media-${data.previewAsset.kind}` : '';
  const isTextInput = data.nodeType === 'input.text';
  const authoredText = isTextInput
    ? promptPreview((data.config.content as { template?: unknown } | undefined)?.template, data.mentionNames ?? {}) || plainText(data.config.text)
    : '';
  const generatedSize = generatedNodeSize(data.nodeType, data.config);
  const minHeight = generatedSize?.height ?? (isTextInput
    ? 98
    : data.previewAsset?.kind === 'audio'
      ? 128
      : data.previewAsset
        ? 188
        : 98);
  const renderedHeight = typeof height === 'number' && Number.isFinite(height) ? height : minHeight;
  const totalTextLines = Math.max(3, Math.floor((renderedHeight - (isTextInput ? 28 : 58)) / 16));
  const inputTextLines = Math.min(4, Math.max(1, Math.floor(totalTextLines * 0.28)));
  const nodeTextStyle = {
    '--node-preview-lines': Math.max(2, totalTextLines),
    '--node-input-lines': inputTextLines,
    '--node-output-lines': Math.max(2, totalTextLines - inputTextLines),
  } as CSSProperties;
  const generationCount = Math.min(10, Math.max(1, Number(data.config.generationCount) || 1));
  const configuredDraws = data.nodeType === 'generate.video' && data.config.comfyUiMode === 'replay' ? 1 : generationCount;
  const requestedDraws = runtime?.mediaProgress?.requested ?? configuredDraws;
  const completedDraws = Math.min(requestedDraws, runtime?.mediaProgress?.completed ?? mediaArtifacts.length);
  const mediaProgressLabel = `${completedDraws} / ${requestedDraws}`;
  const placeholderMeta = extractedFrame ? '从来源视频提取 · 不调用生图'
    : data.nodeType === 'generate.video'
    ? `${videoResolutionLabel(data.config)} · ${videoDurationLabel(data.config)} · ${generationCount} 抽`
    : `${plainText(data.config.size) || '1:1'} · ${plainText(data.config.resolution) || '1k'} · ${generationCount} 抽`;
  const hasMediaResult = mediaArtifacts.length > 0;
  const mediaFailed = Boolean(failed) || runtime?.status === 'NEEDS_REVIEW';
  // 图片与视频节点把运行入口常驻在标题栏，文字类节点保持“选中后才出现”的轻量处理。
  const showRunControl = runnable && (generatedMediaNode || !selected);
  const titleStatusLabel = generatedMediaNode
    ? (mediaFailed ? '生成未完成' : running ? runtimeLabel ?? '运行中' : hasMediaResult ? '已生成' : '')
    : mediaOnlyResult ? '' : runtimeLabel && runtimeLabel !== '就绪' ? runtimeLabel : '';
  const titleStatusClass = missingMasterAudio ? '' : runtime?.status.toLowerCase() ?? 'ready';
  const showTitleActions = Boolean(titleStatusLabel) || showRunControl;
  const runLabel = generatedMediaNode && hasMediaResult && !running && !mediaFailed ? '运行' : '运行到此节点';
  const runControl = runnable && <AppTooltip content={(submissionBlocked || (data.runLocked ? '只读模式下只能运行图片或视频节点' : data.disabled ? '节点已停用' : running ? '节点正在运行' : textProviderUnavailable ? '请先选择生文服务和模型' : videoUnavailable ? videoUnavailableMessage : runLabel))}><button
    type="button"
    className={`flow-node-run nodrag nopan ${generatedMediaNode ? 'media-run-control' : ''}`}
    aria-label={runLabel}
    disabled={Boolean(submissionBlocked) || Boolean(data.runLocked) || Boolean(data.disabled) || running || videoUnavailable || textProviderUnavailable}
    onPointerDown={(event) => event.stopPropagation()}
    onClick={(event) => { event.stopPropagation(); data.onRun?.(id); }}
  >{running ? <LoaderCircle className="spin" size={12} /> : <Play size={12} fill="currentColor" />}</button></AppTooltip>;
  return (
    <div className={`flow-node-shell ${mediaArtifacts.length > 1 ? 'media-stack' : ''}`}>
      <NodeResizeHandles
        nodeId={id}
        visible={selected && !data.interactionLocked && !generatedMediaNode}
        mode="vertical"
        minWidth={data.previewAsset ? 220 : 200}
        minHeight={minHeight}
        className="flow-node-resize-handle"
      />
      {!sourceOnly && <Handle type="target" position={Position.Left} />}
      <article style={nodeTextStyle} data-status={runtime?.status.toLowerCase()} className={`flow-card node-${data.nodeType.replace('.', '-')} ${mediaClass} ${runtime ? `runtime-${runtime.status.toLowerCase()}` : ''} ${mediaOnlyResult ? 'media-only-result generated-media-node' : ''} ${selected ? 'selected' : ''} ${data.highlighted ? 'reference-highlight' : ''} ${data.disabled ? 'disabled' : ''}`}>
      {!isTextInput && (!mediaOnlyResult || selected || hasMediaResult) && <header className={`flow-node-title ${mediaOnlyResult ? 'flow-media-node-title' : ''}`}>
        <InlineEdit value={data.name} label="节点名称" disabled={Boolean(data.interactionLocked)} onCommit={(name) => data.onRename?.(id, name)} />
        {showTitleActions && <div className="flow-node-title-actions">
          {titleStatusLabel && <span className={`flow-node-status media-status ${titleStatusClass}`}>{titleStatusLabel}</span>}
          {showRunControl && runControl}
        </div>}
      </header>}
      {isTextInput ? (
        <div className="flow-text-input-preview" data-empty={!authoredText}>
          <PromptText data={data} value={authoredText || '输入文本…'} />
        </div>
      ) : generatedMediaNode ? (
        imageArtifact ? <div className="flow-node-runtime flow-node-image-result">
          <div className="flow-node-output-media">
            {imageArtifact.url ? <ImageLightboxPreview src={imageArtifact.url} resourceKey={imageArtifact.assetId ?? imageArtifact.id} alt={imageArtifact.name} expandable={selected} /> : <span>{imageArtifact.name}</span>}
          </div>
        </div> : videoArtifact ? <div className="flow-node-runtime flow-node-video-result">
          <div className="flow-node-output-media">{videoArtifact.url ? <VideoPlayer src={videoArtifact.url} mimeType={videoArtifact.mimeType} resourceKey={videoArtifact.assetId ?? videoArtifact.id} title={videoArtifact.name} compact hoverPreview /> : <span>{videoArtifact.name}</span>}</div>
        </div> : <div className={`flow-generated-placeholder ${failed ? 'failed' : ''} ${abandonControl ? 'with-submission-action' : ''}`}>
          {!abandonControl && (data.nodeType === 'generate.video' ? <Film size={24} /> : <ImageIcon size={24} />)}
          <strong>{abandoned ? '已放弃 · 可重新运行' : runtime?.status === 'NEEDS_REVIEW' ? '提交结果待确认' : failed ? '生成失败' : running ? `${runtimeLabel ?? '运行中'} · ${mediaProgressLabel}` : extractedFrame ? '等待来源视频，自动抽帧' : (data.nodeType === 'generate.video' ? '视频占位' : '图片占位')}</strong>
          <span>{placeholderMeta}</span>
          {failed && <AppTooltip content={<div className="full-text-tooltip">{runtime.errorMessage || '节点执行失败'}</div>}><small role="alert"><CircleAlert size={12} />{canAbandon ? '未收到任务回执，可放弃后修改或重新运行' : runtime.errorMessage || '节点执行失败'}</small></AppTooltip>}
          {abandonControl}
        </div>
      ) : missingMasterAudio ? (
        <AppTooltip content={<div className="full-text-tooltip">{authoredTemplate(data) || '尚未导入原曲。选择节点后添加音频素材。'}</div>}>
          <div className="flow-node-preview flow-missing-audio">
            <strong><Volume2 size={15} />原曲待导入</strong>
            <small>尚未获取音频文件</small>
          </div>
        </AppTooltip>
      ) : failed ? (
        <div className="flow-node-runtime flow-node-failure">
          <PromptText data={data} value={prompt} className="flow-node-prompt" />
          <div role="alert"><CircleAlert size={13} /><AppTooltip content={<div className="full-text-tooltip">{runtime.errorMessage || '节点执行失败'}</div>}><span>{runtime.errorMessage || '节点执行失败'}</span></AppTooltip></div>
        </div>
      ) : runtime?.status === 'SUCCEEDED' && outputText && !sourceOnly ? (
        <div className="flow-node-runtime flow-node-text-result">
          <small>输入</small><PromptText data={data} value={prompt} className="flow-node-text-clamp input" />
          <small>输出</small><PromptText data={data} value={outputText} template={outputText} className="flow-node-text-clamp output" />
        </div>
      ) : data.previewAsset ? (
        <div className="flow-node-media"><MediaPreview asset={data.previewAsset} compact hoverPreview showLoading expandable={selected && data.previewAsset.kind === 'image'} /></div>
      ) : (
        <div className="flow-node-preview">
          <PromptText data={data} value={prompt} />
        </div>
      )}
        {abandonControl && (mediaArtifacts.length > 0 || !generatedMediaNode) && <div className="flow-node-submission-action">{abandonControl}</div>}
        {generatedMediaNode && selected && (abandoned || (failed && mediaArtifacts.length > 0) || (running && requestedDraws > 1) || mediaArtifacts.length > 1) && <div className="flow-media-actions">
          {abandoned && <span className="flow-media-status">已放弃</span>}
          {failed && mediaArtifacts.length > 0 && <span className="flow-media-partial" role="alert" title={runtime.errorMessage || '后续生成失败'}><CircleAlert size={12} />已完成 {mediaProgressLabel}</span>}
          {running && requestedDraws > 1 && <span className="flow-media-progress" aria-label={`生成进度 ${mediaProgressLabel}`}>{mediaProgressLabel}</span>}
          {mediaArtifacts.length > 1 && <span className="flow-media-count" aria-label={`${mediaArtifacts.length} 个生成结果`}>×{mediaArtifacts.length}</span>}
        </div>}
      </article>
      <Handle type="source" position={Position.Right} />
    </div>
  );
}

export default memo(WorkbenchNode, (previous, next) => (
  previous.id === next.id
  && previous.data === next.data
  && previous.selected === next.selected
));
