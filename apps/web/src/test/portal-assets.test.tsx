import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AssetView } from '../pages/PortalPage';
import type { MediaAsset } from '../types';

afterEach(cleanup);

const imageUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const assets: MediaAsset[] = [
  { id: 'upload-1', kind: 'image', name: '用户参考图.png', sourceType: 'UPLOAD', folderId: null, meta: 'image/png / 1 B', mimeType: 'image/png', size: '1', url: imageUrl },
  { id: 'generated-1', kind: 'image', name: '生成分镜图.png', sourceType: 'GENERATED', folderId: null, meta: 'image/png / 1 B', mimeType: 'image/png', size: '1', url: imageUrl },
];

describe('AssetView source filter', () => {
  it('searches uploaded inputs only and keeps generated outputs browsable by folder', () => {
    render(<AssetView assets={assets} folders={[]} projects={[]} onRefreshAssets={vi.fn()} onRefreshFolders={vi.fn()} notify={vi.fn()} />);
    fireEvent.change(screen.getByPlaceholderText('搜索用户上传的图片'), { target: { value: '图' } });
    expect(screen.getByText('用户参考图.png')).toBeVisible();
    expect(screen.queryByText('生成分镜图.png')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /生成产物/ }));
    expect(screen.getByText('生成分镜图.png')).toBeVisible();
    expect(screen.getByPlaceholderText('生成产物按文件夹浏览')).toBeDisabled();
  });

  it('separates uploaded assets from generated assets', () => {
    const { container } = render(<AssetView assets={assets} folders={[]} projects={[]} onRefreshAssets={vi.fn()} onRefreshFolders={vi.fn()} notify={vi.fn()} />);

    expect(screen.getByText('用户参考图.png')).toBeInTheDocument();
    expect(screen.getByText('生成分镜图.png')).toBeInTheDocument();
    expect(container.querySelectorAll('.asset-source-badge')).toHaveLength(2);

    fireEvent.click(screen.getByRole('button', { name: /用户上传/ }));
    expect(screen.getByText('用户参考图.png')).toBeInTheDocument();
    expect(screen.queryByText('生成分镜图.png')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /生成产物/ }));
    expect(screen.queryByText('用户参考图.png')).not.toBeInTheDocument();
    expect(screen.getByText('生成分镜图.png')).toBeInTheDocument();
  });
});
