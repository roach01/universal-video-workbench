import { useState } from 'react';
import Lightbox from 'yet-another-react-lightbox-lite';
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
  return (
    <>
      <span className="image-lightbox-preview" data-layout={preserveAspectRatio ? 'intrinsic' : undefined}>
        <ProgressiveImage src={src} resourceKey={resourceKey} alt={alt} preserveAspectRatio={preserveAspectRatio} showStatus={showStatus} />
        {expandable && <button type="button" className="image-lightbox-trigger nodrag nopan" aria-label={`查看大图：${alt}`} onPointerDown={(event) => event.stopPropagation()} onClick={(event) => { event.stopPropagation(); setIndex(0); }}>查看大图</button>}
      </span>
      <Lightbox
        slides={[{ src, alt }]}
        index={index}
        setIndex={setIndex}
        slots={{ image: { className: 'image-lightbox-native', draggable: true, onContextMenu: (event) => event.stopPropagation() } }}
      />
    </>
  );
}
