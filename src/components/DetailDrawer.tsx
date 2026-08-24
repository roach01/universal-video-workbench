import { ChevronDown, ChevronUp } from 'lucide-react';
import { useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import type { WorkflowNode } from '../types';

type DetailTab = 'detail' | 'output' | 'log';

interface DetailDrawerProps {
  node: WorkflowNode | null;
  upstream: WorkflowNode[];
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
  const cells = tab === 'output'
    ? [['产物端口', node?.data.output?.port || '—'], ['文件名', node?.data.output?.file || '—'], ['数据类型', node?.data.output?.kind || '—']]
    : tab === 'log'
      ? [['最近事件', '节点配置已读取'], ['引用解析', `${upstream.length} 个上游产物可用`], ['执行日志', '等待下一次运行']]
      : [['节点', node ? `${node.data.kind} · ${node.id}` : '未选择'], ['输入引用', upstream.length ? upstream.map(item => item.data.output?.file).join(' · ') : '无上游输入'], ['运行状态', node?.data.status || '就绪']];
  return (
    <section className="detail-drawer" style={{ '--drawer-height': `${currentHeight}px` } as CSSProperties} data-od-id="node-detail-drawer">
      <div className="detail-resize" onPointerDown={beginResize} role="separator" aria-label="拖动调整详情区域高度" />
      <div className="detail-head"><div className="detail-tabs"><strong>{node?.data.name || '节点详情'}</strong>{([['detail', '详情'], ['output', '产物'], ['log', '日志']] as Array<[DetailTab, string]>).map(([id, label]) => <button key={id} className={tab === id ? 'active' : ''} onClick={() => setTab(id)}>{label}</button>)}</div><button className="icon-button" onClick={toggle} aria-label={collapsed ? '展开详情' : '折叠详情'}>{collapsed ? <ChevronUp size={15} /> : <ChevronDown size={15} />}</button></div>
      {!collapsed && <div className="detail-body">{cells.map(([label, value]) => <div className="detail-cell" key={label}><strong>{label}</strong><span>{value}</span></div>)}</div>}
    </section>
  );
}
