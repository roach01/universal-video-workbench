import type { AssetFolderDto } from '@uvb/contracts';
import { Check, ChevronRight, Folder, FolderOpen, Inbox, LoaderCircle, Search, Upload, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { assetKindForFile, formatBytes, type MediaUploadProgress, type MediaUploadProgressHandler } from '../lib/assets';
import type { AssetKind, MediaAsset } from '../types';
import MediaPreview from './MediaPreview';

interface AssetPickerProps {
  open: boolean;
  assets: MediaAsset[];
  folders?: AssetFolderDto[];
  initialIds: string[];
  onImport: (files: File[], onProgress?: MediaUploadProgressHandler, folderId?: string) => Promise<MediaAsset[]>;
  onCancel: () => void;
  onConfirm: (id: string) => void;
  allowedKinds?: AssetKind[];
}

const kindTabs: Array<[AssetKind, string]> = [['image', '图片'], ['audio', '声音'], ['video', '视频']];
const kindLabel = (kind: AssetKind) => kindTabs.find(([id]) => id === kind)?.[1] ?? '素材';

export default function AssetPicker({ open, assets, folders = [], initialIds, onImport, onCancel, onConfirm, allowedKinds = ['image', 'audio', 'video'] }: AssetPickerProps) {
  const initialAsset = assets.find((asset) => asset.id === initialIds[0]);
  const lockedKind = initialAsset?.kind;
  const selectableKinds = lockedKind ? [lockedKind] : allowedKinds;
  const initialKind = lockedKind ?? selectableKinds[0] ?? 'image';
  const [kind, setKind] = useState<AssetKind>(initialKind);
  const [folderId, setFolderId] = useState<string>(() => initialAsset?.folderId ?? (initialAsset ? 'unfiled' : 'all'));
  const [expandedKinds, setExpandedKinds] = useState<AssetKind[]>([initialKind]);
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | undefined>(initialIds[0]);
  const [previewId, setPreviewId] = useState<string | undefined>(initialIds[0]);
  const [importedAssets, setImportedAssets] = useState<MediaAsset[]>([]);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<MediaUploadProgress | null>(null);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState('');

  const availableAssets = useMemo(
    () => [...importedAssets, ...assets.filter((asset) => asset.sourceType === 'UPLOAD' && !importedAssets.some((uploaded) => uploaded.id === asset.id))],
    [assets, importedAssets],
  );
  const folderById = useMemo(() => new Map(folders.map((folder) => [folder.id, folder])), [folders]);
  const filtered = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    return availableAssets.filter((asset) => asset.kind === kind
      && (folderId === 'all' || (folderId === 'unfiled' ? asset.folderId === null : asset.folderId === folderId))
      && (!normalizedQuery || asset.name.toLowerCase().includes(normalizedQuery)));
  }, [availableAssets, folderId, kind, query]);
  const preview = filtered.find((asset) => asset.id === previewId) ?? filtered[0];
  const selectedAsset = availableAssets.find((asset) => asset.id === selectedId);
  const currentFolderName = folderId === 'all'
    ? `全部${kindLabel(kind)}`
    : folderId === 'unfiled'
      ? `未归档${kindLabel(kind)}`
      : folderById.get(folderId)?.name ?? '当前文件夹';

  if (!open) return null;

  const select = (asset: MediaAsset) => {
    setSelectedId(asset.id);
    setPreviewId(asset.id);
  };
  const selectKind = (nextKind: AssetKind) => {
    setKind(nextKind);
    setFolderId('all');
    setExpandedKinds((current) => current.includes(nextKind) ? current : [...current, nextKind]);
  };
  const selectFolder = (nextKind: AssetKind, nextFolderId: string) => {
    setKind(nextKind);
    setFolderId(nextFolderId);
  };
  const toggleKind = (nextKind: AssetKind) => {
    setExpandedKinds((current) => current.includes(nextKind)
      ? current.filter((item) => item !== nextKind)
      : [...current, nextKind]);
  };
  const importFiles = async (files: File[]) => {
    if (!files.length) return;
    const matching = files.filter((file) => {
      const fileKind = assetKindForFile(file);
      return fileKind && selectableKinds.includes(fileKind);
    });
    if (!matching.length) {
      setError('这些文件不属于当前允许的素材类型');
      return;
    }
    setUploading(true);
    setUploadProgress(null);
    setError('');
    try {
      const targetFolderId = folderId !== 'all' && folderId !== 'unfiled' && matching[0] && assetKindForFile(matching[0]) === kind
        ? folderId
        : undefined;
      const uploaded = await onImport([matching[0]!], setUploadProgress, targetFolderId);
      if (uploaded[0]) {
        setImportedAssets((current) => [uploaded[0]!, ...current.filter((asset) => asset.id !== uploaded[0]!.id)]);
        setSelectedId(uploaded[0].id);
        setPreviewId(uploaded[0].id);
        setKind(uploaded[0].kind);
        setFolderId(uploaded[0].folderId ?? 'unfiled');
        setExpandedKinds((current) => current.includes(uploaded[0]!.kind) ? current : [...current, uploaded[0]!.kind]);
        setQuery('');
      }
    } catch (current) {
      setError(current instanceof Error ? current.message : '素材导入失败');
    } finally {
      setUploading(false);
    }
  };
  const typeLabel = kindLabel(lockedKind ?? kind);

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="asset-picker-title">
      <div className="modal wide asset-picker-modal">
        <header>
          <div>
            <h2 id="asset-picker-title">{lockedKind ? `替换${typeLabel}素材` : '选择素材'}</h2>
            <p>{lockedKind ? `选择已上传的${typeLabel}替换当前素材。` : '从用户上传的素材中选择一个文件。生成产物可通过画布节点继续引用。'}</p>
          </div>
          <button className="icon-button" onClick={onCancel} aria-label="关闭"><X size={16} /></button>
        </header>

        <div
          className={`asset-browser ${dragging ? 'dragging' : ''}`}
          onDragEnter={(event) => {
            if (event.dataTransfer.types.includes('Files')) {
              event.preventDefault();
              setDragging(true);
            }
          }}
          onDragOver={(event) => { if (event.dataTransfer.types.includes('Files')) event.preventDefault(); }}
          onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false); }}
          onDrop={(event) => {
            event.preventDefault();
            setDragging(false);
            void importFiles(Array.from(event.dataTransfer.files));
          }}
        >
          {dragging && <div className="asset-picker-drop-hint"><Upload size={14} />松开导入到当前目录</div>}

          <aside className="asset-picker-sidebar">
            <div className="asset-picker-section-label"><span>素材目录</span><small>{availableAssets.filter((asset) => selectableKinds.includes(asset.kind)).length}</small></div>
            <div className="asset-folder-tree" role="tree" aria-label="素材文件夹">
              <div className="asset-tree-root"><FolderOpen size={16} /><strong>素材库</strong></div>
              {kindTabs.filter(([id]) => selectableKinds.includes(id)).map(([id, label]) => {
                const expanded = expandedKinds.includes(id);
                const kindAssets = availableAssets.filter((asset) => asset.kind === id);
                const kindFolders = folders.filter((folder) => folder.kind === id);
                return (
                  <div className="asset-tree-branch" role="treeitem" aria-label={`${label}目录`} aria-expanded={expanded} key={id}>
                    <div className="asset-tree-branch-row">
                      <button className="asset-tree-toggle" aria-label={`${expanded ? '收起' : '展开'}${label}文件夹`} onClick={() => toggleKind(id)}><ChevronRight size={14} /></button>
                      <button className={`asset-tree-kind ${kind === id && folderId === 'all' ? 'active' : ''}`} aria-label={label} onClick={() => selectKind(id)}>
                        {expanded ? <FolderOpen size={15} /> : <Folder size={15} />}
                        <span>{label}</span>
                        <small aria-hidden="true">{kindAssets.length}</small>
                      </button>
                    </div>
                    {expanded && (
                      <div className="asset-tree-group" role="group">
                        {kindFolders.map((folder) => {
                          const count = kindAssets.filter((asset) => asset.folderId === folder.id).length;
                          return (
                            <button
                              className={`asset-tree-folder ${kind === id && folderId === folder.id ? 'active' : ''}`}
                              role="treeitem"
                              aria-selected={kind === id && folderId === folder.id}
                              aria-label={`文件夹 ${folder.name}`}
                              onClick={() => selectFolder(id, folder.id)}
                              key={folder.id}
                            >
                              <Folder size={14} /><span>{folder.name}</span><small aria-hidden="true">{count}</small>
                            </button>
                          );
                        })}
                        <button
                          className={`asset-tree-folder ${kind === id && folderId === 'unfiled' ? 'active' : ''}`}
                          role="treeitem"
                          aria-selected={kind === id && folderId === 'unfiled'}
                          aria-label={`未归档${label}`}
                          onClick={() => selectFolder(id, 'unfiled')}
                        >
                          <Inbox size={14} /><span>未归档</span><small aria-hidden="true">{kindAssets.filter((asset) => asset.folderId === null).length}</small>
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </aside>

          <section className="asset-picker-files">
            <div className="asset-picker-folder-heading">
              <span><small>当前位置</small><strong>{currentFolderName}</strong></span>
              <code>{filtered.length} 项</code>
            </div>
            <div className="asset-tools">
              <label className="search-field"><Search size={14} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索当前文件夹" /></label>
              <label className="button secondary"><Upload size={14} />导入<input type="file" accept={selectableKinds.map((item) => `${item}/*`).join(',')} hidden onChange={(event) => { const files = Array.from(event.target.files ?? []); void importFiles(files); event.target.value = ''; }} /></label>
            </div>
            <div className="asset-list">
              {filtered.map((asset) => {
                const folderName = asset.folderId ? folderById.get(asset.folderId)?.name : '未归档';
                return (
                  <button key={asset.id} aria-pressed={selectedId === asset.id} className={`asset-row ${selectedId === asset.id ? 'selected' : ''}`} onClick={() => select(asset)}>
                    <span className="node-glyph">{selectedId === asset.id ? <Check size={14} /> : asset.kind === 'image' ? 'IMG' : asset.kind === 'audio' ? 'SND' : 'VID'}</span>
                    <span><strong>{asset.name}</strong><small>{folderId === 'all' && folderName ? `${folderName} · ${asset.meta}` : asset.meta}</small></span>
                  </button>
                );
              })}
              {!filtered.length && <div className="asset-picker-empty"><Search size={18} /><span>{query.trim() ? '当前文件夹没有匹配的素材' : '当前文件夹还没有素材'}</span></div>}
            </div>
            <div className="selection-summary">{selectedAsset ? <><span>当前选择</span><strong>{selectedAsset.name}</strong></> : '尚未选择素材'}</div>
          </section>

          <div className="asset-preview-pane">
            {preview ? <MediaPreview asset={preview} preserveAspectRatio /> : <MediaPreview />}
            <div className="asset-meta"><strong>{preview?.name || '暂无预览'}</strong><span>{preview?.meta}</span></div>
          </div>
        </div>

        <footer>
          {error
            ? <span className="inline-error">{error}</span>
            : uploading && uploadProgress && <span className="picker-upload-progress"><LoaderCircle className="spin" size={14} />{uploadProgress.phase === 'verifying' ? '正在校验' : '正在上传'} {uploadProgress.percent}%<small>{formatBytes(uploadProgress.loaded)} / {formatBytes(uploadProgress.total)}</small></span>}
          <button className="button secondary" onClick={onCancel}>取消</button>
          <button className="button primary" disabled={!selectedAsset || uploading} onClick={() => selectedAsset && onConfirm(selectedAsset.id)}>使用该素材</button>
        </footer>
      </div>
    </div>
  );
}
