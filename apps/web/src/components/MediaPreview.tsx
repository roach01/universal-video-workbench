import { Image, Volume2, Video } from 'lucide-react';
import type { MediaAsset } from '../types';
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

export default function MediaPreview({ asset, compact = false, hoverPreview = false, preserveAspectRatio = false, showLoading = false, expandable = false }: MediaPreviewProps) {
  if (!asset) return <div className="empty-preview">尚未选择素材</div>;
  if (asset.kind === 'audio') {
    return (
      <div className="media-preview sound">
        {asset.url ? <audio controls preload="metadata" src={asset.url} aria-label={`${asset.name} 音频预览`} /> : <div className="waveform" aria-label="声音波形">{[10, 22, 34, 25, 39, 26, 34, 21, 12].map((height, index) => <i key={index} style={{ height }} />)}</div>}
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
