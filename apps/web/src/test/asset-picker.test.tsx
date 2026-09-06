import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { AssetFolderDto } from '@uvb/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import AssetPicker from '../components/AssetPicker';
import type { MediaAsset } from '../types';

const assets: MediaAsset[] = [
  { id: 'image-1', kind: 'image', name: '主视觉.png', sourceType: 'UPLOAD', folderId: 'characters', meta: 'image/png / 1 MiB', mimeType: 'image/png', size: '1048576' },
  { id: 'image-2', kind: 'image', name: '替换图.png', sourceType: 'UPLOAD', folderId: 'characters', meta: 'image/png / 2 MiB', mimeType: 'image/png', size: '2097152' },
  { id: 'image-3', kind: 'image', name: '天台场景.png', sourceType: 'UPLOAD', folderId: 'scenes', meta: 'image/png / 4 MiB', mimeType: 'image/png', size: '4194304' },
  { id: 'image-4', kind: 'image', name: '未归档参考.png', sourceType: 'UPLOAD', folderId: null, meta: 'image/png / 1 MiB', mimeType: 'image/png', size: '1048576' },
  { id: 'audio-1', kind: 'audio', name: '旁白.mp3', sourceType: 'UPLOAD', folderId: 'audio', meta: 'audio/mpeg / 3 MiB', mimeType: 'audio/mpeg', size: '3145728' },
];
const now = '2026-08-31T00:00:00.000Z';
const folders: AssetFolderDto[] = [
  { id: 'characters', kind: 'image', name: '人物', createdAt: now, updatedAt: now },
  { id: 'scenes', kind: 'image', name: '场景', createdAt: now, updatedAt: now },
  { id: 'audio', kind: 'audio', name: '配音', createdAt: now, updatedAt: now },
];

afterEach(cleanup);

describe('AssetPicker', () => {
  it('only offers uploaded inputs and cannot confirm a hidden generated initial selection', () => {
    const generated: MediaAsset = { ...assets[0]!, id: 'generated-1', name: '生成的主视觉.png', sourceType: 'GENERATED' };
    const onConfirm = vi.fn();
    render(<AssetPicker open assets={[...assets, generated]} folders={folders} initialIds={[generated.id]} onImport={vi.fn()} onCancel={vi.fn()} onConfirm={onConfirm} />);
    expect(screen.queryByRole('button', { name: /生成的主视觉/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '使用该素材' })).toBeDisabled();
    fireEvent.change(screen.getByPlaceholderText('搜索当前文件夹'), { target: { value: '生成的' } });
    expect(screen.getByText('当前文件夹没有匹配的素材')).toBeVisible();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('keeps one selected asset and replaces the previous selection', () => {
    const onConfirm = vi.fn();
    render(<AssetPicker open assets={assets} folders={folders} initialIds={[]} onImport={vi.fn()} onCancel={vi.fn()} onConfirm={onConfirm} />);

    fireEvent.click(screen.getByRole('button', { name: /主视觉\.png/ }));
    fireEvent.click(screen.getByRole('button', { name: /替换图\.png/ }));

    expect(screen.getAllByRole('button', { pressed: true })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: '使用该素材' }));
    expect(onConfirm).toHaveBeenCalledWith('image-2');
  });

  it('locks replacement candidates to the existing asset kind', () => {
    const { container } = render(<AssetPicker open assets={assets} folders={folders} initialIds={['image-1']} onImport={vi.fn()} onCancel={vi.fn()} onConfirm={vi.fn()} />);

    expect(screen.getByRole('heading', { name: '替换图片素材' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '声音' })).not.toBeInTheDocument();
    expect(screen.queryByText('旁白.mp3')).not.toBeInTheDocument();
    const input = container.querySelector<HTMLInputElement>('input[type="file"]');
    expect(input).toHaveAttribute('accept', 'image/*');
    expect(input).not.toHaveAttribute('multiple');
  });

  it('filters assets through the real folder tree and keeps search scoped to the selected folder', () => {
    render(<AssetPicker open assets={assets} folders={folders} initialIds={[]} onImport={vi.fn()} onCancel={vi.fn()} onConfirm={vi.fn()} />);

    expect(screen.getByRole('tree', { name: '素材文件夹' })).toBeVisible();
    fireEvent.click(screen.getByRole('treeitem', { name: '文件夹 场景' }));
    expect(screen.getByRole('button', { name: /天台场景\.png/ })).toBeVisible();
    expect(screen.queryByRole('button', { name: /主视觉\.png/ })).not.toBeInTheDocument();

    fireEvent.change(screen.getByPlaceholderText('搜索当前文件夹'), { target: { value: '不存在' } });
    expect(screen.getByText('当前文件夹没有匹配的素材')).toBeVisible();

    fireEvent.change(screen.getByPlaceholderText('搜索当前文件夹'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('treeitem', { name: '未归档图片' }));
    expect(screen.getByRole('button', { name: /未归档参考\.png/ })).toBeVisible();
    expect(screen.queryByRole('button', { name: /天台场景\.png/ })).not.toBeInTheDocument();
  });
});
