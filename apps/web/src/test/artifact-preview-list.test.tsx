import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { RunArtifactDto } from '@uvb/contracts';
import { afterEach, describe, expect, it } from 'vitest';
import ArtifactPreviewList from '../components/ArtifactPreviewList';

afterEach(cleanup);

const artifact = (id: string, name: string): RunArtifactDto => ({
  id,
  nodeRunId: 'node-run-1',
  assetId: `asset-${id}`,
  kind: 'IMAGE',
  name,
  mimeType: 'image/png',
  textContent: null,
  jsonContent: null,
  url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  createdAt: '2026-09-01T00:00:00.000Z',
});

describe('ArtifactPreviewList carousel', () => {
  it.each([
    { count: 1, refreshUrl: false },
    { count: 4, refreshUrl: false },
    { count: 1, refreshUrl: true },
    { count: 4, refreshUrl: true },
  ])('keeps the open image loaded across polling updates ($count results, refreshed URL: $refreshUrl)', ({ count, refreshUrl }) => {
    const results = Array.from({ length: count }, (_, index) => artifact(String(index + 1), `结果${index + 1}.png`));
    const poll = (revision: number) => results.map(result => ({ ...result, url: `/api/v1/storage/local/${result.assetId}?signature=${refreshUrl ? revision : 0}` }));
    const { rerender } = render(<ArtifactPreviewList artifacts={poll(0)} mode="carousel" />);
    if (count > 1) fireEvent.click(screen.getByRole('button', { name: '下一个生成结果' }));
    fireEvent.click(screen.getByRole('button', { name: `查看大图：结果${count > 1 ? 2 : 1}.png` }));
    const enlargedImage = document.querySelector<HTMLImageElement>('.yarll__slide_image')!;
    const originalSource = enlargedImage.getAttribute('src');
    fireEvent.load(enlargedImage);

    for (let revision = 1; revision <= 3; revision += 1) {
      rerender(<ArtifactPreviewList artifacts={poll(revision)} mode="carousel" />);
      expect(document.querySelector('.yarll__slide_image')).toBe(enlargedImage);
      expect(enlargedImage).toHaveAttribute('src', originalSource);
      expect(enlargedImage.isConnected).toBe(true);
    }
  });

  it('shows one generated result at a time and cycles through the batch', () => {
    render(<ArtifactPreviewList artifacts={[artifact('1', '结果一.png'), artifact('2', '结果二.png')]} mode="carousel" compact />);

    expect(screen.getByText('1 / 2')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: '结果一.png' })).toBeInTheDocument();
    expect(screen.queryByRole('img', { name: '结果二.png' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '下一个生成结果' }));

    expect(screen.getByText('2 / 2')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: '结果二.png' })).toBeInTheDocument();
  });
});
