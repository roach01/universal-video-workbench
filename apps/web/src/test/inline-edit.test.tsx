import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import InlineEdit from '../components/ui/InlineEdit';

describe('InlineEdit', () => {
  it('点击文字进入编辑并在 Enter 后提交去除空格的值', () => {
    const onCommit = vi.fn();
    render(<InlineEdit value="文本输入" label="节点名称" onCommit={onCommit} />);

    fireEvent.click(screen.getByRole('button', { name: '文本输入' }));
    const input = screen.getByRole('textbox', { name: '修改节点名称' });
    fireEvent.change(input, { target: { value: '  镜头描述  ' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(onCommit).toHaveBeenCalledWith('镜头描述');
    expect(screen.getByRole('button', { name: '文本输入' })).toBeInTheDocument();
  });

  it('按 Escape 取消编辑', () => {
    const onCommit = vi.fn();
    render(<InlineEdit value="分组 1" label="分组名称" onCommit={onCommit} />);

    fireEvent.click(screen.getByRole('button', { name: '修改分组名称' }));
    const input = screen.getByRole('textbox', { name: '修改分组名称' });
    fireEvent.change(input, { target: { value: '不保存' } });
    fireEvent.keyDown(input, { key: 'Escape' });

    expect(onCommit).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: '分组 1' })).toBeInTheDocument();
  });
});
