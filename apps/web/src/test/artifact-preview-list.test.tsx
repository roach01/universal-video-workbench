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
});
