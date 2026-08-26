import { MediaPlayer, MediaProvider, type MediaPlayerInstance } from '@vidstack/react';
import { DefaultVideoLayout, defaultLayoutIcons } from '@vidstack/react/player/layouts/default';
import { useRef } from 'react';

interface VideoPlayerProps {
  src: string;
  title: string;
  compact?: boolean;
}

export default function VideoPlayer({ src, title, compact = false }: VideoPlayerProps) {
  const player = useRef<MediaPlayerInstance>(null);
  const playPreview = () => {
    const current = player.current;
    if (!current) return;
    current.muted = true;
    void current.play().catch(() => undefined);
  };
  const resetPreview = () => {
    const current = player.current;
    if (!current) return;
    void current.pause().catch(() => undefined);
    current.currentTime = 0;
  };
  return (
    <div className="video-player-shell nodrag nopan" data-compact={compact || undefined} onPointerEnter={playPreview} onPointerLeave={resetPreview} onPointerDown={(event) => event.stopPropagation()}>
      <MediaPlayer ref={player} className="video-player" title={title} src={src} viewType="video" muted playsInline preload="metadata">
        <MediaProvider />
        <DefaultVideoLayout icons={defaultLayoutIcons} />
      </MediaPlayer>
    </div>
  );
}
