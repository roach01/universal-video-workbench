import type { ReactNode } from 'react';
import type { ReferencePreview } from '../types';
import AppTooltip from './ui/AppTooltip';
import { NodeReferenceToken } from './ui/NodeReference';

interface NodeReferenceTextProps {
  value: string;
  template?: string;
  mentionNames?: Record<string, string> | undefined;
  mentionSources?: Record<string, ReferencePreview> | undefined;
  className?: string;
  preformatted?: boolean;
  showFullTextTooltip?: boolean;
}

export default function NodeReferenceText({
  value,
  template = value,
  mentionNames = {},
  mentionSources = {},
  className = '',
  preformatted = false,
  showFullTextTooltip = false,
}: NodeReferenceTextProps) {
  const token = /\{\{node:([^{}]+)\}\}/g;
  const parts: Array<{ text: string; nodeId?: string }> = [];
  let cursor = 0;
  for (const match of template.matchAll(token)) {
    const nodeId = match[1];
    if (!nodeId) continue;
    if (match.index > cursor) parts.push({ text: template.slice(cursor, match.index) });
    parts.push({ text: `@${mentionNames[nodeId] ?? '已删除节点'}`, nodeId });
    cursor = match.index + match[0].length;
  }
  if (cursor < template.length) parts.push({ text: template.slice(cursor) });
  const hasReferences = parts.some((part) => part.nodeId);
  const content: ReactNode = hasReferences ? parts.map((part, index) => part.nodeId ? (
    <NodeReferenceToken
      key={`${part.nodeId}-${index}`}
      name={mentionNames[part.nodeId] ?? '已删除节点'}
      source={mentionSources[part.nodeId]}
      invalid={!mentionNames[part.nodeId]}
      className="flow-reference-token"
    />
  ) : <span key={index}>{part.text}</span>) : value;
  const accessibleText = hasReferences
    ? template.replace(token, (_match, nodeId: string) => `@${mentionNames[nodeId] ?? '已删除节点'}`)
    : value;
  const element = preformatted
    ? <pre className={className} aria-label={accessibleText}>{content}</pre>
    : <p className={className} aria-label={accessibleText}>{content}</p>;
  if (!hasReferences && showFullTextTooltip) return <AppTooltip content={<div className="full-text-tooltip">{value}</div>}>{element}</AppTooltip>;
  return element;
}
