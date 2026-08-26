import { MediaPlayer, MediaProvider, type MediaPlayerInstance } from '@vidstack/react';
import { DefaultVideoLayout, defaultLayoutIcons } from '@vidstack/react/player/layouts/default';
import { useEffect, useRef, useState } from 'react';

interface VideoPlayerProps {
  src: string;
  title: string;
  compact?: boolean;
  resourceKey?: string;
}

export default function VideoPlayer({ src, title, compact = false, resourceKey }: VideoPlayerProps) {
  const player = useRef<MediaPlayerInstance>(null);
  const [displaySource, setDisplaySource] = useState(src);
  const activeResourceKey = useRef(resourceKey);
  const latestSource = useRef(src);
  useEffect(() => {
    latestSource.current = src;
    if (resourceKey !== undefined && resourceKey === activeResourceKey.current) return;
    activeResourceKey.current = resourceKey;
    setDisplaySource(src);
  }, [resourceKey, src]);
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
    <div className="video-player-shell nodrag nopan" data-compact={compact || undefined} data-resource-key={resourceKey} data-source={displaySource} onPointerEnter={playPreview} onPointerLeave={resetPreview} onPointerDown={(event) => event.stopPropagation()}>
      <MediaPlayer
        ref={player}
        className="video-player"
        title={title}
        src={displaySource}
        viewType="video"
        muted
        playsInline
        preload="metadata"
        onError={() => { if (latestSource.current !== displaySource) setDisplaySource(latestSource.current); }}
      >
        <MediaProvider />
        <DefaultVideoLayout icons={defaultLayoutIcons} />
      </MediaPlayer>
    </div>
  );
}
