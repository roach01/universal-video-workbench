import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ProgressiveImage from '../components/ProgressiveImage';

const assetUrlMocks = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock('../lib/asset-url', () => ({ refreshAssetAccessUrl: assetUrlMocks.refresh }));

afterEach(() => { cleanup(); assetUrlMocks.refresh.mockReset(); });

describe('ProgressiveImage', () => {
  it('moves from a visible loading state to a decoded image', () => {
    render(<ProgressiveImage src="https://r2.example/slow.png" alt="人物参考" showStatus />);

    const image = screen.getByRole('img', { name: '人物参考' });
    expect(image.parentElement).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByText('图片加载中')).toBeVisible();

    fireEvent.load(image);

    expect(image.parentElement).toHaveAttribute('aria-busy', 'false');
    expect(screen.queryByText('图片加载中')).not.toBeInTheDocument();
  });

  it('shows an explicit error state when the remote image fails', () => {
    render(<ProgressiveImage src="https://r2.example/missing.png" alt="缺失图片" showStatus />);

    fireEvent.error(screen.getByRole('img', { name: '缺失图片' }));

    expect(screen.getByText('图片加载失败')).toBeVisible();
  });

  it('preserves the source image ratio when requested', () => {
    render(<ProgressiveImage src="https://r2.example/portrait.png" alt="完整人物图" preserveAspectRatio />);

    const image = screen.getByRole('img', { name: '完整人物图' });
    Object.defineProperties(image, {
      naturalWidth: { configurable: true, value: 900 },
      naturalHeight: { configurable: true, value: 1600 },
    });
    fireEvent.load(image);

    expect(image.parentElement).toHaveAttribute('data-layout', 'intrinsic');
    expect(image.parentElement).toHaveStyle({ aspectRatio: '900 / 1600' });
  });

  it('keeps an already decoded image when only its signed URL changes', () => {
    const firstUrl = 'https://r2.example/assets/person.png?X-Amz-Signature=first';
    const secondUrl = 'https://r2.example/assets/person.png?X-Amz-Signature=second';
    const { rerender } = render(<ProgressiveImage src={firstUrl} resourceKey="asset-person" alt="人物素材" showStatus />);

    const image = screen.getByRole('img', { name: '人物素材' });
    fireEvent.load(image);
    rerender(<ProgressiveImage src={secondUrl} resourceKey="asset-person" alt="人物素材" showStatus />);

    expect(image).toHaveAttribute('src', firstUrl);
    expect(image.parentElement).toHaveAttribute('data-state', 'loaded');
    expect(screen.queryByText('图片加载中')).not.toBeInTheDocument();
  });

  it('uses the newest signed URL if the retained URL later expires', () => {
    const firstUrl = 'https://r2.example/assets/person.png?X-Amz-Signature=first';
    const secondUrl = 'https://r2.example/assets/person.png?X-Amz-Signature=second';
    const { rerender } = render(<ProgressiveImage src={firstUrl} resourceKey="asset-person" alt="人物素材" showStatus />);

    const image = screen.getByRole('img', { name: '人物素材' });
    fireEvent.load(image);
    rerender(<ProgressiveImage src={secondUrl} resourceKey="asset-person" alt="人物素材" showStatus />);
    fireEvent.error(image);

    expect(image).toHaveAttribute('src', secondUrl);
    expect(image.parentElement).toHaveAttribute('data-state', 'loading');
  });

  it('requests a fresh persistent asset URL when the current URL fails', async () => {
    assetUrlMocks.refresh.mockResolvedValueOnce('/api/v1/storage/local/new-token');
    render(<ProgressiveImage src="/api/v1/storage/local/expired-token" resourceKey="asset-person" alt="人物素材" showStatus />);

    fireEvent.error(screen.getByRole('img', { name: '人物素材' }));

    await waitFor(() => expect(screen.getByRole('img', { name: '人物素材' })).toHaveAttribute('src', '/api/v1/storage/local/new-token'));
    expect(assetUrlMocks.refresh).toHaveBeenCalledWith('asset-person');
  });

  it('loads again when the underlying resource changes', () => {
    const { rerender } = render(<ProgressiveImage src="https://r2.example/first.png" resourceKey="asset-first" alt="素材预览" showStatus />);

    const image = screen.getByRole('img', { name: '素材预览' });
    fireEvent.load(image);
    rerender(<ProgressiveImage src="https://r2.example/second.png" resourceKey="asset-second" alt="素材预览" showStatus />);

    expect(image).toHaveAttribute('src', 'https://r2.example/second.png');
    expect(image.parentElement).toHaveAttribute('data-state', 'loading');
  });
});
