import { Check, LoaderCircle, Search, Upload, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { assetKindForFile, formatBytes, type MediaUploadProgress, type MediaUploadProgressHandler } from '../lib/assets';
import type { AssetKind, MediaAsset } from '../types';
import MediaPreview from './MediaPreview';

interface AssetPickerProps {
  open: boolean;
  assets: MediaAsset[];
  initialIds: string[];
  onImport: (files: File[], onProgress?: MediaUploadProgressHandler) => Promise<MediaAsset[]>;
  onCancel: () => void;
  onConfirm: (id: string) => void;
  allowedKinds?: AssetKind[];
}

const kindTabs: Array<[AssetKind, string]> = [['image', '图片'], ['audio', '声音'], ['video', '视频']];

export default function AssetPicker({ open, assets, initialIds, onImport, onCancel, onConfirm, allowedKinds = ['image', 'audio', 'video'] }: AssetPickerProps) {
  const initialAsset = assets.find((asset) => asset.id === initialIds[0]);
  const lockedKind = initialAsset?.kind;
  const selectableKinds = lockedKind ? [lockedKind] : allowedKinds;
  const [kind, setKind] = useState<AssetKind>(() => lockedKind ?? selectableKinds[0] ?? 'image');
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | undefined>(initialIds[0]);
  const [previewId, setPreviewId] = useState<string | undefined>(initialIds[0]);
  const [importedAssets, setImportedAssets] = useState<MediaAsset[]>([]);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<MediaUploadProgress | null>(null);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState('');
  const availableAssets = useMemo(() => [...importedAssets, ...assets.filter((asset) => !importedAssets.some((uploaded) => uploaded.id === asset.id))], [assets, importedAssets]);
  const filtered = useMemo(() => availableAssets.filter(asset => asset.kind === kind && asset.name.toLowerCase().includes(query.toLowerCase())), [availableAssets, kind, query]);
  const preview = availableAssets.find(asset => asset.id === previewId) || filtered[0];
  const selectedAsset = availableAssets.find((asset) => asset.id === selectedId);
  if (!open) return null;
  const select = (asset: MediaAsset) => { setSelectedId(asset.id); setPreviewId(asset.id); };
  const importFiles = async (files: File[]) => {
    if (!files.length) return;
    const matching = files.filter((file) => {
      const fileKind = assetKindForFile(file);
      return fileKind && selectableKinds.includes(fileKind);
    });
    if (!matching.length) { setError('这些文件不属于当前允许的素材类型'); return; }
    setUploading(true);
    setUploadProgress(null);
    setError('');
    try {
      const uploaded = await onImport([matching[0]!], setUploadProgress);
      if (uploaded[0]) {
        setImportedAssets((current) => [uploaded[0]!, ...current.filter((asset) => asset.id !== uploaded[0]!.id)]);
        setSelectedId(uploaded[0].id);
        setPreviewId(uploaded[0].id);
        setKind(uploaded[0].kind);
      }
    } catch (current) {
      setError(current instanceof Error ? current.message : '素材导入失败');
    } finally { setUploading(false); }
  };
  const typeLabel = kindTabs.find(([id]) => id === (lockedKind ?? kind))?.[1] ?? '素材';
  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="asset-picker-title">
      <div className="modal wide"><header><div><h2 id="asset-picker-title">{lockedKind ? `替换${typeLabel}素材` : '选择素材'}</h2><p>{lockedKind ? `当前节点已锁定为${typeLabel}类型，只能替换为其他${typeLabel}。` : '每个素材节点只引用一个文件，选择后可随时替换。'}</p></div><button className="icon-button" onClick={onCancel} aria-label="关闭"><X size={16} /></button></header>
        <div className={`asset-browser ${dragging ? 'dragging' : ''}`} onDragEnter={(event) => { if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); setDragging(true); } }} onDragOver={(event) => { if (event.dataTransfer.types.includes('Files')) event.preventDefault(); }} onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false); }} onDrop={(event) => { event.preventDefault(); setDragging(false); void importFiles(Array.from(event.dataTransfer.files)); }}>
          {dragging && <div className="asset-picker-drop-hint"><Upload size={14} />松开导入该文件</div>}
          <div><div className="segmented">{kindTabs.filter(([id]) => selectableKinds.includes(id)).map(([id, label]) => <button key={id} className={kind === id ? 'active' : ''} onClick={() => setKind(id)}>{label}</button>)}</div><div className="asset-tools"><label className="search-field"><Search size={14} /><input value={query} onChange={event => setQuery(event.target.value)} placeholder="搜索文件名" /></label><label className="button secondary"><Upload size={14} />导入<input type="file" accept={selectableKinds.map(item => `${item}/*`).join(',')} hidden onChange={(event) => { const files = Array.from(event.target.files ?? []); void importFiles(files); event.target.value = ''; }} /></label></div>
          <div className="asset-list">{filtered.map(asset => <button key={asset.id} aria-pressed={selectedId === asset.id} className={`asset-row ${selectedId === asset.id ? 'selected' : ''}`} onClick={() => select(asset)}><span className="node-glyph">{selectedId === asset.id ? <Check size={14} /> : asset.kind === 'image' ? 'IMG' : asset.kind === 'audio' ? 'SND' : 'VID'}</span><span><strong>{asset.name}</strong><small>{asset.meta}</small></span></button>)}</div>
          <div className="selection-summary">{selectedAsset ? <><span>当前选择</span><strong>{selectedAsset.name}</strong></> : '尚未选择素材'}</div></div>
      <div className="asset-preview-pane">{preview ? <MediaPreview asset={preview} /> : <MediaPreview />}<div className="asset-meta"><strong>{preview?.name || '暂无预览'}</strong><span>{preview?.meta}</span></div></div></div>
        <footer>{error ? <span className="inline-error">{error}</span> : uploading && uploadProgress && <span className="picker-upload-progress"><LoaderCircle className="spin" size={14} />{uploadProgress.phase === 'verifying' ? '正在校验' : '正在上传'} {uploadProgress.percent}%<small>{formatBytes(uploadProgress.loaded)} / {formatBytes(uploadProgress.total)}</small></span>}<button className="button secondary" onClick={onCancel}>取消</button><button className="button primary" disabled={!selectedId || uploading} onClick={() => selectedId && onConfirm(selectedId)}>使用该素材</button></footer>
      </div>
    </div>
  );
}
