import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import AssetPicker from '../components/AssetPicker';
import type { MediaAsset } from '../types';

const assets: MediaAsset[] = [
  { id: 'image-1', kind: 'image', name: '主视觉.png', folderId: 'images', meta: 'image/png / 1 MiB', mimeType: 'image/png', size: '1048576' },
  { id: 'image-2', kind: 'image', name: '替换图.png', folderId: 'images', meta: 'image/png / 2 MiB', mimeType: 'image/png', size: '2097152' },
  { id: 'audio-1', kind: 'audio', name: '旁白.mp3', folderId: 'audio', meta: 'audio/mpeg / 3 MiB', mimeType: 'audio/mpeg', size: '3145728' },
];

afterEach(cleanup);

describe('AssetPicker', () => {
  it('keeps one selected asset and replaces the previous selection', () => {
    const onConfirm = vi.fn();
    render(<AssetPicker open assets={assets} initialIds={[]} onImport={vi.fn()} onCancel={vi.fn()} onConfirm={onConfirm} />);

    fireEvent.click(screen.getByRole('button', { name: /主视觉\.png/ }));
    fireEvent.click(screen.getByRole('button', { name: /替换图\.png/ }));

    expect(screen.getAllByRole('button', { pressed: true })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: '使用该素材' }));
    expect(onConfirm).toHaveBeenCalledWith('image-2');
  });

  it('locks replacement candidates to the existing asset kind', () => {
    const { container } = render(<AssetPicker open assets={assets} initialIds={['image-1']} onImport={vi.fn()} onCancel={vi.fn()} onConfirm={vi.fn()} />);

    expect(screen.getByRole('heading', { name: '替换图片素材' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '声音' })).not.toBeInTheDocument();
    expect(screen.queryByText('旁白.mp3')).not.toBeInTheDocument();
    const input = container.querySelector<HTMLInputElement>('input[type="file"]');
    expect(input).toHaveAttribute('accept', 'image/*');
    expect(input).not.toHaveAttribute('multiple');
  });
});
