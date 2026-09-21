import type { RunArtifactDto } from '@uvb/contracts';
import { Download, LoaderCircle } from 'lucide-react';
import { useState } from 'react';
import { requestAssetDownload } from '../lib/assets';

interface NodeArtifactDownloadActionProps {
  artifacts: RunArtifactDto[];
}

/**
 * Downloads every file produced by the node's current run.
 * Rendered next to the inspector run button so the header carries both node-level actions.
 */
export default function NodeArtifactDownloadAction({ artifacts }: NodeArtifactDownloadActionProps) {
  const downloadable = artifacts.filter((artifact) => artifact.assetId);
  const [downloading, setDownloading] = useState(false);
  const [failed, setFailed] = useState(false);

  const download = async () => {
    if (downloading || !downloadable.length) return;
    setDownloading(true);
    setFailed(false);
    const results = await Promise.allSettled(downloadable.map((artifact) => requestAssetDownload(artifact.assetId!, artifact.name)));
    setDownloading(false);
    setFailed(results.some((result) => result.status === 'rejected'));
  };

  return <button
    type="button"
    className="icon-button quiet inspector-download-button"
    aria-label={`下载当前产物（${downloadable.length} 个文件）`}
    title={failed ? '部分产物下载失败，请重试' : `下载当前产物（${downloadable.length} 个文件）`}
    disabled={downloading || !downloadable.length}
    onClick={() => void download()}
  >{downloading ? <LoaderCircle className="spin" size={15} /> : <Download size={15} />}</button>;
}
