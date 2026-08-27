import type { RunArtifactDto } from '@uvb/contracts';
import { Download, FileText, LoaderCircle } from 'lucide-react';
import { useState } from 'react';
import { requestAssetDownload } from '../lib/assets';
import type { ReferencePreview } from '../types';
import ImageLightboxPreview from './ImageLightboxPreview';
import NodeReferenceText from './NodeReferenceText';
import VideoPlayer from './VideoPlayer';

interface ArtifactPreviewListProps {
  artifacts: RunArtifactDto[];
  compact?: boolean;
  mentionNames?: Record<string, string> | undefined;
  mentionSources?: Record<string, ReferencePreview> | undefined;
}

export default function ArtifactPreviewList({ artifacts, compact = false, mentionNames, mentionSources }: ArtifactPreviewListProps) {
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const download = async (artifact: RunArtifactDto) => {
    if (!artifact.assetId) return;
    setDownloadingId(artifact.id); setError('');
    try { await requestAssetDownload(artifact.assetId, artifact.name); }
    catch (current) { setError(current instanceof Error ? current.message : '产物下载失败'); }
    finally { setDownloadingId(null); }
  };
  return <div className={`artifact-preview-list ${compact ? 'compact' : ''}`}>
    {artifacts.map((artifact) => <article className="artifact-preview" key={artifact.id}>
      {artifact.kind === 'IMAGE' && artifact.url ? <ImageLightboxPreview src={artifact.url} resourceKey={artifact.assetId ?? artifact.id} alt={artifact.name} preserveAspectRatio showStatus />
        : artifact.kind === 'VIDEO' && artifact.url ? <VideoPlayer src={artifact.url} mimeType={artifact.mimeType} resourceKey={artifact.assetId ?? artifact.id} title={artifact.name} compact={compact} />
          : artifact.kind === 'TEXT' ? <div className="artifact-text"><FileText size={15} /><NodeReferenceText value={artifact.textContent ?? ''} mentionNames={mentionNames} mentionSources={mentionSources} preformatted /></div>
            : <div className="artifact-file"><FileText size={18} /><span>{artifact.mimeType}</span></div>}
      <footer><span><strong title={artifact.name}>{artifact.name}</strong><small>{artifact.mimeType}</small></span>{artifact.assetId && <button type="button" className="artifact-download" disabled={downloadingId === artifact.id} onClick={() => void download(artifact)}>{downloadingId === artifact.id ? <LoaderCircle className="spin" size={13} /> : <Download size={13} />}下载</button>}</footer>
    </article>)}
    {error && <div className="form-error">{error}</div>}
  </div>;
}
