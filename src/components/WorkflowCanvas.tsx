import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { addEdge, Background, MiniMap, ReactFlow, useEdgesState, useNodesState, useReactFlow, useViewport, type Connection, type Edge, type NodeTypes } from '@xyflow/react';
import { Crosshair, Hand, Keyboard, Maximize2, Minus, MousePointer2, Plus, RotateCcw } from 'lucide-react';
import { initialEdges, initialNodes } from '../data';
import type { CanvasContextMenu, ContextAction, MediaAsset, OutputKind, PaletteItem, WorkflowNode, WorkflowNodeData } from '../types';
import AssetPicker from './AssetPicker';
import DetailDrawer from './DetailDrawer';
import NodeInspector from './NodeInspector';
import NodePalette from './NodePalette';
import WorkbenchNode from './WorkbenchNode';

const nodeTypes: NodeTypes = { workbench: WorkbenchNode };
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

interface WorkflowCanvasProps {
  assets: MediaAsset[];
  onAssetsChange: (assets: MediaAsset[]) => void;
  onToast: (message: string) => void;
}

export default function WorkflowCanvas({ assets, onAssetsChange, onToast }: WorkflowCanvasProps) {
  const [nodes, setNodes, onNodesChange] = useNodesState<WorkflowNode>(initialNodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>(initialEdges);
  const [selectedId, setSelectedId] = useState<string | null>('n5');
  const [panMode, setPanMode] = useState(false);
  const [assetPickerOpen, setAssetPickerOpen] = useState(false);
  const [context, setContext] = useState<CanvasContextMenu | null>(null);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const { fitView, getViewport, setViewport, screenToFlowPosition, zoomTo } = useReactFlow<WorkflowNode, Edge>();
  const { zoom } = useViewport();
  const selectedNode = nodes.find(node => node.id === selectedId) || null;

  const upstream = useMemo(() => {
    if (!selectedId) return [];
    const ids = new Set<string>();
    const visit = (target: string) => edges.filter(edge => edge.target === target).forEach(edge => { if (!ids.has(edge.source)) { ids.add(edge.source); visit(edge.source); } });
    visit(selectedId); return nodes.filter(node => ids.has(node.id));
  }, [edges, nodes, selectedId]);

  const updateSelected = (patch: Partial<WorkflowNodeData>) => setNodes(items => items.map(node => node.id === selectedId ? { ...node, data: { ...node.data, ...patch } } : node));
  const duplicateNode = useCallback((node: WorkflowNode | null = selectedNode) => {
    if (!node) return;
    const id = `n-${Date.now()}`;
    setNodes(items => [...items.map(item => ({ ...item, selected: false })), { ...node, id, position: { x: node.position.x + 35, y: node.position.y + 35 }, selected: true, data: { ...node.data, name: `${node.data.name} 副本` } }]); setSelectedId(id); onToast('节点已复制');
  }, [onToast, selectedNode, setNodes]);
  const deleteNode = useCallback((id: string | null = selectedId) => { if (!id) return; setNodes(items => items.filter(node => node.id !== id)); setEdges(items => items.filter(edge => edge.source !== id && edge.target !== id)); setSelectedId(null); onToast('节点已删除'); }, [onToast, selectedId, setEdges, setNodes]);
  const addNodeFromPalette = useCallback((item: PaletteItem) => {
    const element = wrapperRef.current;
    if (!element) return;
    const rect = element.getBoundingClientRect(); const position = screenToFlowPosition({ x: rect.left + rect.width * 0.52, y: rect.top + rect.height * 0.42 }); const id = `n-${Date.now()}`;
    const outputKind: OutputKind = item.kind.includes('IMAGE') ? 'image' : item.kind.includes('VIDEO') ? 'video' : item.kind === 'MEDIA' ? 'image' : 'text';
    const node: WorkflowNode = { id, type: 'workbench', position, selected: true, data: { ...item, summary: '等待配置输入与输出', assets: item.kind === 'MEDIA' ? ['asset-image-1'] : undefined, output: { port: 'output', kind: outputKind, file: `${item.name}_输出.dat` } } };
    setNodes(items => [...items.map(current => ({ ...current, selected: false })), node]); setSelectedId(id); onToast(`已添加“${item.name}”节点`);
  }, [onToast, screenToFlowPosition, setNodes]);

  const highlightReference = (id: string) => {
    setNodes(items => items.map(node => ({ ...node, data: { ...node.data, highlighted: node.id === id } })));
    window.setTimeout(() => setNodes(items => items.map(node => ({ ...node, data: { ...node.data, highlighted: false } }))), 1400);
    onToast('已高亮来源节点，当前选择保持不变');
  };
  const runNodes = useCallback((ids: Set<string>) => {
    const queue = nodes.filter(node => ids.has(node.id) && !node.data.disabled); let index = 0;
    setEdges(items => items.map(edge => ({ ...edge, animated: true })));
    const step = () => {
      setNodes(items => items.map(node => ({ ...node, data: { ...node.data, status: queue[index]?.id === node.id ? '运行中' : ids.has(node.id) && index > queue.findIndex(item => item.id === node.id) ? '完成' : node.data.status } })));
      index += 1;
      if (index <= queue.length) window.setTimeout(step, 430); else setEdges(items => items.map(edge => ({ ...edge, animated: false })));
    };
    step(); onToast(`已开始运行 ${queue.length} 个节点`);
  }, [nodes, onToast, setEdges, setNodes]);
  const runSelected = useCallback((through = false) => { if (!selectedId) return; const ids = new Set([selectedId]); if (through) upstream.forEach(node => ids.add(node.id)); runNodes(ids); }, [runNodes, selectedId, upstream]);

  useEffect(() => {
    const element = wrapperRef.current;
    if (!element) return undefined;
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const rect = element.getBoundingClientRect(); const point = { x: event.clientX - rect.left, y: event.clientY - rect.top }; const viewport = getViewport();
      const nextZoom = clamp(viewport.zoom * Math.exp(-event.deltaY * 0.0025), 0.35, 2); const ratio = nextZoom / viewport.zoom;
      setViewport({ x: point.x - (point.x - viewport.x) * ratio, y: point.y - (point.y - viewport.y) * ratio, zoom: nextZoom }, { duration: 0 });
    };
    element.addEventListener('wheel', wheel, { passive: false }); return () => element.removeEventListener('wheel', wheel);
  }, [getViewport, setViewport]);

  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (event.target instanceof Element && event.target.closest('input,textarea,select,[contenteditable="true"]')) return;
      const command = event.metaKey || event.ctrlKey;
      if (command && event.key === 'Enter') { event.preventDefault(); runSelected(event.shiftKey); }
      else if (command && event.key.toLowerCase() === 'd') { event.preventDefault(); duplicateNode(); }
      else if (command && ['+', '='].includes(event.key)) { event.preventDefault(); zoomTo(clamp(zoom + 0.1, 0.35, 2)); }
      else if (command && event.key === '-') { event.preventDefault(); zoomTo(clamp(zoom - 0.1, 0.35, 2)); }
      else if (event.key.toLowerCase() === 'h') setPanMode(true);
      else if (event.key.toLowerCase() === 'v') setPanMode(false);
      else if (event.key.toLowerCase() === 'f') fitView({ padding: 0.18, duration: 220 });
      else if (event.key === '?') setShortcutsOpen(true);
    };
    window.addEventListener('keydown', keydown); return () => window.removeEventListener('keydown', keydown);
  }, [duplicateNode, fitView, runSelected, zoom, zoomTo]);

  const onConnect = useCallback((connection: Connection) => setEdges(items => addEdge({ ...connection, animated: false }, items)), [setEdges]);
  const chooseAssets = (ids: string[]) => {
    const chosen = ids.map(id => assets.find(asset => asset.id === id)).filter((asset): asset is MediaAsset => Boolean(asset)); updateSelected({ assets: ids, summary: `参考素材 · ${chosen.length} 个`, output: { port: 'media', kind: chosen.every(asset => asset.kind === 'image') ? 'image' : chosen.every(asset => asset.kind === 'sound') ? 'sound' : 'media', file: chosen.map(asset => asset.name).join('、') } }); setAssetPickerOpen(false); onToast(`已选择 ${chosen.length} 个参考素材`);
  };
  const openContext = (event: Pick<MouseEvent, 'preventDefault' | 'clientX' | 'clientY'>, node: WorkflowNode | null = null) => { event.preventDefault(); if (node) setSelectedId(node.id); setContext({ nodeId: node?.id, x: Math.min(event.clientX, window.innerWidth - 240), y: Math.min(event.clientY, window.innerHeight - 300) }); };
  const contextAction = (action: ContextAction) => {
    const node = nodes.find(item => item.id === context?.nodeId);
    if (action === 'run' && node) runNodes(new Set([node.id]));
    if (action === 'through' && node) runSelected(true);
    if (action === 'duplicate' && node) duplicateNode(node);
    if (action === 'toggle' && node) setNodes(items => items.map(item => item.id === node.id ? { ...item, data: { ...item.data, disabled: !item.data.disabled } } : item));
    if (action === 'delete' && node) deleteNode(node.id);
    if (action === 'add-text') addNodeFromPalette({ name: '文本输入', kind: 'INPUT', glyph: 'TXT' });
    if (action === 'add-media') addNodeFromPalette({ name: '参考素材', kind: 'MEDIA', glyph: 'REF' });
    if (action === 'fit') fitView({ padding: 0.18, duration: 220 });
    setContext(null);
  };

  return (
    <div className="workflow-layout">
      <NodePalette onAdd={addNodeFromPalette} />
      <div className="flow-stage" ref={wrapperRef} onClick={() => setContext(null)}>
        <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} onNodesChange={onNodesChange} onEdgesChange={onEdgesChange} onConnect={onConnect} onNodeClick={(_, node) => setSelectedId(node.id)} onPaneClick={() => setSelectedId(null)} onNodeContextMenu={(event, node) => openContext(event, node)} onPaneContextMenu={event => openContext(event)} onSelectionChange={({ nodes: selected }) => selected[0] && setSelectedId(selected[0].id)} nodesDraggable={!panMode} panOnDrag={panMode ? [0, 1, 2] : [1, 2]} selectionOnDrag={!panMode} zoomOnScroll={false} zoomOnPinch={false} minZoom={0.35} maxZoom={2} fitView>
          <Background gap={18} size={1} color="var(--border)" /><MiniMap pannable zoomable nodeColor="var(--surface)" nodeStrokeColor="var(--muted)" maskColor="color-mix(in oklch, var(--bg) 68%, transparent)" />
        </ReactFlow>
        <div className="canvas-topbar"><div className="tool-group"><button onClick={() => fitView({ padding: 0.18, duration: 220 })}><Maximize2 size={14} />适应画布</button><button onClick={() => setShortcutsOpen(true)}><Keyboard size={14} />快捷键</button></div><div className="tool-group"><button onClick={() => zoomTo(clamp(zoom - .1, .35, 2))}><Minus size={14} /></button><span>{Math.round(zoom * 100)}%</span><button onClick={() => zoomTo(clamp(zoom + .1, .35, 2))}><Plus size={14} /></button></div></div>
        <div className="canvas-quick"><button className={!panMode ? 'active' : ''} onClick={() => setPanMode(false)} title="选择工具"><MousePointer2 size={15} /></button><button className={panMode ? 'active' : ''} onClick={() => setPanMode(true)} title="平移工具"><Hand size={15} /></button><button onClick={() => zoomTo(clamp(zoom + .1, .35, 2))}><Plus size={15} /></button><button onClick={() => zoomTo(clamp(zoom - .1, .35, 2))}><Minus size={15} /></button><button onClick={() => zoomTo(1)}><RotateCcw size={15} /></button><button onClick={() => fitView({ padding: .18, duration: 220 })}><Crosshair size={15} /></button></div>
        <DetailDrawer node={selectedNode} upstream={upstream} />
      </div>
      <NodeInspector node={selectedNode} upstream={upstream} assets={assets} onChange={updateSelected} onDuplicate={() => duplicateNode()} onDelete={() => deleteNode()} onChooseAssets={() => setAssetPickerOpen(true)} onHighlight={highlightReference} />
      {context && <div className="context-menu" style={{ left: context.x, top: context.y }} onClick={event => event.stopPropagation()}>{context.nodeId ? <><span>节点操作</span><button onClick={() => contextAction('run')}>运行当前节点 <kbd>⌘↵</kbd></button><button onClick={() => contextAction('through')}>运行到此节点 <kbd>⇧⌘↵</kbd></button><hr /><button onClick={() => contextAction('duplicate')}>复制节点 <kbd>⌘D</kbd></button><button onClick={() => contextAction('toggle')}>启用／停用</button><button onClick={() => contextAction('delete')}>删除节点 <kbd>Delete</kbd></button></> : <><span>画布操作</span><button onClick={() => contextAction('add-text')}>添加文本输入</button><button onClick={() => contextAction('add-media')}>添加参考素材</button><hr /><button onClick={() => contextAction('fit')}>适应画布 <kbd>F</kbd></button></>}</div>}
      {shortcutsOpen && <div className="modal-backdrop"><div className="modal"><header><div><h2>画布快捷键</h2><p>工程版支持键盘、组合键与指针缩放。</p></div><button className="icon-button" onClick={() => setShortcutsOpen(false)}>×</button></header><div className="shortcut-grid">{[['运行节点','⌘ Enter'],['运行到此','⇧ ⌘ Enter'],['复制节点','⌘ D'],['放大／缩小','⌘ + / −'],['选择／平移','V / H'],['适应画布','F'],['指针缩放','Ctrl/⌘ + 滚轮'],['右键菜单','右键']].map(([label, key]) => <div key={label}><span>{label}</span><kbd>{key}</kbd></div>)}</div></div></div>}
      <AssetPicker key={`${assetPickerOpen}-${selectedId}`} open={assetPickerOpen} assets={assets} initialIds={selectedNode?.data.assets || []} onImport={items => onAssetsChange([...assets, ...items])} onCancel={() => setAssetPickerOpen(false)} onConfirm={chooseAssets} />
    </div>
  );
}
