import { Handle, Position, type NodeProps } from '@xyflow/react';
import { autoDlVideoDimensions, renderRichTextTemplate, videoAspectRatioSchema, videoDimensions, videoResolutionSchema } from '@uvb/contracts';
import { CircleAlert, Film, Image as ImageIcon, LoaderCircle, Play, Type } from 'lucide-react';
import { memo, type CSSProperties } from 'react';
import { generatedNodeSize } from '../lib/canvas-layout';
import { productionRunDisabledReason } from '../lib/production-run-readiness';
import type { WorkflowNode } from '../types';
import ImageLightboxPreview from './ImageLightboxPreview';
import MediaPreview from './MediaPreview';
import NodeReferenceText from './NodeReferenceText';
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

function nodePreview(data: WorkflowNode['data']): { body: string; meta?: string } {
  const content = data.config.content as { template?: unknown } | undefined;
  const authored = promptPreview(content?.template, data.mentionNames ?? {});
  switch (data.nodeType) {
    case 'input.text':
      return { body: authored || plainText(data.config.text) || '输入文本内容' };
    case 'generate.text':
      return { body: authored || promptPreview(data.config.prompt, data.mentionNames ?? {}) || '填写生成提示词', meta: plainText(data.config.textModelId) || plainText(data.config.model) || '待选择生文模型' };
    case 'optimize.prompt':
      return { body: authored || promptPreview(data.config.prompt, data.mentionNames ?? {}) || '填写视频提示词需求', meta: data.config.targetModel === 'minimax-h3' ? 'MiniMax H3' : plainText(data.config.targetModel) };
    case 'generate.image':
      return { body: authored || promptPreview(data.config.prompt, data.mentionNames ?? {}) || '填写图片提示词', meta: `${plainText(data.config.size) || '1:1'} / ${plainText(data.config.resolution) || '1k'}` };
    case 'skill.prompt':
      return { body: authored || plainText(data.config.input) || '填写 Skill 输入', meta: data.config.skillVersionId === 'unconfigured' ? '尚未选择 Skill' : '声明式 Skill' };
    case 'output':
      return { body: data.output?.file || '等待上游输出' };
    case 'generate.video':
      const providerLabel = videoProviderLabel(data.config);
      return {
        body: authored || promptPreview(data.config.prompt, data.mentionNames ?? {}) || `配置 ${providerLabel} 视频模型`,
        meta: `${videoResolutionLabel(data.config)} / ${videoDurationLabel(data.config)} · ${providerLabel}`,
      };
    default:
      return { body: data.summary };
  }
}

