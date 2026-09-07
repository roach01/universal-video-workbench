import type { AssetDto } from '@uvb/contracts';
import { FileQuestion, Film, ImageIcon, Music } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { apiJson } from '../lib/api';
import './asset-references.css';

const emptyAssets: AssetDto[] = [];

/** Only explicit asset reference fields count; artifact IDs and stable keys do not. */
export function collectReferencedAssetIds(value: unknown): string[] {
  const found = new Set<string>();
  const visit = (item: unknown, depth: number) => {
    if (!item || typeof item !== 'object' || depth > 16) return;
    if (Array.isArray(item)) { item.forEach(child => visit(child, depth + 1)); return; }
    const record = item as Record<string, unknown>;
    for (const [key, child] of Object.entries(record)) {
      if ((key === 'assetId' || key.endsWith('AssetId')) && typeof child === 'string' && child.trim()) found.add(child.trim());
      else if (['assetIds', 'availableAssetIds', 'selectedAssetIds', 'mediaAssetIds', 'referenceAssetIds'].includes(key) && Array.isArray(child)) {
        child.forEach(id => { if (typeof id === 'string' && id.trim()) found.add(id.trim()); });
      } else visit(child, depth + 1);
    }
    // assets.search and canvas inspection return the named media DTO form.
    if (typeof record.id === 'string' && typeof record.kind === 'string' && ['image', 'audio', 'video'].includes(record.kind.toLowerCase())
      && typeof record.mimeType === 'string' && record.mimeType.startsWith(`${record.kind.toLowerCase()}/`) && record.id.trim()) found.add(record.id.trim());
    if (['ASSET', 'USER_ASSET', 'PROJECT_ASSET'].includes(String(record.sourceKind)) && typeof record.sourceId === 'string' && record.sourceId.trim()) found.add(record.sourceId.trim());
  };
  visit(value, 0);
  return [...found];
}

export function useAssetReferences(assetIds: string[]) {
  const key = JSON.stringify([...new Set(assetIds)].sort());
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{ key: string; items: AssetDto[]; loading: boolean; error: string }>({ key: '', items: [], loading: false, error: '' });
  useEffect(() => {
    const ids = JSON.parse(key) as string[];
    if (!ids.length) return;
    const controller = new AbortController();
    setState({ key, items: [], loading: true, error: '' });
    const chunks = Array.from({ length: Math.ceil(ids.length / 100) }, (_, index) => ids.slice(index * 100, (index + 1) * 100));
    void Promise.allSettled(chunks.map(batch => apiJson<{ items: AssetDto[] }>('assets/resolve', {
      method: 'post', json: { assetIds: batch }, signal: controller.signal,
    }))).then(results => {
      if (controller.signal.aborted) return;
      setState({
        key, loading: false,
        items: results.flatMap(result => result.status === 'fulfilled' ? result.value.items : []),
        error: results.some(result => result.status === 'rejected') ? '部分素材信息暂时无法加载' : '',
      });
    });
    return () => controller.abort();
  }, [key, attempt]);
  return {
    items: state.key === key ? state.items : emptyAssets,
    loading: key !== '[]' && (state.key !== key || state.loading),
    error: state.key === key ? state.error : '',
    retry: () => setAttempt(value => value + 1),
  };
}

export default function AssetReferenceList({ assetIds, assets, labels = {}, loading = false }: {
  assetIds: string[];
  /** A parent can resolve the entire document once and supply results to every row. */
  assets?: AssetDto[];
  labels?: Record<string, string>;
  loading?: boolean;
}) {
  const resolved = useAssetReferences(assets === undefined ? assetIds : []);
  const byId = useMemo(() => new Map((assets ?? resolved.items).map(asset => [asset.id, asset])), [assets, resolved.items]);
  const pending = loading || resolved.loading;
  const ids = [...new Set(assetIds)];
  if (!ids.length) return null;
  return <div className="asset-reference-list" aria-label="引用素材">
    {resolved.error && <p role="alert">{resolved.error} <button type="button" onClick={resolved.retry}>重试</button></p>}
    {ids.map((id, index) => {
      const asset = byId.get(id);
      const name = asset?.originalName || labels[id] || `引用素材 ${index + 1}`;
      const Icon = asset?.kind === 'image' ? ImageIcon : asset?.kind === 'audio' ? Music : asset?.kind === 'video' ? Film : FileQuestion;
      return <details className="asset-reference-item" key={id}>
        <summary>
          {asset?.kind === 'image' && asset.accessUrl ? <img src={asset.accessUrl} alt="" loading="lazy" /> : <Icon size={16} aria-hidden="true" />}
          <span><strong>{name}</strong><small>{asset ? `${asset.sourceType === 'UPLOAD' ? '用户上传' : '生成产物'} · ${asset.kind === 'image' ? '图片' : asset.kind === 'audio' ? '音频' : '视频'}` : pending ? '正在读取素材信息…' : '素材不可用或已删除'}</small></span>
        </summary>
        <div className="asset-reference-preview">
          {asset?.accessUrl && (asset.kind === 'image' ? <img src={asset.accessUrl} alt={name} loading="lazy" /> : asset.kind === 'audio' ? <audio controls preload="none" src={asset.accessUrl} aria-label={name} /> : <video controls playsInline preload="none" src={asset.accessUrl} aria-label={name} />)}
          {asset && !asset.accessUrl && <p>素材信息已保留，预览暂不可用。</p>}
          <details className="asset-reference-technical"><summary>技术标识</summary><code>{id}</code></details>
        </div>
      </details>;
    })}
  </div>;
}
