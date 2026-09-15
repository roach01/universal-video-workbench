import { useRef, useState } from 'react';
import Lightbox from 'yet-another-react-lightbox-lite';
import { refreshAssetAccessUrl } from '../lib/asset-url';
import ProgressiveImage from './ProgressiveImage';

interface ImageLightboxPreviewProps {
  src: string;
  resourceKey: string;
  alt: string;
  preserveAspectRatio?: boolean;
  showStatus?: boolean;
  expandable?: boolean;
}

export default function ImageLightboxPreview({ src, resourceKey, alt, preserveAspectRatio = false, showStatus = false, expandable = true }: ImageLightboxPreviewProps) {
  const [index, setIndex] = useState<number>();
  // Polling rotates signed URLs; keep the image the user opened until they close it.
  const [slide, setSlide] = useState({ key: resourceKey, src, alt });
  const refreshAttempted = useRef(false);
  const recoverSource = () => {
    if (refreshAttempted.current) return;
    refreshAttempted.current = true;
    void refreshAssetAccessUrl(slide.key).then(url => {
      setSlide(current => current === slide ? { ...current, src: url } : current);
    }).catch(() => { /* Keep the native image error if its URL cannot be refreshed. */ });
  };
  return (
    <>
      <span className="image-lightbox-preview" data-layout={preserveAspectRatio ? 'intrinsic' : undefined}>
        <ProgressiveImage src={src} resourceKey={resourceKey} alt={alt} preserveAspectRatio={preserveAspectRatio} showStatus={showStatus} />
        {expandable && <button type="button" className="image-lightbox-trigger nodrag nopan" aria-label={`查看大图：${alt}`} onPointerDown={(event) => event.stopPropagation()} onClick={(event) => { event.stopPropagation(); refreshAttempted.current = false; setSlide({ key: resourceKey, src, alt }); setIndex(0); }}>查看大图</button>}
      </span>
      <Lightbox
        slides={[slide]}
        index={index}
        setIndex={setIndex}
        slots={{ image: { className: 'image-lightbox-native', draggable: true, onError: recoverSource, onContextMenu: (event) => event.stopPropagation() } }}
      />
    </>
  );
}
