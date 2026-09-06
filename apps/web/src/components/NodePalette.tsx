import type { AssetFolderDto } from '@uvb/contracts';
import { Box, ChevronRight, Film, Folder, FolderOpen, GripVertical, Image as ImageIcon, Inbox, ListTree, Music2, Search, Shapes, Sparkles, Type, Workflow } from 'lucide-react';
import { memo, useMemo, useState, type ReactNode } from 'react';
import { paletteItems } from '../data';
import type { AssetKind, MediaAsset, PaletteItem, WorkflowGroupNode, WorkflowNode } from '../types';
import ProgressiveImage from './ProgressiveImage';

export const NODE_DRAG_TYPE = 'application/x-uvb-node';
export const ASSET_DRAG_TYPE = 'application/x-uvb-asset';

interface NodePaletteProps {
  header?: ReactNode;
  readOnly?: boolean;
  onAdd: (item: PaletteItem) => void;
  onAddAsset: (asset: MediaAsset) => void;
  assets: MediaAsset[];
  folders?: AssetFolderDto[];
  outlineNodes: WorkflowNode[];
  outlineGroups: WorkflowGroupNode[];
  selectedId: string | null;
  onSelectOutline: (id: string) => void;
}

const assetKindFolders: Array<[AssetKind, string]> = [['image', '图片'], ['audio', '声音'], ['video', '视频']];

