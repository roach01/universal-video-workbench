import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { AssetFolderDto } from '@uvb/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import NodePalette from '../components/NodePalette';
import type { MediaAsset } from '../types';

afterEach(cleanup);

const now = '2026-09-02T00:00:00.000Z';
const folders: AssetFolderDto[] = [
  { id: 'storyboards', kind: 'image', name: '分镜', createdAt: now, updatedAt: now },
  { id: 'clips', kind: 'video', name: '成片', createdAt: now, updatedAt: now },
];
const assets: MediaAsset[] = [
  { id: 'image-1', kind: 'image', name: '分镜一.png', sourceType: 'UPLOAD', folderId: 'storyboards', meta: 'image/png / 1 MiB', mimeType: 'image/png', size: '1048576', url: '/api/v1/assets/image-1/content' },
  { id: 'video-1', kind: 'video', name: '成片一.mp4', sourceType: 'UPLOAD', folderId: 'clips', meta: 'video/mp4 / 3 MiB', mimeType: 'video/mp4', size: '3145728' },
  { id: 'video-2', kind: 'video', name: '上传片段.mp4', sourceType: 'UPLOAD', folderId: null, meta: 'video/mp4 / 2 MiB', mimeType: 'video/mp4', size: '2097152' },
];

describe('NodePalette asset folder tree', () => {
  it('excludes generated outputs from discovery even when their name matches', () => {
    render(<NodePalette assets={[...assets, { ...assets[0]!, id: 'generated-1', name: '生成分镜.png', sourceType: 'GENERATED' }]} folders={folders} onAdd={vi.fn()} onAddAsset={vi.fn()} outlineNodes={[]} outlineGroups={[]} selectedId={null} onSelectOutline={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: '素材' }));
    fireEvent.change(screen.getByPlaceholderText('搜索用户上传素材'), { target: { value: '分镜' } });
    expect(screen.getByRole('treeitem', { name: /分镜一\.png/ })).toBeVisible();
    expect(screen.queryByRole('treeitem', { name: /生成分镜/ })).not.toBeInTheDocument();
  });

  it('renders draggable files directly beneath their folder branch', () => {
    const onAddAsset = vi.fn();
    render(<NodePalette assets={assets} folders={folders} onAdd={vi.fn()} onAddAsset={onAddAsset} outlineNodes={[]} outlineGroups={[]} selectedId={null} onSelectOutline={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: '素材' }));
    expect(screen.getByRole('tree', { name: '画布素材文件夹' })).toBeVisible();

    expect(screen.queryByRole('treeitem', { name: /成片一\.mp4/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('treeitem', { name: '文件夹 成片' }));
    const file = screen.getByRole('treeitem', { name: /成片一\.mp4/ });
    expect(file).toBeVisible();
    expect(file.closest('.palette-tree-files')).toBeInTheDocument();
    expect(screen.queryByRole('treeitem', { name: /上传片段\.mp4/ })).not.toBeInTheDocument();

    fireEvent.click(file);
    expect(onAddAsset).toHaveBeenCalledWith(expect.objectContaining({ id: 'video-1' }));
  });

  it('uses the stored image as the image file thumbnail', () => {
    render(<NodePalette assets={assets} folders={folders} onAdd={vi.fn()} onAddAsset={vi.fn()} outlineNodes={[]} outlineGroups={[]} selectedId={null} onSelectOutline={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: '素材' }));
    fireEvent.click(screen.getByRole('treeitem', { name: '文件夹 分镜' }));

    expect(screen.getByRole('img', { name: '分镜一.png 缩略图' })).toHaveAttribute('src', '/api/v1/assets/image-1/content');
  });
});
