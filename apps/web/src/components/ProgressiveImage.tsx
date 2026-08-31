import { Image, ImageOff } from 'lucide-react';
import { useEffect, useRef, useState, type ImgHTMLAttributes } from 'react';

type ImageState = 'loading' | 'loaded' | 'error';

interface ProgressiveImageProps extends ImgHTMLAttributes<HTMLImageElement> {
  resourceKey?: string;
  showStatus?: boolean;
  preserveAspectRatio?: boolean;
}

export default function ProgressiveImage({
  alt,
  className = '',
  loading = 'lazy',
  onError,
  onLoad,
  preserveAspectRatio = false,
  resourceKey,
  showStatus = false,
  src,
  style,
  ...props
}: ProgressiveImageProps) {
  const [state, setState] = useState<ImageState>('loading');
  const [aspectRatio, setAspectRatio] = useState('4 / 3');
  const [displaySource, setDisplaySource] = useState(src);
  const activeResourceKey = useRef(resourceKey);
  const latestSource = useRef(src);

  useEffect(() => {
    latestSource.current = src;
    if (resourceKey !== undefined && resourceKey === activeResourceKey.current) return;
    activeResourceKey.current = resourceKey;
    setDisplaySource(src);
    setState('loading');
    setAspectRatio('4 / 3');
  }, [resourceKey, src]);

  return (
    <span
      className={`progressive-image ${className}`}
      data-layout={preserveAspectRatio ? 'intrinsic' : undefined}
      data-state={state}
      aria-busy={state === 'loading'}
      style={preserveAspectRatio ? { aspectRatio } : undefined}
    >
      <span className="progressive-image-skeleton" aria-hidden="true" />
      <img
        {...props}
        src={displaySource}
        alt={alt}
        loading={loading}
        decoding="async"
        style={{ ...style, maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }}
        onLoad={(event) => {
          const { naturalHeight, naturalWidth } = event.currentTarget;
          if (preserveAspectRatio && naturalHeight > 0 && naturalWidth > 0) setAspectRatio(`${naturalWidth} / ${naturalHeight}`);
          setState('loaded');
          onLoad?.(event);
        }}
        onError={(event) => {
          if (latestSource.current && latestSource.current !== displaySource) {
            setDisplaySource(latestSource.current);
            setState('loading');
            return;
          }
          setState('error');
          onError?.(event);
        }}
      />
      {state === 'loading' && showStatus && <span className="progressive-image-status"><Image size={15} /><span>图片加载中</span></span>}
      {state === 'error' && <span className="progressive-image-error" role="status"><ImageOff size={showStatus ? 18 : 13} />{showStatus && <span>图片加载失败</span>}</span>}
    </span>
  );
}
