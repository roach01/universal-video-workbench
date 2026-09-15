import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ImageLightboxPreview from '../components/ImageLightboxPreview';

const assetUrlMocks = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock('../lib/asset-url', () => ({ refreshAssetAccessUrl: assetUrlMocks.refresh }));

afterEach(() => { cleanup(); assetUrlMocks.refresh.mockReset(); });

describe('ImageLightboxPreview', () => {
  it('keeps the opened result until closing and uses the latest result when reopened', async () => {
    const { rerender } = render(<ImageLightboxPreview src="/first?signature=old" resourceKey="first" alt="第一张" />);
    fireEvent.click(screen.getByRole('button', { name: '查看大图：第一张' }));
    const image = document.querySelector('.yarll__slide_image');
    rerender(<ImageLightboxPreview src="/second?signature=new" resourceKey="second" alt="第二张" />);
    expect(document.querySelector('.yarll__slide_image')).toBe(image);
    expect(image).toHaveAttribute('src', '/first?signature=old');
    expect(image).toHaveAttribute('alt', '第一张');

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(document.querySelector('.yarll__slide_image')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: '查看大图：第二张' }));
    expect(document.querySelector('.yarll__slide_image')).toHaveAttribute('src', '/second?signature=new');
  });

  it('refreshes a failed large-image URL once without replacing the image element', async () => {
    assetUrlMocks.refresh.mockResolvedValueOnce('/image?signature=fresh');
    render(<ImageLightboxPreview src="/image?signature=expired" resourceKey="asset-1" alt="生成结果" />);
    fireEvent.click(screen.getByRole('button', { name: '查看大图：生成结果' }));
    const image = document.querySelector('.yarll__slide_image')!;
    fireEvent.error(image);
    await waitFor(() => expect(image).toHaveAttribute('src', '/image?signature=fresh'));
    expect(document.querySelector('.yarll__slide_image')).toBe(image);
    expect(assetUrlMocks.refresh).toHaveBeenCalledWith('asset-1');
    fireEvent.error(image);
    expect(assetUrlMocks.refresh).toHaveBeenCalledTimes(1);
  });

  it('keeps the loaded image mounted when the absolute large-view action appears', () => {
    const props = { src: 'https://r2.example/result.png', resourceKey: 'asset-1', alt: '生成结果', preserveAspectRatio: true };
    const { container, rerender } = render(<ImageLightboxPreview {...props} expandable={false} />);
    const image = screen.getByRole('img', { name: '生成结果' });
    fireEvent.load(image);
    expect(container.querySelector('.progressive-image')).toHaveAttribute('data-state', 'loaded');

    rerender(<ImageLightboxPreview {...props} expandable />);

    expect(screen.getByRole('img', { name: '生成结果' })).toBe(image);
    expect(container.querySelector('.progressive-image')).toHaveAttribute('data-state', 'loaded');
    expect(screen.getByRole('button', { name: '查看大图：生成结果' })).toHaveClass('image-lightbox-trigger');
  });

  it('keeps the enlarged image native-interactive for the browser context menu', () => {
    render(<ImageLightboxPreview src="https://r2.example/result.png" resourceKey="asset-1" alt="生成结果" />);

    fireEvent.click(screen.getByRole('button', { name: '查看大图：生成结果' }));

    const enlargedImage = document.querySelector<HTMLImageElement>('.yarll__slide_image');
    expect(enlargedImage).toHaveClass('image-lightbox-native');
    expect(enlargedImage).toHaveAttribute('draggable', 'true');
    expect(fireEvent.contextMenu(enlargedImage!)).toBe(true);
  });
});