function NodePalette({ header, readOnly = false, onAdd, onAddAsset, assets, folders = [], outlineNodes, outlineGroups, selectedId, onSelectOutline }: NodePaletteProps) {
  const [query, setQuery] = useState('');
  const [tab, setTab] = useState<'nodes' | 'assets' | 'outline'>('nodes');
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set());
  const [expandedAssetKinds, setExpandedAssetKinds] = useState<Set<AssetKind>>(new Set(['image', 'audio', 'video']));
  const [expandedAssetFolders, setExpandedAssetFolders] = useState<Set<string>>(new Set());
  const groups = useMemo(() => {
    const result: Record<string, PaletteItem[]> = {};
    paletteItems
      .filter((item) => `${item.name}${item.kind}`.toLowerCase().includes(query.toLowerCase()))
      .forEach((item) => (result[item.group ?? '其他'] ||= []).push(item));
    return result;
  }, [query]);
  const assetQuery = query.trim().toLowerCase();
  const uploadedAssets = useMemo(() => assets.filter(asset => asset.sourceType === 'UPLOAD'), [assets]);
  const matchingAssets = useMemo(() => uploadedAssets.filter((asset) => !assetQuery || asset.name.toLowerCase().includes(assetQuery)), [assetQuery, uploadedAssets]);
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
  const toggleAssetKind = (kind: AssetKind) => setExpandedAssetKinds((current) => {
    const next = new Set(current);
    if (next.has(kind)) next.delete(kind); else next.add(kind);
    return next;
  });
  const toggleAssetFolder = (id: string) => setExpandedAssetFolders((current) => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const assetLeaf = (asset: MediaAsset) => (
    <button
      key={asset.id}
      className="palette-tree-asset"
      role="treeitem"
      disabled={readOnly}
      draggable={!readOnly}
      onDragStart={(event) => { event.dataTransfer.setData(ASSET_DRAG_TYPE, JSON.stringify(asset)); event.dataTransfer.effectAllowed = 'copy'; }}
      onClick={() => onAddAsset(asset)}
    >
      <span className="palette-tree-asset-icon">
        {asset.kind === 'image' && asset.url
          ? <ProgressiveImage className="palette-tree-asset-preview" src={asset.url} resourceKey={asset.id} alt={`${asset.name} 缩略图`} style={{ objectFit: 'cover' }} />
          : assetIcon(asset)}
      </span>
      <span><strong>{asset.name}</strong><small>{asset.sourceType === 'UPLOAD' ? '用户上传' : '生成产物'}</small></span>
      <GripVertical size={13} />
    </button>
  );

  return (
    <aside className="node-palette" data-od-id="node-library">
      {header ?? <div className="panel-title">
        <div><span className="eyebrow">{tab === 'outline' ? 'OUTLINE' : 'LIBRARY'}</span><strong>{tab === 'outline' ? '画布结构' : '添加到画布'}</strong></div>
        {tab !== 'outline' && <span className="drag-label"><GripVertical size={13} />{readOnly ? '查看模式' : '拖放'}</span>}
      </div>}
      <div className="palette-tabs three">
        <button className={tab === 'nodes' ? 'active' : ''} onClick={() => switchTab('nodes')}><Shapes size={15} />节点</button>
        <button className={tab === 'assets' ? 'active' : ''} aria-label="素材" onClick={() => switchTab('assets')}><Box size={15} />素材<span>{uploadedAssets.length}</span></button>
        <button className={tab === 'outline' ? 'active' : ''} onClick={() => switchTab('outline')}><ListTree size={15} />大纲<span>{outlineNodes.length}</span></button>
      </div>
      <label className="search-field"><Search size={15} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={tab === 'nodes' ? '搜索节点或 Skill' : tab === 'assets' ? '搜索用户上传素材' : '搜索画布节点'} /></label>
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
        {tab === 'assets' && <section className="palette-group palette-asset-directory">
            <h3>用户上传素材</h3>
            <div className="asset-folder-tree" role="tree" aria-label="画布素材文件夹">
              <div className="palette-asset-tree-root" role="treeitem"><FolderOpen size={15} /><span>素材库</span><small>{uploadedAssets.length}</small></div>
              {assetKindFolders.map(([id, label]) => {
                const expanded = assetQuery ? true : expandedAssetKinds.has(id);
                const allKindAssets = uploadedAssets.filter((asset) => asset.kind === id);
                const kindAssets = matchingAssets.filter((asset) => asset.kind === id);
                const kindFolders = folders.filter((folder) => folder.kind === id);
                const knownFolderIds = new Set(kindFolders.map((folder) => folder.id));
                if (assetQuery && !kindAssets.length) return null;
                return <div className="asset-tree-branch" role="treeitem" aria-label={`${label}目录`} aria-expanded={expanded} key={id}>
                  <div className="asset-tree-branch-row">
                    <button className="asset-tree-toggle" aria-label={`${expanded ? '收起' : '展开'}${label}文件夹`} onClick={() => toggleAssetKind(id)}><ChevronRight size={14} /></button>
                    <button className="asset-tree-kind" aria-label={label} onClick={() => toggleAssetKind(id)}>{expanded ? <FolderOpen size={15} /> : <Folder size={15} />}<span>{label}</span><small>{allKindAssets.length}</small></button>
                  </div>
                  {expanded && <div className="asset-tree-group" role="group">
                    {kindFolders.map((folder) => {
                      const folderAssets = kindAssets.filter((asset) => asset.folderId === folder.id);
                      const allFolderAssets = allKindAssets.filter((asset) => asset.folderId === folder.id);
                      const folderExpanded = assetQuery ? true : expandedAssetFolders.has(folder.id);
                      if (assetQuery && !folderAssets.length) return null;
                      return <div className="palette-tree-folder-branch" key={folder.id}>
                        <button className="palette-tree-folder" role="treeitem" aria-expanded={folderExpanded} aria-label={`文件夹 ${folder.name}`} onClick={() => toggleAssetFolder(folder.id)}><ChevronRight size={13} /><Folder size={14} /><span>{folder.name}</span><small>{allFolderAssets.length}</small></button>
                        {folderExpanded && <div className="palette-tree-files" role="group">{folderAssets.map(assetLeaf)}</div>}
                      </div>;
                    })}
                    {(() => {
                      const unfiledKey = `unfiled:${id}`;
                      const unfiledAssets = kindAssets.filter((asset) => asset.folderId === null || !knownFolderIds.has(asset.folderId));
                      const allUnfiledAssets = allKindAssets.filter((asset) => asset.folderId === null || !knownFolderIds.has(asset.folderId));
                      const folderExpanded = assetQuery ? true : expandedAssetFolders.has(unfiledKey);
                      if (assetQuery && !unfiledAssets.length) return null;
                      return <div className="palette-tree-folder-branch" key={unfiledKey}>
                        <button className="palette-tree-folder" role="treeitem" aria-expanded={folderExpanded} aria-label={`未归档${label}`} onClick={() => toggleAssetFolder(unfiledKey)}><ChevronRight size={13} /><Inbox size={14} /><span>未归档</span><small>{allUnfiledAssets.length}</small></button>
                        {folderExpanded && <div className="palette-tree-files" role="group">{unfiledAssets.map(assetLeaf)}</div>}
                      </div>;
                    })()}
                  </div>}
                </div>;
              })}
            </div>
            {!matchingAssets.length && <div className="palette-empty"><Box size={20} /><span>暂无匹配素材</span><small>可尝试其他关键词或直接拖入本地文件</small></div>}
          </section>}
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
