import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const { requestAssetDownload } = vi.hoisted(() => ({ requestAssetDownload: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../lib/assets', () => ({ requestAssetDownload }));

import ArtifactPreviewList from '../components/ArtifactPreviewList';

describe('ArtifactPreviewList', () => {
  it('downloads a generated artifact through the authenticated signed URL endpoint', async () => {
    render(<ArtifactPreviewList artifacts={[{
      id: 'artifact-1', nodeRunId: 'node-run-1', assetId: 'asset-1', kind: 'AUDIO', name: '旁白.wav', mimeType: 'audio/wav', textContent: null, jsonContent: null, createdAt: '2026-08-26T00:00:00Z',
    }]} />);

    fireEvent.click(screen.getByRole('button', { name: '下载' }));

    await waitFor(() => expect(requestAssetDownload).toHaveBeenCalledWith('asset-1', '旁白.wav'));
  });

  it('renders generated text node markers as live canvas references', () => {
    render(<ArtifactPreviewList
      artifacts={[{
        id: 'artifact-text', nodeRunId: 'node-run-1', assetId: null, kind: 'TEXT', name: '优化后.txt', mimeType: 'text/plain',
        textContent: '使用 {{node:image-node}} <Picture 1> 作为首帧。', jsonContent: null, createdAt: '2026-08-26T00:00:00Z',
      }]}
      mentionNames={{ 'image-node': '白白1.png' }}
    />);

    expect(screen.getByText('@白白1.png')).toHaveClass('node-reference-token', 'flow-reference-token');
    expect(screen.queryByText(/\{\{node:image-node\}\}/)).not.toBeInTheDocument();
  });
});
