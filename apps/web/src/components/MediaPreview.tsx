import { Image, Volume2, Video } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { MediaAsset } from '../types';
import { refreshAssetAccessUrl } from '../lib/asset-url';
import ImageLightboxPreview from './ImageLightboxPreview';
import VideoPlayer from './VideoPlayer';

interface MediaPreviewProps {
  asset?: MediaAsset;
  compact?: boolean;
  hoverPreview?: boolean;
  preserveAspectRatio?: boolean;
  showLoading?: boolean;
  expandable?: boolean;
}

function AudioPreview({ asset }: { asset: MediaAsset }) {
  const [source, setSource] = useState(asset.url);
  const [failed, setFailed] = useState(false);
  const refreshed = useRef(false);
  const mounted = useRef(true);
  const latestSource = useRef(asset.url);
  useEffect(() => { latestSource.current = asset.url; }, [asset.url]);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const refresh = () => {
    if (latestSource.current && latestSource.current !== source) {
      setSource(latestSource.current);
      setFailed(false);
      return;
    }
    if (refreshed.current) { setFailed(true); return; }
    refreshed.current = true;
    void refreshAssetAccessUrl(asset.id).then((url) => {
      if (!mounted.current) return;
      if (url === source) { setFailed(true); return; }
      latestSource.current = url;
      setSource(url);
    }).catch(() => { if (mounted.current) setFailed(true); });
  };
  return <>
    <audio controls preload="metadata" src={source} aria-label={`${asset.name} 音频预览`} onError={refresh} onLoadedMetadata={() => setFailed(false)} />
    {failed && <span role="status">音频加载失败，请刷新后重试</span>}
  </>;
}

export default function MediaPreview({ asset, compact = false, hoverPreview = false, preserveAspectRatio = false, showLoading = false, expandable = false }: MediaPreviewProps) {
  if (!asset) return <div className="empty-preview">尚未选择素材</div>;
  if (asset.kind === 'audio') {
    return (
      <div className="media-preview sound">
        {asset.url ? <AudioPreview key={asset.id} asset={asset} /> : <div className="waveform" aria-label="声音波形">{[10, 22, 34, 25, 39, 26, 34, 21, 12].map((height, index) => <i key={index} style={{ height }} />)}</div>}
        {!compact && <div className="media-filename"><Volume2 size={13} /><span>{asset.name}</span></div>}
      </div>
    );
  }
  if (asset.kind === 'video') return <div className="media-preview video">{asset.url ? <VideoPlayer src={asset.url} mimeType={asset.mimeType} resourceKey={asset.id} title={asset.name} compact={compact} hoverPreview={hoverPreview} /> : <Video size={24} />}{!compact && <div className="media-filename"><Video size={13} /><span>{asset.name}</span></div>}</div>;
  return (
    <div className="media-preview image">
      {asset.url ? <ImageLightboxPreview src={asset.url} resourceKey={asset.id} alt={asset.name} preserveAspectRatio={preserveAspectRatio} showStatus={showLoading || !compact} expandable={expandable} /> : <div className="media-fallback" role="img" aria-label={`${asset.name} 图片预览`}><Image size={24} /><span>IMAGE</span></div>}
      {!compact && <div className="media-filename"><Image size={13} /><span>{asset.name}</span></div>}
    </div>
  );
}
