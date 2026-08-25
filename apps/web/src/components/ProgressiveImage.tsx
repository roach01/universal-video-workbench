import { Image, ImageOff } from 'lucide-react';
import { useEffect, useState, type ImgHTMLAttributes } from 'react';

type ImageState = 'loading' | 'loaded' | 'error';

interface ProgressiveImageProps extends ImgHTMLAttributes<HTMLImageElement> {
  showStatus?: boolean;
}

export default function ProgressiveImage({ alt, className = '', loading = 'lazy', showStatus = false, src, ...props }: ProgressiveImageProps) {
  const [state, setState] = useState<ImageState>('loading');

  useEffect(() => setState('loading'), [src]);

  return (
    <span className={`progressive-image ${className}`} data-state={state} aria-busy={state === 'loading'}>
      <span className="progressive-image-skeleton" aria-hidden="true" />
      <img
        {...props}
        src={src}
        alt={alt}
        loading={loading}
        decoding="async"
        onLoad={() => setState('loaded')}
        onError={() => setState('error')}
      />
      {state === 'loading' && showStatus && <span className="progressive-image-status"><Image size={15} /><span>图片加载中</span></span>}
      {state === 'error' && <span className="progressive-image-error" role="status"><ImageOff size={showStatus ? 18 : 13} />{showStatus && <span>图片加载失败</span>}</span>}
    </span>
  );
}
