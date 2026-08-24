import { Image, Pause, Play, Volume2 } from 'lucide-react';
import { useState } from 'react';
import type { MediaAsset } from '../types';

interface MediaPreviewProps {
  asset?: MediaAsset;
  compact?: boolean;
}

export default function MediaPreview({ asset, compact = false }: MediaPreviewProps) {
  const [playing, setPlaying] = useState(false);
  if (!asset) return <div className="empty-preview">尚未选择素材</div>;
  if (asset.kind === 'sound') {
    return (
      <div className={`media-preview sound ${playing ? 'playing' : ''}`}>
        <button className="icon-button" onClick={() => setPlaying(!playing)} aria-label={playing ? '暂停声音预览' : '播放声音预览'}>
          {playing ? <Pause size={15} /> : <Play size={15} />}
        </button>
        <div className="waveform" aria-label="声音波形">{[10, 22, 34, 25, 39, 26, 34, 21, 12].map((height, index) => <i key={index} style={{ height }} />)}</div>
        {!compact && <div className="media-filename"><Volume2 size={13} /><span>{asset.name}</span></div>}
      </div>
    );
  }
  return (
    <div className="media-preview image">
      <svg viewBox="0 0 260 116" role="img" aria-label={`${asset.name} 图片预览`}>
        <path d="M0 94L48 49l39 32 42-58 44 52 28-27 59 50v18H0z" fill="var(--border)" />
        <circle cx="202" cy="27" r="13" fill="var(--surface)" />
        <path d="M103 104c8-29 14-42 28-42s21 14 30 42" fill="var(--muted)" />
      </svg>
      {!compact && <div className="media-filename"><Image size={13} /><span>{asset.name}</span></div>}
    </div>
  );
}
