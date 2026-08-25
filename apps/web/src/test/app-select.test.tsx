import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import AppSelect from '../components/ui/AppSelect';

describe('AppSelect', () => {
  it('renders the shared accessible trigger with the current value', () => {
    const { container } = render(
      <AppSelect
        ariaLabel="素材文件夹"
        value="images"
        onValueChange={vi.fn()}
        options={[
          { value: 'unfiled', label: '未归档' },
          { value: 'images', label: '图片' },
        ]}
      />,
    );

    expect(screen.getByRole('combobox', { name: '素材文件夹' })).toHaveTextContent('图片');
    expect(container.querySelector('.app-select-trigger')).toBeInTheDocument();
  });
});
