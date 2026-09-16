import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { NodeRuntimeDto, RunDetailDto } from '@uvb/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import SubmissionReviewAction from '../components/SubmissionReviewAction';

const apiJsonMock = vi.hoisted(() => vi.fn());
vi.mock('../lib/api', () => ({ apiJson: apiJsonMock }));
afterEach(cleanup);
beforeEach(() => { apiJsonMock.mockReset(); });

const runtime = {
  id: 'node-run', runId: 'run', nodeId: 'shot', nodeType: 'generate.video', status: 'NEEDS_REVIEW', attempt: 2, provider: 'autodl', providerTaskId: null,
  input: null, output: null, errorCategory: 'AMBIGUOUS_SUBMISSION', errorMessage: '提交响应不明确', diagnostic: null, artifacts: [],
  startedAt: '2026-09-07T02:10:00.000Z', finishedAt: '2026-09-07T02:11:00.000Z', updatedAt: '2026-09-07T02:11:00.000Z',
} satisfies NodeRuntimeDto & { runId: string; providerTaskId: null };
const confirmedRuntime = { ...runtime, status: 'FAILED' as const, errorCategory: 'PROVIDER_SUBMISSION_NOT_CREATED' };
const evidence = '核对对应时间段及服务商支持记录，确认没有创建该任务。';
const confirmedRun = {
  id: 'run', projectId: 'project', canvasId: 'canvas', mode: 'NODE', targetNodeId: 'shot', status: 'FAILED', progress: 100, attempt: 2,
  errorCategory: 'PROVIDER_SUBMISSION_NOT_CREATED', errorMessage: '已核实未创建', diagnostic: { reason: '已核实', suggestion: '可继续未完成项', retryable: true },
  createdAt: runtime.startedAt, updatedAt: runtime.updatedAt, nodeRuns: [confirmedRuntime], artifacts: [],
} satisfies RunDetailDto;

function setup(value: NodeRuntimeDto = runtime, readOnly = false) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  const view = render(<QueryClientProvider client={client}><SubmissionReviewAction runtime={value} readOnly={readOnly} /></QueryClientProvider>);
  return { ...view, client, invalidate };
}
function enterEvidence() {
  fireEvent.click(screen.getByText('核对服务商记录'));
  fireEvent.change(screen.getByRole('textbox', { name: '核对说明' }), { target: { value: evidence } });
  fireEvent.click(screen.getByRole('checkbox', { name: '我已核实，确认服务商未创建此次任务' }));
}

