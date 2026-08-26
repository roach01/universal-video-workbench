import { ChevronDown, ChevronUp, CircleAlert } from 'lucide-react';
import { useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import type { WorkflowNode } from '../types';
import ProgressiveImage from './ProgressiveImage';

type DetailTab = 'detail' | 'output' | 'log';

interface DetailDrawerProps {
  node: WorkflowNode | null;
  upstream: WorkflowNode[];
}

const statusLabels = {
  WAITING: '排队', SUBMITTING: '提交中', RUNNING: '运行中', SUCCEEDED: '完成',
  FAILED: '失败', BLOCKED: '已阻塞', NEEDS_REVIEW: '需复核', CANCELLED: '已取消',
} as const;

function objectText(value: unknown, key: string): string {
  if (!value || typeof value !== 'object') return '';
  const current = (value as Record<string, unknown>)[key];
  return typeof current === 'string' ? current : '';
}

export default function DetailDrawer({ node, upstream }: DetailDrawerProps) {
  const [height, setHeight] = useState(176);
  const [collapsed, setCollapsed] = useState(false);
  const [tab, setTab] = useState<DetailTab>('detail');
  const previousHeight = useRef(176);
  const beginResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const startY = event.clientY, startHeight = height;
    const move = (moveEvent: PointerEvent) => { const next = Math.max(88, Math.min(window.innerHeight * 0.48, startHeight + startY - moveEvent.clientY)); setHeight(next); previousHeight.current = next; setCollapsed(false); };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
  };
  const toggle = () => { setCollapsed(value => { const next = !value; if (!next) setHeight(previousHeight.current); return next; }); };
  const currentHeight = collapsed ? 44 : height;
  const runtime = node?.data.runtime;
  const prompt = objectText(runtime?.input, 'prompt') || objectText(runtime?.input, 'text');
  const cells = [
    ['节点', node ? `${node.data.name} / ${node.data.kind}` : '未选择'],
    ['输入引用', upstream.length ? upstream.map((item) => item.data.name).join(' / ') : '无上游输入'],
    ['运行状态', runtime ? statusLabels[runtime.status] : '就绪'],
    ...(prompt ? [['本次输入', prompt]] : []),
  ];
  const outputText = runtime?.artifacts.find((artifact) => artifact.kind === 'TEXT')?.textContent || objectText(runtime?.output, 'text');
  return (
    <section className="detail-drawer" style={{ '--drawer-height': `${currentHeight}px` } as CSSProperties} data-od-id="node-detail-drawer">
      <div className="detail-resize" onPointerDown={beginResize} role="separator" aria-label="拖动调整详情区域高度" />
      <div className="detail-head"><div className="detail-tabs"><strong>{node?.data.name || '节点详情'}</strong>{([['detail', '详情'], ['output', '产物'], ['log', '日志']] as Array<[DetailTab, string]>).map(([id, label]) => <button key={id} className={tab === id ? 'active' : ''} onClick={() => setTab(id)}>{label}</button>)}</div><button className="icon-button" onClick={toggle} aria-label={collapsed ? '展开详情' : '折叠详情'}>{collapsed ? <ChevronUp size={15} /> : <ChevronDown size={15} />}</button></div>
      {!collapsed && tab === 'detail' && <div className="detail-body">{cells.map(([label, value]) => <div className="detail-cell" key={label}><strong>{label}</strong><span title={value}>{value}</span></div>)}</div>}
      {!collapsed && tab === 'output' && <div className="detail-output">
        {runtime?.artifacts.map((artifact) => artifact.kind === 'IMAGE' ? (
          <figure key={artifact.id}>{artifact.url ? <ProgressiveImage src={artifact.url} resourceKey={artifact.assetId ?? artifact.id} alt={artifact.name} showStatus /> : <div className="detail-output-missing">预览地址暂不可用</div>}<figcaption><strong>{artifact.name}</strong><span>{artifact.mimeType}</span></figcaption></figure>
        ) : artifact.kind === 'TEXT' ? <div className="detail-output-text" key={artifact.id}><strong>{artifact.name}</strong><pre>{artifact.textContent}</pre></div>
          : <div className="detail-output-file" key={artifact.id}><strong>{artifact.name}</strong><span>{artifact.mimeType}</span></div>)}
        {!runtime?.artifacts.length && outputText && <div className="detail-output-text"><strong>文本输出</strong><pre>{outputText}</pre></div>}
        {!runtime?.artifacts.length && !outputText && <p className="detail-empty">本次运行还没有产物。</p>}
      </div>}
      {!collapsed && tab === 'log' && <div className="detail-log">
        {runtime?.diagnostic ? <div className="detail-diagnostic" role="alert"><header><CircleAlert size={15} /><strong>{runtime.diagnostic.reason}</strong><code>{runtime.errorCategory}</code></header><p>{runtime.diagnostic.suggestion}</p><small>{runtime.diagnostic.retryable ? '修复后可从最近运行中重试' : '请先人工确认，不要直接重新提交'}</small></div>
          : <div className="detail-log-grid"><div><strong>节点状态</strong><span>{runtime ? statusLabels[runtime.status] : '尚未运行'}</span></div><div><strong>Provider</strong><span>{runtime?.provider || '未调用'}</span></div><div><strong>上游输入</strong><span>{upstream.length} 个</span></div></div>}
      </div>}
    </section>
  );
}
