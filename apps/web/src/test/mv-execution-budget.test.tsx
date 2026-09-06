import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import MvExecutionBudgetModal from '../components/MvExecutionBudgetModal';

afterEach(cleanup);

const budget = { enabled: false, maxVideoSeconds: 0, maxImageCount: 0 };
const videoInput = () => screen.getByRole('spinbutton', { name: /视频总秒数/ });
const imageInput = () => screen.getByRole('spinbutton', { name: /图片总张数/ });

describe('MV execution budget authorization', () => {
  it('requires an explicit permission and saves only the cumulative generation limits', async () => {
    const onSaveMvExecution = vi.fn(async () => undefined);
    const onClose = vi.fn();
    render(<MvExecutionBudgetModal value={undefined} onClose={onClose} onSaveMvExecution={onSaveMvExecution} />);
    expect(screen.getByRole('checkbox')).not.toBeChecked();
    expect(videoInput()).toHaveValue(0);
    expect(imageInput()).toHaveValue(0);
    expect(onSaveMvExecution).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.change(videoInput(), { target: { value: '450' } });
    fireEvent.change(imageInput(), { target: { value: '24' } });
    fireEvent.click(screen.getByRole('button', { name: '保存生成额度' }));
    await waitFor(() => expect(onSaveMvExecution).toHaveBeenCalledExactlyOnceWith({ enabled: true, maxVideoSeconds: 450, maxImageCount: 24 }));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('keeps entered authorization after a background project refresh and a failed save', async () => {
    const onSaveMvExecution = vi.fn().mockRejectedValueOnce(new Error('项目已更新，请再次保存。')).mockResolvedValue(undefined);
    const onClose = vi.fn();
    const view = render(<MvExecutionBudgetModal value={budget} onClose={onClose} onSaveMvExecution={onSaveMvExecution} />);
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.change(videoInput(), { target: { value: '600' } });
    fireEvent.change(imageInput(), { target: { value: '30' } });
    view.rerender(<MvExecutionBudgetModal value={{ enabled: false, maxVideoSeconds: 80, maxImageCount: 1 }} onClose={onClose} onSaveMvExecution={onSaveMvExecution} />);
    fireEvent.click(screen.getByRole('button', { name: '保存生成额度' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('项目已更新，请再次保存。');
    expect(onClose).not.toHaveBeenCalled();
    expect(videoInput()).toHaveValue(600);
    expect(imageInput()).toHaveValue(30);
    expect(screen.getByRole('checkbox')).toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: '保存生成额度' }));
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(onSaveMvExecution).toHaveBeenLastCalledWith({ enabled: true, maxVideoSeconds: 600, maxImageCount: 30 });
  });

  it.each([
    ['video', '', '视频总秒数'],
    ['video', '7201', '视频总秒数'],
    ['video', '0.5', '视频总秒数'],
    ['image', '-1', '图片总张数'],
    ['image', '501', '图片总张数'],
  ])('rejects an invalid %s limit %s without sending authorization', async (kind, value, message) => {
    const onSaveMvExecution = vi.fn();
    render(<MvExecutionBudgetModal value={budget} onClose={vi.fn()} onSaveMvExecution={onSaveMvExecution} />);
    fireEvent.change(kind === 'video' ? videoInput() : imageInput(), { target: { value } });
    fireEvent.click(screen.getByRole('button', { name: '保存生成额度' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(message!);
    expect(onSaveMvExecution).not.toHaveBeenCalled();
  });

  it('can revoke automatic generation and prevents duplicate submissions while saving', async () => {
    let finish!: () => void;
    const onSaveMvExecution = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    render(<MvExecutionBudgetModal value={{ enabled: true, maxVideoSeconds: 7200, maxImageCount: 500 }} onClose={vi.fn()} onSaveMvExecution={onSaveMvExecution} />);
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: '保存生成额度' }));
    expect(screen.getByRole('button', { name: '保存中…' })).toBeDisabled();
    expect(screen.getByRole('checkbox')).toBeDisabled();
    expect(videoInput()).toBeDisabled();
    expect(onSaveMvExecution).toHaveBeenCalledExactlyOnceWith({ enabled: false, maxVideoSeconds: 7200, maxImageCount: 500 });
    finish();
    await waitFor(() => expect(screen.getByRole('button', { name: '保存生成额度' })).toBeEnabled());
  });
});