describe('submission review action', () => {
  it('lets the user abandon locally without entering evidence or submitting a generation', async () => {
    apiJsonMock.mockResolvedValue({ ...confirmedRun, status: 'CANCELLED', errorCategory: 'PROVIDER_SUBMISSION_ABANDONED', nodeRuns: [{ ...runtime, status: 'CANCELLED', errorCategory: 'PROVIDER_SUBMISSION_ABANDONED' }] });
    const { invalidate } = setup();
    fireEvent.click(screen.getByRole('button', { name: '放弃本次提交' }));
    await waitFor(() => expect(apiJsonMock).toHaveBeenCalledWith('runs/run/nodes/node-run/abandon-submission', { method: 'post', retry: 0, json: { attempt: 2 } }));
    expect(apiJsonMock.mock.calls.some(([path]) => path.endsWith('/retry') || path.endsWith('/confirm-not-created'))).toBe(false);
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith(expect.objectContaining({ queryKey: ['node-runtimes'] })));
  });

  it('renders nothing without an actionable runtime and does not require a QueryClient', () => {
    const { rerender } = render(<SubmissionReviewAction runtime={undefined} />);
    rerender(<SubmissionReviewAction runtime={{ ...runtime, status: 'RUNNING' }} />);
    rerender(<SubmissionReviewAction runtime={{ ...runtime, providerTaskId: 'known-provider-task' }} />);
    expect(screen.queryByRole('region', { name: '核实提交' })).not.toBeInTheDocument();
    expect(apiJsonMock).not.toHaveBeenCalled();
  });

  it('requires independent evidence and an explicit assertion, then saves without retrying', async () => {
    apiJsonMock.mockResolvedValue(confirmedRun);
    const { client, invalidate } = setup();
    fireEvent.click(screen.getByText('核对服务商记录'));
    expect(screen.getByText(/没有日志本身不等于任务未创建/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /打开 AutoDL 调用日志/ })).toHaveAttribute('href', 'https://autodl.art/large-model/call-logs');
    expect(screen.getByText('AutoDL')).toBeInTheDocument();
    expect(screen.getByText(/2026-09-07.*10:10:00|2026-09-07.*02:10:00/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '保存核实结论' })).toBeDisabled();
    fireEvent.change(screen.getByRole('textbox', { name: '核对说明' }), { target: { value: evidence } });
    expect(screen.getByRole('button', { name: '保存核实结论' })).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: '我已核实，确认服务商未创建此次任务' }));
    fireEvent.click(screen.getByRole('button', { name: '保存核实结论' }));
    expect(await screen.findByText(/已保存“未创建任务”的核实结论，尚未重新提交/)).toBeVisible();
    expect(apiJsonMock).toHaveBeenCalledWith('runs/run/nodes/node-run/confirm-not-created', { method: 'post', retry: 0, json: { attempt: 2, confirmedNotCreated: true, evidence } });
    expect(apiJsonMock.mock.calls.filter(([path]) => path.endsWith('/retry'))).toHaveLength(0);
    expect(client.getQueryData(['run', 'run'])).toEqual(confirmedRun);
    for (const queryKey of [['runs'], ['run', 'run'], ['node-runtimes']]) expect(invalidate).toHaveBeenCalledWith(expect.objectContaining({ queryKey }));
    expect(screen.getByRole('button', { name: '继续未完成项' })).toBeDisabled();
  });

  it('keeps the evidence after a rejected stale-attempt confirmation and never auto-retries', async () => {
    apiJsonMock.mockRejectedValue(new Error('该运行已进入新一轮，请核对最新状态'));
    setup(); enterEvidence();
    fireEvent.click(screen.getByRole('button', { name: '保存核实结论' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('已进入新一轮');
    expect(screen.getByRole('textbox', { name: '核对说明' })).toHaveValue(evidence);
    expect(screen.queryByRole('button', { name: '继续未完成项' })).not.toBeInTheDocument();
    expect(apiJsonMock).toHaveBeenCalledOnce();
  });

  it('locks duplicate save clicks and allows recording evidence in read-only mode', async () => {
    let resolve!: (value: RunDetailDto) => void;
    apiJsonMock.mockImplementation(() => new Promise<RunDetailDto>(finish => { resolve = finish; }));
    setup(runtime, true); enterEvidence();
    const save = screen.getByRole('button', { name: '保存核实结论' });
    fireEvent.click(save); fireEvent.click(save);
    expect(apiJsonMock).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: '保存核实中…' })).toBeDisabled();
    apiJsonMock.mockResolvedValue(confirmedRun);
    await act(async () => resolve(confirmedRun));
    expect(await screen.findByText(/当前为只读模式，核实记录可以先保存/)).toBeVisible();
    expect(screen.getByRole('button', { name: '继续未完成项' })).toBeDisabled();
    expect(apiJsonMock.mock.calls.filter(([path]) => path.endsWith('/retry'))).toHaveLength(0);
  });

  it('requires a separate cost acknowledgement before explicitly retrying the original run and locks duplicate clicks', async () => {
    let finishRetry!: (value: RunDetailDto) => void;
    apiJsonMock.mockImplementation((path: string) => path.endsWith('/retry') ? new Promise<RunDetailDto>(resolve => { finishRetry = resolve; }) : Promise.resolve(confirmedRun));
    const { client } = setup(confirmedRuntime);
    await waitFor(() => expect(screen.getByRole('checkbox', { name: '我同意再次提交未完成项，可能产生费用' })).toBeEnabled());
    expect(screen.getByText(/此操作会再次提交，可能产生费用/)).toBeVisible();
    expect(screen.getByRole('button', { name: '继续未完成项' })).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: '我同意再次提交未完成项，可能产生费用' }));
    const button = screen.getByRole('button', { name: '继续未完成项' });
    fireEvent.click(button); fireEvent.click(button);
    expect(apiJsonMock.mock.calls.filter(([path]) => path.endsWith('/retry'))).toHaveLength(1);
    expect(apiJsonMock).toHaveBeenCalledWith('runs/run/retry', { method: 'post', retry: 0 });
    const nextRun = { ...confirmedRun, status: 'QUEUED' as const, attempt: 3 };
    apiJsonMock.mockImplementation(() => Promise.resolve(nextRun));
    await act(async () => finishRetry(nextRun));
    expect(await screen.findByText('已继续未完成项，原有成功结果保留。')).toBeVisible();
    expect(client.getQueryData(['run', 'run'])).toEqual(nextRun);
  });

  it('blocks retry if the same run still contains another ambiguous submission', async () => {
    apiJsonMock.mockResolvedValue({ ...confirmedRun, status: 'NEEDS_REVIEW', nodeRuns: [confirmedRuntime, { ...runtime, id: 'other-node-run', nodeId: 'other-shot' }] });
    setup(confirmedRuntime);
    expect(await screen.findByText('本次运行还有 1 项提交未核实，请先逐项核实。')).toBeVisible();
    expect(screen.getByRole('button', { name: '继续未完成项' })).toBeDisabled();
    expect(apiJsonMock.mock.calls.filter(([path]) => path.endsWith('/retry'))).toHaveLength(0);
  });

  it('blocks retry while a different kind of manual review remains in the same run', async () => {
    apiJsonMock.mockResolvedValue({ ...confirmedRun, status: 'NEEDS_REVIEW', nodeRuns: [confirmedRuntime, { ...runtime, id: 'other-node-run', errorCategory: 'COMFY_REVIEW_REQUIRED' }] });
    setup(confirmedRuntime);
    expect(await screen.findByText('本次运行仍有其他待处理节点，请先完成核实或处理。')).toBeVisible();
    expect(screen.getByRole('button', { name: '继续未完成项' })).toBeDisabled();
  });

  it('recognizes a confirmation made in another view on the same runtime without asking for duplicate evidence', async () => {
    apiJsonMock.mockResolvedValue(confirmedRun);
    const { rerender, client } = setup();
    fireEvent.click(screen.getByText('核对服务商记录'));
    expect(screen.getByRole('textbox', { name: '核对说明' })).toBeVisible();
    rerender(<QueryClientProvider client={client}><SubmissionReviewAction runtime={confirmedRuntime} /></QueryClientProvider>);
    expect(screen.queryByRole('textbox', { name: '核对说明' })).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('checkbox', { name: '我同意再次提交未完成项，可能产生费用' })).toBeEnabled());
    expect(apiJsonMock).toHaveBeenCalledWith('runs/run');
    expect(apiJsonMock.mock.calls.some(([, options]) => options?.method === 'post')).toBe(false);
  });

  it('does not retry an old attempt or a still-running source run', async () => {
    apiJsonMock.mockResolvedValue({ ...confirmedRun, attempt: 3 });
    const { client } = setup(confirmedRuntime);
    expect(await screen.findByText('该运行已进入新一轮，请查看最新状态。')).toBeVisible();
    expect(screen.getByRole('button', { name: '继续未完成项' })).toBeDisabled();
    await act(async () => { client.setQueryData(['run', 'run'], { ...confirmedRun, status: 'RUNNING' }); });
    await waitFor(() => expect(screen.getByText('原运行仍在处理，请等待其结束后再继续。')).toBeVisible());
  });
});
