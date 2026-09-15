import type { ReactElement } from 'react';
import { selectCoverArtifact } from '@uvb/contracts';
import type { ReferencePreview, WorkflowNode } from '../../types';
import NodeReferenceText from '../NodeReferenceText';
import ProgressiveImage from '../ProgressiveImage';
import AppTooltip from './AppTooltip';

const objectText = (value: unknown, key: string) => {
  if (!value || typeof value !== 'object') return '';
  const current = (value as Record<string, unknown>)[key];
  return typeof current === 'string' ? current.trim() : '';
};

export function referencePreviewForNode(node: WorkflowNode, names = node.data.mentionNames ?? {}): ReferencePreview {
  const runtime = node.data.runtime;
  const image = selectCoverArtifact(runtime?.artifacts.filter(artifact => artifact.kind === 'IMAGE') ?? [], node.data.coverAssetId);
  const text = runtime?.artifacts.find((artifact) => artifact.kind === 'TEXT')?.textContent
    || objectText(runtime?.output, 'text')
    || objectText(runtime?.input, 'text')
    || objectText(runtime?.input, 'prompt');
  const authored = typeof (node.data.config.content as { template?: unknown } | undefined)?.template === 'string'
    ? String((node.data.config.content as { template: string }).template).trim()
    : '';
  const fallbackText = node.data.nodeType === 'input.text' ? String(node.data.config.text ?? '').trim() : '';
  const previewText = node.data.nodeType === 'input.text'
    ? authored || text || fallbackText
    : text || authored || fallbackText;
  const imageUrl = image?.url || node.data.previewAsset?.url;
  const imageKey = image?.assetId || image?.id || node.data.previewAsset?.id;
  return {
    id: node.id,
    name: node.data.name,
    kind: node.data.output?.kind ?? node.data.kind,
    ...(node.data.output?.file ? { file: node.data.output.file } : {}),
    ...(previewText ? { text: previewText } : {}),
    ...(imageUrl ? { imageUrl } : {}),
    ...(imageKey ? { imageKey } : {}),
    ...(runtime?.status ? { status: runtime.status } : {}),
    ...(Object.keys(names).length ? { mentionNames: names } : {}),
  };
}

const statusLabel: Partial<Record<NonNullable<ReferencePreview['status']>, string>> = {
  WAITING: '等待运行',
  SUBMITTING: '提交中',
  RUNNING: '运行中',
  SUCCEEDED: '已完成',
  FAILED: '失败',
  BLOCKED: '已阻塞',
  NEEDS_REVIEW: '需复核',
  CANCELLED: '已取消',
};

export function ReferencePreviewCard({ source }: { source: ReferencePreview }) {
  return (
    <div className="reference-tooltip-card">
      <header><strong>@{source.name}</strong><span>{source.status ? statusLabel[source.status] : '参考源'}</span></header>
      {source.imageUrl && <div className="reference-tooltip-image"><ProgressiveImage src={source.imageUrl} resourceKey={source.imageKey ?? source.id} alt={`${source.name} 输出预览`} preserveAspectRatio /></div>}
      {source.text && <NodeReferenceText value={source.text} template={source.text} mentionNames={source.mentionNames} className="reference-tooltip-text" />}
      {!source.imageUrl && !source.text && <p className="reference-tooltip-empty">此节点还没有可预览的输出。</p>}
      <footer><span>{source.kind}</span>{source.file && <code>{source.file}</code>}</footer>
    </div>
  );
}

export default function ReferenceTooltip({ children, source, side = 'top' }: { children: ReactElement; source?: ReferencePreview | undefined; side?: 'top' | 'right' | 'bottom' | 'left' }) {
  if (!source) return children;
  return <AppTooltip content={<ReferencePreviewCard source={source} />} side={side} className="reference-tooltip">{children}</AppTooltip>;
}