function authoredTemplate(data: WorkflowNode['data']): string {
  const content = data.config.content as { template?: unknown } | undefined;
  if (typeof content?.template === 'string' && content.template.trim()) return content.template.trim();
  if (data.nodeType === 'input.text') return plainText(data.config.text);
  if (data.nodeType === 'skill.prompt') return plainText(data.config.input);
  if (['generate.text', 'generate.image', 'generate.video', 'optimize.prompt'].includes(data.nodeType)) return plainText(data.config.prompt);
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

const runnableNodeTypes = new Set<WorkflowNode['data']['nodeType']>(['generate.text', 'generate.image', 'generate.video', 'optimize.prompt', 'skill.prompt', 'output']);

function runtimeValue(value: unknown, key: string): string {
  if (!value || typeof value !== 'object' || !(key in value)) return '';
  const current = (value as Record<string, unknown>)[key];
  return typeof current === 'string' ? current.trim() : '';
}

function WorkbenchNode({ id, data, selected, height }: NodeProps<WorkflowNode>) {
  const extractedFrame = data.nodeType === 'asset.reference' && Boolean(data.config.videoFrame);
  const sourceOnly = data.nodeType === 'asset.reference' && !extractedFrame;
  const targetOnly = data.kind === 'OUTPUT';
  const preview = nodePreview(data);
  const runtime = data.runtime;
  const runtimeLabel = runtime?.status === 'SUCCEEDED' && runtime.provider === 'cache' ? '已复用' : runtime ? runtimeLabels[runtime.status] : data.status;
  const prompt = preview.body;
  const generatedMediaNode = data.nodeType === 'generate.image' || data.nodeType === 'generate.video' || extractedFrame;
  const mediaArtifacts = runtime?.artifacts.filter((artifact) => artifact.kind === (data.nodeType === 'generate.video' ? 'VIDEO' : 'IMAGE')) ?? [];
  const currentMediaReview = data.mediaReview && mediaArtifacts.some(artifact => artifact.assetId === data.mediaReview?.assetId) ? data.mediaReview : undefined;
  const imageArtifact = data.nodeType === 'generate.image' || extractedFrame ? mediaArtifacts[0] : undefined;
  const videoArtifact = data.nodeType === 'generate.video' ? mediaArtifacts[0] : undefined;
  const textArtifact = runtime?.artifacts.find((artifact) => artifact.kind === 'TEXT');
  const outputText = textArtifact?.textContent || runtimeValue(runtime?.output, 'text');
  const failed = runtime && ['FAILED', 'BLOCKED', 'NEEDS_REVIEW'].includes(runtime.status);
  const mediaOnlyResult = generatedMediaNode;
  const running = Boolean(runtime && ['WAITING', 'SUBMITTING', 'RUNNING'].includes(runtime.status));
  const readiness = data.nodeType === 'generate.video' ? data.config.productionReadiness as { status: string; missing: string[] } | undefined : undefined;
  const readinessLabel = ({ PLANNED: '待摄影方案', AWAITING_PROMPT: '待视频提示词', AWAITING_REFERENCE: '等待参考素材', NEEDS_REPAIR: '提示词待修复' } as Record<string, string>)[readiness?.status ?? ''];
  const productionBlockedReason = productionRunDisabledReason(data.nodeType, data.config);
  const runnable = runnableNodeTypes.has(data.nodeType);
  const videoProvider = plainText(data.config.provider) || 'comfyui';
  const videoUnavailable = data.nodeType === 'generate.video' && (
    (videoProvider === 'comfyui' && (!data.config.comfyUiConfigId || data.config.comfyUiConfigId === 'unconfigured'))
    || (videoProvider === 'autodl' && !plainText(data.config.autoDlModel))
  );
  const videoUnavailableMessage = videoProvider === 'autodl' ? '请先选择 AutoDL 模型' : '请先选择 ComfyUI 配置';
  const textProviderUnavailable = ['generate.text', 'optimize.prompt', 'skill.prompt'].includes(data.nodeType)
    && (!plainText(data.config.textProviderConfigId) || !(plainText(data.config.textModelId) || plainText(data.config.model)));
  const mediaClass = data.previewAsset ? `media-${data.previewAsset.kind}` : '';
  const isTextInput = data.nodeType === 'input.text';
  const authoredText = isTextInput
    ? promptPreview((data.config.content as { template?: unknown } | undefined)?.template, data.mentionNames ?? {}) || plainText(data.config.text)
    : '';
  const characterCount = Array.from(authoredText).length;
  const generatedSize = generatedNodeSize(data.nodeType, data.config);
  const minHeight = generatedSize?.height ?? (isTextInput
    ? 164
    : data.previewAsset?.kind === 'audio'
      ? 128
      : data.previewAsset
        ? 188
        : 98);
  const renderedHeight = typeof height === 'number' && Number.isFinite(height) ? height : minHeight;
  const totalTextLines = Math.max(3, Math.floor((renderedHeight - 58) / 16));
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
  const runControl = runnable && <AppTooltip content={productionBlockedReason || (data.runLocked ? 'Agent 编排期间只能运行图片或视频节点' : data.disabled ? '节点已停用' : running ? '节点正在运行' : textProviderUnavailable ? '请先选择生文服务和模型' : videoUnavailable ? videoUnavailableMessage : '运行到此节点')}><button
    type="button"
    className={`flow-node-run nodrag nopan ${generatedMediaNode ? 'media-run-control' : ''}`}
    aria-label="运行到此节点"
    title={productionBlockedReason || undefined}
    disabled={Boolean(productionBlockedReason) || Boolean(data.runLocked) || Boolean(data.disabled) || running || videoUnavailable || textProviderUnavailable}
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
      <article style={nodeTextStyle} data-status={runtime?.status.toLowerCase()} className={`flow-card node-${data.nodeType.replace('.', '-')} ${mediaClass} ${runtime ? `runtime-${runtime.status.toLowerCase()}` : ''} ${mediaOnlyResult ? 'media-only-result generated-media-node' : ''} ${selected ? 'selected' : ''} ${data.highlighted ? 'reference-highlight' : ''} ${data.disabled ? 'disabled' : ''} ${data.agentUpdated ? 'agent-updated' : ''}`}>
      <header className={`flow-node-title ${mediaOnlyResult ? 'flow-media-node-title' : ''}`}>
        {isTextInput ? (
          <div className="flow-text-heading">
            <span className="flow-text-kicker"><Type size={10} />文本源</span>
            <InlineEdit value={data.name} label="节点名称" disabled={Boolean(data.interactionLocked)} onCommit={(name) => data.onRename?.(id, name)} />
          </div>
        ) : <InlineEdit value={data.name} label="节点名称" disabled={Boolean(data.interactionLocked)} onCommit={(name) => data.onRename?.(id, name)} />}
        {!mediaOnlyResult && ((runtimeLabel && runtimeLabel !== '就绪') || runnable) && <div className="flow-node-title-actions">
          {runtimeLabel && runtimeLabel !== '就绪' && <span className={`flow-node-status ${runtime?.status.toLowerCase() ?? ''}`}>{runtimeLabel}</span>}
          {runControl}
        </div>}
      </header>
      {generatedMediaNode ? (
        imageArtifact ? <div className="flow-node-runtime flow-node-image-result">
          <div className="flow-node-output-media">
            {imageArtifact.url ? <ImageLightboxPreview src={imageArtifact.url} resourceKey={imageArtifact.assetId ?? imageArtifact.id} alt={imageArtifact.name} expandable={selected} /> : <span>{imageArtifact.name}</span>}
          </div>
        </div> : videoArtifact ? <div className="flow-node-runtime flow-node-video-result">
          <div className="flow-node-output-media">{videoArtifact.url ? <VideoPlayer src={videoArtifact.url} mimeType={videoArtifact.mimeType} resourceKey={videoArtifact.assetId ?? videoArtifact.id} title={videoArtifact.name} compact hoverPreview /> : <span>{videoArtifact.name}</span>}</div>
        </div> : <div className={`flow-generated-placeholder ${failed ? 'failed' : ''}`}>
          {data.nodeType === 'generate.video' ? <Film size={24} /> : <ImageIcon size={24} />}
          <strong>{failed ? '生成失败' : running ? `${runtimeLabel ?? '运行中'} · ${mediaProgressLabel}` : extractedFrame ? '等待来源视频，自动抽帧' : readinessLabel ?? (data.nodeType === 'generate.video' ? '视频占位' : '图片占位')}</strong>
          <span>{placeholderMeta}</span>
          {!failed && !running && readiness?.missing.length ? <small title={readiness.missing.join('；')}>{readiness.missing.join('；')}</small> : null}
          {failed && <AppTooltip content={<div className="full-text-tooltip">{runtime.errorMessage || '节点执行失败'}</div>}><small role="alert"><CircleAlert size={12} />{runtime.errorMessage || '节点执行失败'}</small></AppTooltip>}
        </div>
      ) : failed ? (
        <div className="flow-node-runtime flow-node-failure">
          <PromptText data={data} value={prompt} className="flow-node-prompt" />
          <div role="alert"><CircleAlert size={13} /><AppTooltip content={<div className="full-text-tooltip">{runtime.errorMessage || '节点执行失败'}</div>}><span>{runtime.errorMessage || '节点执行失败'}</span></AppTooltip></div>
        </div>
      ) : runtime?.status === 'SUCCEEDED' && outputText ? (
        <div className="flow-node-runtime flow-node-text-result">
          <small>输入</small><PromptText data={data} value={prompt} className="flow-node-text-clamp input" />
          <small>输出</small><PromptText data={data} value={outputText} template={outputText} className="flow-node-text-clamp output" />
        </div>
      ) : data.previewAsset ? (
        <div className="flow-node-media"><MediaPreview asset={data.previewAsset} compact hoverPreview showLoading expandable={selected && data.previewAsset.kind === 'image'} /></div>
      ) : isTextInput ? (
        <div className="flow-text-input-preview" data-empty={characterCount === 0}>
          <PromptText data={data} value={authoredText || '在右侧面板写下正文'} />
          <footer><span>{characterCount > 0 ? `${characterCount} 字符` : '空白文稿'}</span><strong>可引用输入</strong></footer>
        </div>
      ) : (
        <div className="flow-node-preview">
          <PromptText data={data} value={prompt} />
          {preview.meta && <small>{preview.meta}</small>}
        </div>
      )}
        {generatedMediaNode && <div className="flow-media-actions">
          <span className={`flow-media-review ${currentMediaReview?.status ?? 'pending'}`} title={currentMediaReview?.note || undefined}>{running ? runtimeLabel : currentMediaReview?.status === 'rejected' ? '需修复' : currentMediaReview?.status === 'accepted' ? '审片通过' : failed ? '生成未完成' : mediaArtifacts.length ? '待初审' : readinessLabel ?? '待生成'}</span>
          {failed && mediaArtifacts.length > 0 && <span className="flow-media-partial" role="alert" title={runtime.errorMessage || '后续生成失败'}><CircleAlert size={12} />已完成 {mediaProgressLabel}</span>}
          {running && requestedDraws > 1 && <span className="flow-media-progress" aria-label={`生成进度 ${mediaProgressLabel}`}>{mediaProgressLabel}</span>}
          {mediaArtifacts.length > 1 && <span className="flow-media-count" aria-label={`${mediaArtifacts.length} 个生成结果`}>×{mediaArtifacts.length}</span>}
          {runControl}
        </div>}
      </article>
      {!targetOnly && <Handle type="source" position={Position.Right} />}
    </div>
  );
}

export default memo(WorkbenchNode, (previous, next) => (
  previous.id === next.id
  && previous.data === next.data
  && previous.selected === next.selected
));
