import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import ImageLightboxPreview from '../components/ImageLightboxPreview';

afterEach(cleanup);

describe('ImageLightboxPreview', () => {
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
