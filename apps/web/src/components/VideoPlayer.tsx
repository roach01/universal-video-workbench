import { MediaPlayer, MediaProvider, type VideoMimeType } from '@vidstack/react';
import { DefaultVideoLayout, defaultLayoutIcons } from '@vidstack/react/player/layouts/default';
import { RefreshCw } from 'lucide-react';
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { refreshAssetAccessUrl } from '../lib/asset-url';

interface VideoPlayerProps {
  src: string;
  title: string;
  compact?: boolean;
  hoverPreview?: boolean;
  mimeType?: string;
  resourceKey?: string;
}

type VideoLoadState = 'loading' | 'ready' | 'stalled' | 'error';
const SIGNED_URL_REFRESH_MARGIN_MS = 30_000;
const VIDEO_LOAD_TIMEOUT_MS = 10_000;

export function signedUrlExpiresAt(source: string): number | null {
  try {
    const params = new URL(source).searchParams;
    const dateValue = params.get('X-Amz-Date') ?? params.get('x-amz-date');
    const expiresValue = params.get('X-Amz-Expires') ?? params.get('x-amz-expires');
    const match = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(dateValue ?? '');
    const expiresSeconds = Number(expiresValue);
    if (!match || !Number.isFinite(expiresSeconds)) return null;
    const issuedAt = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), Number(match[4]), Number(match[5]), Number(match[6]));
    return issuedAt + expiresSeconds * 1000;
  } catch {
    return null;
  }
}

function shouldAdoptRefreshedSource(current: string, next: string, now = Date.now()): boolean {
  if (current === next) return false;
  const expiresAt = signedUrlExpiresAt(current);
  return expiresAt !== null && expiresAt <= now + SIGNED_URL_REFRESH_MARGIN_MS;
}

export default function VideoPlayer({ src, title, compact = false, hoverPreview = false, mimeType = 'video/mp4', resourceKey }: VideoPlayerProps) {
  const [displaySource, setDisplaySource] = useState(src);
  const [loadState, setLoadState] = useState<VideoLoadState>('loading');
  const [reloadVersion, setReloadVersion] = useState(0);
  const previewRef = useRef<HTMLVideoElement>(null);
  const activeResourceKey = useRef(resourceKey);
  const latestSource = useRef(src);
  const readySource = useRef<string | null>(null);
  const automaticRefreshAttempted = useRef(false);
  useEffect(() => {
    latestSource.current = src;
    const resourceChanged = resourceKey === undefined ? src !== displaySource : resourceKey !== activeResourceKey.current;
    if (!resourceChanged && !shouldAdoptRefreshedSource(displaySource, src)) return;
    activeResourceKey.current = resourceKey;
    readySource.current = null;
    automaticRefreshAttempted.current = false;
    setLoadState('loading');
    setDisplaySource(src);
  }, [displaySource, resourceKey, src]);

  useEffect(() => {
    readySource.current = null;
    setLoadState('loading');
    const timeout = window.setTimeout(() => {
      if (readySource.current === displaySource) return;
      if (latestSource.current !== displaySource) {
        setDisplaySource(latestSource.current);
        return;
      }
      recoverPersistentSource('stalled');
    }, VIDEO_LOAD_TIMEOUT_MS);
    return () => window.clearTimeout(timeout);
  }, [displaySource, reloadVersion]);

  const recoverPersistentSource = (fallbackState: Extract<VideoLoadState, 'stalled' | 'error'>) => {
    readySource.current = null;
    if (latestSource.current !== displaySource) {
      setLoadState('loading');
      setDisplaySource(latestSource.current);
      return;
    }
    if (resourceKey && !automaticRefreshAttempted.current) {
      automaticRefreshAttempted.current = true;
      void refreshAssetAccessUrl(resourceKey).then((url) => {
        latestSource.current = url;
        setLoadState('loading');
        setDisplaySource(url);
      }).catch(() => setLoadState(fallbackState));
      return;
    }
    setLoadState(fallbackState);
  };
  const playPreview = () => {
    if (!hoverPreview || !previewRef.current) return;
    void previewRef.current.play().catch(() => undefined);
  };
  const resetPreview = () => {
    if (!hoverPreview || !previewRef.current) return;
    previewRef.current.pause();
    try { previewRef.current.currentTime = 0; } catch { /* metadata may not be available yet */ }
  };
  return (
    <div className={`video-player-shell nopan ${hoverPreview ? '' : 'nodrag'}`} data-compact={compact || undefined} data-hover-preview={hoverPreview || undefined} data-fit="contain" data-resource-key={resourceKey} data-source={displaySource} data-load-state={loadState} onPointerEnter={playPreview} onPointerLeave={resetPreview} {...(hoverPreview ? {} : { onPointerDown: (event: ReactPointerEvent) => event.stopPropagation() })}>
      {hoverPreview ? <video
        key={`${displaySource}:${reloadVersion}`}
        ref={previewRef}
        className="video-player"
        src={displaySource}
        aria-label={title}
        muted
        loop
        playsInline
        preload="auto"
        disablePictureInPicture
        disableRemotePlayback
        onCanPlay={() => { readySource.current = displaySource; setLoadState('ready'); }}
        onStalled={() => recoverPersistentSource('stalled')}
        onError={() => recoverPersistentSource('error')}
      /> : <MediaPlayer
        key={`${displaySource}:${reloadVersion}`}
        className="video-player"
        title={title}
        src={{ src: displaySource, type: mimeType as VideoMimeType }}
        viewType="video"
        muted
        playsInline
        preload="auto"
        onCanPlay={() => { readySource.current = displaySource; setLoadState('ready'); }}
        onStalled={() => recoverPersistentSource('stalled')}
        onError={() => recoverPersistentSource('error')}
      >
        <MediaProvider />
        <DefaultVideoLayout icons={defaultLayoutIcons} />
      </MediaPlayer>}
      {!hoverPreview && (loadState === 'stalled' || loadState === 'error') && <div className="video-player-recovery" role="alert"><strong>{loadState === 'error' ? '视频加载失败' : '视频加载超时'}</strong><button type="button" onClick={() => { automaticRefreshAttempted.current = false; setLoadState('loading'); setReloadVersion((value) => value + 1); }}><RefreshCw size={13} />重新加载</button></div>}
    </div>
  );
}
