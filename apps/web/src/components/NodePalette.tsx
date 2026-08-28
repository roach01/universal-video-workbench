import { Box, ChevronRight, Film, Folder, GripVertical, Image as ImageIcon, ListTree, Music2, Search, Shapes, Sparkles, Type, Workflow } from 'lucide-react';
import { memo, useMemo, useState } from 'react';
import { paletteItems } from '../data';
import type { MediaAsset, PaletteItem, WorkflowGroupNode, WorkflowNode } from '../types';
import ProgressiveImage from './ProgressiveImage';

export const NODE_DRAG_TYPE = 'application/x-uvb-node';
export const ASSET_DRAG_TYPE = 'application/x-uvb-asset';

interface NodePaletteProps {
  readOnly?: boolean;
  onAdd: (item: PaletteItem) => void;
  onAddAsset: (asset: MediaAsset) => void;
  assets: MediaAsset[];
  outlineNodes: WorkflowNode[];
  outlineGroups: WorkflowGroupNode[];
  selectedId: string | null;
  onSelectOutline: (id: string) => void;
}

function NodePalette({ readOnly = false, onAdd, onAddAsset, assets, outlineNodes, outlineGroups, selectedId, onSelectOutline }: NodePaletteProps) {
  const [query, setQuery] = useState('');
  const [tab, setTab] = useState<'nodes' | 'assets' | 'outline'>('nodes');
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set());
  const groups = useMemo(() => {
    const result: Record<string, PaletteItem[]> = {};
    paletteItems
      .filter((item) => `${item.name}${item.kind}`.toLowerCase().includes(query.toLowerCase()))
      .forEach((item) => (result[item.group ?? '其他'] ||= []).push(item));
    return result;
  }, [query]);
  const filteredAssets = useMemo(() => assets.filter((asset) => asset.name.toLowerCase().includes(query.toLowerCase())), [assets, query]);
  const outlineQuery = query.trim().toLowerCase();
  const rootOutlineNodes = outlineNodes.filter((node) => !node.parentId && node.data.name.toLowerCase().includes(outlineQuery));
  const visibleOutlineGroups = outlineGroups.filter((group) => group.data.name.toLowerCase().includes(outlineQuery)
    || outlineNodes.some((node) => node.parentId === group.id && node.data.name.toLowerCase().includes(outlineQuery)));
  const assetIcon = (asset: MediaAsset) => asset.kind === 'image' ? <ImageIcon size={16} /> : asset.kind === 'audio' ? <Music2 size={16} /> : <Film size={16} />;
  const nodeIcon = (node: WorkflowNode) => node.data.nodeType === 'input.text' ? <Type size={14} />
    : node.data.nodeType === 'asset.reference' ? <ImageIcon size={14} />
      : node.data.nodeType === 'output' ? <Box size={14} />
        : node.data.nodeType === 'skill.prompt' ? <Workflow size={14} />
          : <Sparkles size={14} />;
  const switchTab = (next: typeof tab) => { setTab(next); setQuery(''); };
  const toggleGroup = (id: string) => setCollapsedGroups((current) => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  return (
    <aside className="node-palette" data-od-id="node-library">
      <div className="panel-title">
        <div><span className="eyebrow">{tab === 'outline' ? 'OUTLINE' : 'LIBRARY'}</span><strong>{tab === 'outline' ? '画布结构' : '添加到画布'}</strong></div>
        {tab !== 'outline' && <span className="drag-label"><GripVertical size={13} />{readOnly ? '查看模式' : '拖放'}</span>}
      </div>
      <div className="palette-tabs three">
        <button className={tab === 'nodes' ? 'active' : ''} onClick={() => switchTab('nodes')}><Shapes size={15} />节点</button>
        <button className={tab === 'assets' ? 'active' : ''} onClick={() => switchTab('assets')}><Box size={15} />素材<span>{assets.length}</span></button>
        <button className={tab === 'outline' ? 'active' : ''} onClick={() => switchTab('outline')}><ListTree size={15} />大纲<span>{outlineNodes.length}</span></button>
      </div>
      <label className="search-field"><Search size={15} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={tab === 'nodes' ? '搜索节点或 Skill' : tab === 'assets' ? '搜索账户素材' : '搜索画布节点'} /></label>
      <div className="palette-scroll">
        {tab === 'nodes' && Object.entries(groups).map(([group, items]) => (
          <section key={group} className="palette-group">
            <h3>{group}</h3>
            {items.map((item) => (
              <button
                key={`${group}-${item.name}`}
                className="palette-item"
                disabled={readOnly}
                draggable={!readOnly}
                onDragStart={(event) => { event.dataTransfer.setData(NODE_DRAG_TYPE, JSON.stringify(item)); event.dataTransfer.effectAllowed = 'copy'; }}
                onClick={() => onAdd(item)}
              >
                <span className="node-glyph">{item.glyph}</span>
                <span><strong>{item.name}</strong><small>{item.kind}</small></span>
                <GripVertical size={14} />
              </button>
            ))}
          </section>
        ))}
        {tab === 'assets' && <section className="palette-group asset-palette-group"><h3>账户素材</h3>{filteredAssets.map((asset) => (
          <button
            key={asset.id}
            className="palette-asset"
            disabled={readOnly}
            draggable={!readOnly}
            onDragStart={(event) => { event.dataTransfer.setData(ASSET_DRAG_TYPE, JSON.stringify(asset)); event.dataTransfer.effectAllowed = 'copy'; }}
            onClick={() => onAddAsset(asset)}
          >
            <span className="palette-asset-thumb">{asset.kind === 'image' && asset.url ? <ProgressiveImage src={asset.url} resourceKey={asset.id} alt="" /> : assetIcon(asset)}</span>
            <span><strong>{asset.name}</strong><small>{asset.meta}</small></span>
            <GripVertical size={14} />
          </button>
        ))}{!filteredAssets.length && <div className="palette-empty"><Box size={20} /><span>暂无匹配素材</span><small>可直接把本地媒体文件拖进画布</small></div>}</section>}
        {tab === 'outline' && (
          <section className="canvas-outline" aria-label="画布节点大纲">
            {visibleOutlineGroups.map((group) => {
              const children = outlineNodes.filter((node) => node.parentId === group.id && node.data.name.toLowerCase().includes(outlineQuery));
              const collapsed = collapsedGroups.has(group.id) && !outlineQuery;
              return (
                <div className="outline-group" key={group.id}>
                  <div className={`outline-group-row ${selectedId === group.id ? 'selected' : ''}`}>
                    <button className="outline-toggle" aria-label={`${collapsed ? '展开' : '折叠'} ${group.data.name}`} aria-expanded={!collapsed} onClick={() => toggleGroup(group.id)}><ChevronRight size={13} /></button>
                    <button className="outline-select" onClick={() => onSelectOutline(group.id)}><Folder size={15} /><span>{group.data.name}</span><small>{children.length}</small></button>
                  </div>
                  {!collapsed && <div className="outline-children">{children.map((node) => <button className={selectedId === node.id ? 'selected' : ''} key={node.id} onClick={() => onSelectOutline(node.id)}>{nodeIcon(node)}<span>{node.data.name}</span></button>)}</div>}
                </div>
              );
            })}
            {rootOutlineNodes.length > 0 && <div className="outline-root-label">未分组</div>}
            {rootOutlineNodes.map((node) => <button className={`outline-node ${selectedId === node.id ? 'selected' : ''}`} key={node.id} onClick={() => onSelectOutline(node.id)}>{nodeIcon(node)}<span>{node.data.name}</span></button>)}
            {!visibleOutlineGroups.length && !rootOutlineNodes.length && <div className="palette-empty"><ListTree size={20} /><span>{outlineQuery ? '没有匹配节点' : '画布还是空的'}</span><small>{outlineQuery ? '尝试其他关键词' : '从节点库添加内容后会显示在这里'}</small></div>}
          </section>
        )}
      </div>
      <div className="palette-footnote">{readOnly ? <><span />Agent 工作中：可搜索、查看和选择，暂不能添加</> : tab === 'outline' ? <><ListTree size={13} />组会显示为父文件夹</> : <><span />把节点、素材或本地文件拖进画布</>}</div>
    </aside>
  );
}

export default memo(NodePalette);
