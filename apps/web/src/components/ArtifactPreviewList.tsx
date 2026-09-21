import { comfyUiVideoAssetMetadataSchema, selectCoverArtifact, type RunArtifactDto } from '@uvb/contracts';
import { ChevronLeft, ChevronRight, Download, FileText, Image as ImageIcon, LoaderCircle, WandSparkles } from 'lucide-react';
import { useEffect, useState } from 'react';
import { requestAssetDownload } from '../lib/assets';
import type { ReferencePreview } from '../types';
import ImageLightboxPreview from './ImageLightboxPreview';
import NodeReferenceText from './NodeReferenceText';
import VideoPlayer from './VideoPlayer';

interface ArtifactPreviewListProps {
  artifacts: RunArtifactDto[];
  compact?: boolean;
  mode?: 'list' | 'carousel';
  mentionNames?: Record<string, string> | undefined;
  mentionSources?: Record<string, ReferencePreview> | undefined;
  coverSelection?: {
    selectedAssetId?: string | undefined;
    disabled?: boolean;
    onSelect: (artifact: RunArtifactDto) => void;
  };
  replaySelection?: {
    selectedAssetId?: string;
    onSelect: (artifact: RunArtifactDto) => void;
  };
}

export default function ArtifactPreviewList({ artifacts, compact = false, mode = 'list', mentionNames, mentionSources, coverSelection, replaySelection }: ArtifactPreviewListProps) {
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [activeIndex, setActiveIndex] = useState(() => Math.max(0, artifacts.findIndex(artifact => artifact.assetId === coverSelection?.selectedAssetId)));
  const carousel = mode === 'carousel' && artifacts.length > 0;
  const activeArtifact = artifacts[activeIndex];
  const isCover = activeArtifact === selectCoverArtifact(artifacts, coverSelection?.selectedAssetId);
  useEffect(() => setActiveIndex((index) => Math.min(index, Math.max(0, artifacts.length - 1))), [artifacts.length]);
  const download = async (artifact: RunArtifactDto) => {
    if (!artifact.assetId) return;
    setDownloadingId(artifact.id); setError('');
    try { await requestAssetDownload(artifact.assetId, artifact.name); }
    catch (current) { setError(current instanceof Error ? current.message : '产物下载失败'); }
    finally { setDownloadingId(null); }
  };
  const visibleArtifacts = carousel ? [artifacts[activeIndex]!] : artifacts;
  return <div className={`artifact-preview-list ${compact ? 'compact' : ''} ${carousel ? 'carousel' : ''}`}>
    {carousel && <div className="artifact-carousel-nav">
      <span>{activeIndex + 1} / {artifacts.length}</span>
      <div>{coverSelection && artifacts.length > 1 && <button type="button" className="artifact-cover" aria-label={isCover ? '当前封面' : '设为封面'} aria-pressed={isCover} title="封面用作节点预览和下游引用" disabled={coverSelection.disabled || isCover || !activeArtifact?.assetId} onClick={() => activeArtifact && coverSelection.onSelect(activeArtifact)}><ImageIcon size={14} />{isCover ? '封面' : '设为封面'}</button>}<button type="button" aria-label="上一个生成结果" disabled={artifacts.length < 2} onClick={() => setActiveIndex((index) => (index - 1 + artifacts.length) % artifacts.length)}><ChevronLeft size={15} /></button><button type="button" aria-label="下一个生成结果" disabled={artifacts.length < 2} onClick={() => setActiveIndex((index) => (index + 1) % artifacts.length)}><ChevronRight size={15} /></button></div>
    </div>}
    {visibleArtifacts.map((artifact) => {
      const generation = comfyUiVideoAssetMetadataSchema.safeParse(artifact.jsonContent);
      const replayable = Boolean(artifact.assetId && artifact.kind === 'VIDEO' && generation.success && generation.data.comfyUiGeneration.seeds.length);
      const selectedForReplay = Boolean(artifact.assetId && artifact.assetId === replaySelection?.selectedAssetId);
      return <article className="artifact-preview" key={artifact.id}>
      {artifact.kind === 'IMAGE' && artifact.url ? <ImageLightboxPreview src={artifact.url} resourceKey={artifact.assetId ?? artifact.id} alt={artifact.name} preserveAspectRatio showStatus />
        : artifact.kind === 'VIDEO' && artifact.url ? <VideoPlayer src={artifact.url} mimeType={artifact.mimeType} resourceKey={artifact.assetId ?? artifact.id} title={artifact.name} compact={compact} />
          : artifact.kind === 'TEXT' ? <div className="artifact-text"><FileText size={15} /><NodeReferenceText value={artifact.textContent ?? ''} mentionNames={mentionNames} mentionSources={mentionSources} preformatted /></div>
            : <div className="artifact-file"><FileText size={18} /><span>{artifact.mimeType}</span></div>}
      <footer><span><strong title={artifact.name}>{artifact.name}</strong><small>{artifact.mimeType}</small></span><div className="artifact-actions">{replaySelection && replayable && <button type="button" className="artifact-replay" aria-label={selectedForReplay ? '已选为高清复现源' : '用这条高清复现'} disabled={selectedForReplay} onClick={() => replaySelection.onSelect(artifact)}><WandSparkles size={13} />{selectedForReplay ? '已选中' : '高清复现'}</button>}{!carousel && artifact.assetId && <button type="button" className="artifact-download" disabled={downloadingId === artifact.id} onClick={() => void download(artifact)}>{downloadingId === artifact.id ? <LoaderCircle className="spin" size={13} /> : <Download size={13} />}下载</button>}</div></footer>
    </article>;
    })}
    {error && <div className="form-error">{error}</div>}
  </div>;
}
