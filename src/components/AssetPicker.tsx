import { Check, Search, Upload, X } from 'lucide-react';
import { useMemo, useState, type ChangeEvent } from 'react';
import type { AssetKind, MediaAsset } from '../types';
import MediaPreview from './MediaPreview';

const formatBytes = (bytes: number) => bytes < 1024 ? `${bytes} B` : bytes < 1048576 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1048576).toFixed(1)} MB`;

interface AssetPickerProps {
  open: boolean;
  assets: MediaAsset[];
  initialIds: string[];
  onImport: (items: MediaAsset[]) => void;
  onCancel: () => void;
  onConfirm: (ids: string[]) => void;
}

const kindTabs: Array<[AssetKind, string]> = [['image', '图片'], ['sound', '声音']];

export default function AssetPicker({ open, assets, initialIds, onImport, onCancel, onConfirm }: AssetPickerProps) {
  const [kind, setKind] = useState<AssetKind>('image');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<Set<string>>(() => new Set(initialIds));
  const [previewId, setPreviewId] = useState<string | undefined>(initialIds[0]);
  const filtered = useMemo(() => assets.filter(asset => asset.kind === kind && asset.name.toLowerCase().includes(query.toLowerCase())), [assets, kind, query]);
  const preview = assets.find(asset => asset.id === previewId) || filtered[0];
  if (!open) return null;
  const toggle = (asset: MediaAsset) => { const next = new Set(selected); next.has(asset.id) ? next.delete(asset.id) : next.add(asset.id); setSelected(next); setPreviewId(asset.id); };
  const importFiles = (event: ChangeEvent<HTMLInputElement>) => {
    const additions = Array.from(event.target.files ?? []).map((file, index): MediaAsset => {
      const sound = file.type.startsWith('audio/') || /\.(mp3|wav|m4a|aac|flac|ogg)$/i.test(file.name);
      return { id: `asset-${Date.now()}-${index}`, kind: sound ? 'sound' : 'image', name: file.name, meta: `${sound ? '声音' : '图片'} · ${formatBytes(file.size)}` };
    });
    onImport(additions); setSelected(current => new Set([...current, ...additions.map(item => item.id)])); if (additions[0]) { setKind(additions[0].kind); setPreviewId(additions[0].id); }
  };
  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="asset-picker-title">
      <div className="modal wide"><header><div><h2 id="asset-picker-title">选择参考素材</h2><p>图片和声音可跨类型多选，节点会保留全部原始文件名。</p></div><button className="icon-button" onClick={onCancel} aria-label="关闭"><X size={16} /></button></header>
        <div className="asset-browser"><div><div className="segmented">{kindTabs.map(([id, label]) => <button key={id} className={kind === id ? 'active' : ''} onClick={() => setKind(id)}>{label}</button>)}</div><div className="asset-tools"><label className="search-field"><Search size={14} /><input value={query} onChange={event => setQuery(event.target.value)} placeholder="搜索文件名" /></label><label className="button secondary"><Upload size={14} />导入<input type="file" accept="image/*,audio/*" multiple hidden onChange={importFiles} /></label></div>
          <div className="asset-list">{filtered.map(asset => <button key={asset.id} className={`asset-row ${selected.has(asset.id) ? 'selected' : ''}`} onClick={() => toggle(asset)}><span className="node-glyph">{selected.has(asset.id) ? <Check size={14} /> : asset.kind === 'image' ? 'IMG' : 'SND'}</span><span><strong>{asset.name}</strong><small>{asset.meta}</small></span></button>)}</div>
          <div className="selection-summary">{selected.size ? `已选择 ${selected.size} 个：${[...selected].map(id => assets.find(asset => asset.id === id)?.name).filter(Boolean).join(' · ')}` : '尚未选择素材'}</div></div>
          <div className="asset-preview-pane"><MediaPreview asset={preview} /><div className="asset-meta"><strong>{preview?.name || '暂无预览'}</strong><span>{preview?.meta}</span></div></div></div>
        <footer><button className="button secondary" onClick={onCancel}>取消</button><button className="button primary" onClick={() => selected.size && onConfirm([...selected])}>使用所选素材</button></footer>
      </div>
    </div>
  );
}
