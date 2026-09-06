import type { AssetDto } from '@uvb/contracts';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import AssetReferenceList, { collectReferencedAssetIds } from '../components/AssetReferenceList';
import { apiJson } from '../lib/api';

vi.mock('../lib/api', () => ({ apiJson: vi.fn() }));
afterEach(() => { cleanup(); vi.resetAllMocks(); });

const asset = (id: string): AssetDto => ({
  id, kind: 'image', status: 'READY', originalName: `人物参考 ${id.slice(-2)}.png`, mimeType: 'image/png', size: '42',
  folderId: null, sourceProjectId: null, sourceType: 'GENERATED', createdAt: '2026-09-06T00:00:00.000Z', accessUrl: 'https://example.com/portrait.png',
});

describe('readable media references', () => {
  it('collects explicit asset references without confusing artifact and canvas IDs', () => {
    expect(collectReferencedAssetIds({
      assetId: 'uploaded', availableAssetIds: ['uploaded', 'master-audio'], selectedOutputAssetId: 'generated',
      references: [{ sourceKind: 'ASSET', sourceId: 'image-ref' }, { sourceKind: 'USER_ASSET', sourceId: 'identity' }, { sourceKind: 'ARTIFACT', sourceId: 'prompt-package' }, { sourceKind: 'CANVAS_NODE', sourceId: 'canvas-node' }],
      artifactIds: ['artifact-1'], nodeStableKey: 'stable-reference', text: 'not-an-asset-id',
      discoveredAssets: [{ id: 'searched-image', name: '参考.png', kind: 'image', mimeType: 'image/png' }],
    })).toEqual(['uploaded', 'master-audio', 'generated', 'image-ref', 'identity', 'searched-image']);
  });

  it('uses one batch request for many references, showing names and hiding technical IDs', async () => {
    const ids = Array.from({ length: 25 }, (_, index) => `opaque-reference-${String(index).padStart(2, '0')}`);
    vi.mocked(apiJson).mockResolvedValue({ items: ids.map(asset) });
    render(<AssetReferenceList assetIds={[...ids, ids[0]!]} />);
    expect(await screen.findByText('人物参考 00.png')).toBeVisible();
    expect(apiJson).toHaveBeenCalledOnce();
    expect(apiJson).toHaveBeenCalledWith('assets/resolve', expect.objectContaining({ json: { assetIds: ids } }));
    expect(screen.getByText(ids[0]!)).not.toBeVisible();
    fireEvent.click(screen.getByText('人物参考 00.png'));
    expect(screen.getByRole('img', { name: '人物参考 00.png' })).toHaveAttribute('src', 'https://example.com/portrait.png');
    expect(screen.getByText(ids[0]!)).not.toBeVisible();
  });

  it('uses parent batch results without child requests and makes missing references understandable', () => {
    render(<AssetReferenceList assetIds={['known', 'deleted']} assets={[asset('known')]} labels={{ deleted: '主角的旧服装参考' }} />);
    expect(screen.getByText('主角的旧服装参考')).toBeVisible();
    expect(screen.getByText('素材不可用或已删除')).toBeVisible();
    expect(apiJson).not.toHaveBeenCalled();
  });

  it('does not request empty references and allows retry after a network failure', async () => {
    const { rerender } = render(<AssetReferenceList assetIds={[]} />);
    expect(apiJson).not.toHaveBeenCalled();
    vi.mocked(apiJson).mockRejectedValueOnce(new Error('network')).mockResolvedValueOnce({ items: [asset('retry')] });
    rerender(<AssetReferenceList assetIds={['retry']} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('部分素材信息暂时无法加载');
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByText('人物参考 ry.png')).toBeVisible();
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
  });
});
