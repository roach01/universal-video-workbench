import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentQuestionCard } from '../components/CanvasAgentPanel';
import type { CanvasAgentQuestion } from '@uvb/contracts';

const question: CanvasAgentQuestion = {
  id: 'q-1', threadId: 'child', status: 'PENDING',
  questions: [{ id: 'direction', header: '方案颗粒度', question: '三个方案指什么？', isOther: true, isSecret: false,
    options: [{ label: '三种风格（推荐）', description: '保持主体，变化视觉风格。' }, { label: '三个构图', description: '保持风格，变化画面构图。' }] }],
};
describe('official Agent questions', () => {
  afterEach(cleanup);
  it('does not submit recommended answers until the user actually chooses and submits', () => {
    const answer = vi.fn().mockResolvedValue(undefined);
    render(<AgentQuestionCard question={question} busy={false} onAnswer={answer} />);
    expect(screen.getByRole('button', { name: '提交回答' })).toBeDisabled();
    expect(screen.getAllByRole('radio').every(radio => !(radio as HTMLInputElement).checked)).toBe(true);
    fireEvent.click(screen.getByLabelText(/三个构图/));
    expect(answer).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '提交回答' }));
    expect(answer).toHaveBeenCalledWith({ direction: { answers: ['三个构图'] } });
  });
  it('accepts a free answer and does not count a blank input as an answer', () => {
    const answer = vi.fn().mockResolvedValue(undefined);
    render(<AgentQuestionCard question={question} busy={false} onAnswer={answer} />);
    const free = screen.getByRole('textbox');
    fireEvent.change(free, { target: { value: '   ' } });
    expect(screen.getByRole('button', { name: '提交回答' })).toBeDisabled();
    fireEvent.change(free, { target: { value: '三个连续镜头，每个镜头一个节点' } });
    fireEvent.click(screen.getByRole('button', { name: '提交回答' }));
    expect(answer).toHaveBeenCalledWith({ direction: { answers: ['三个连续镜头，每个镜头一个节点'] } });
  });
  it('keeps a reloaded pending question unanswered and requires every question in a batch', () => {
    const answer = vi.fn().mockResolvedValue(undefined);
    const batch = { ...question, questions: [...question.questions, { id: 'scope', header: '范围', question: '修改哪些节点？', isOther: true, isSecret: false, options: null }] };
    const view = render(<AgentQuestionCard question={batch} busy={false} onAnswer={answer} />);
    fireEvent.click(screen.getByLabelText(/三个构图/));
    expect(screen.getByRole('button', { name: '提交回答' })).toBeDisabled();
    view.unmount();
    render(<AgentQuestionCard question={batch} busy={false} onAnswer={answer} />);
    expect(screen.getAllByRole('radio').every(radio => !(radio as HTMLInputElement).checked)).toBe(true);
    expect(answer).not.toHaveBeenCalled();
  });
});
