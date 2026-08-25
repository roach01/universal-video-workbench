import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import ProgressiveImage from '../components/ProgressiveImage';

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
});
