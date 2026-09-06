import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import ProductionArtifactViewer, { ProductionArtifactContent } from '../components/ProductionArtifactViewer';
import type { ProductionArtifactV1 } from '@uvb/contracts';
import { apiJson } from '../lib/api';

vi.mock('../lib/api', () => ({ apiJson: vi.fn() }));
beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe('production artifact inspection', () => {
  it('separates generated duration, selected range and action timing', () => {
    const artifact = { kind: 'SHOT_PLAN', content: {
      editRange: { startMs: 30_000, endMs: 32_000 }, generationDurationMs: 5_000, sourceRange: { startMs: 500, endMs: 2_500 },
      narrativePurpose: '看清人物选择', firstFrameBlocking: '左手空闲', generationTiming: [{ range: { startMs: 0, endMs: 2_500 }, action: '从凳面取垫再承托' }],
      action: '正常速度', camera: { primaryMove: '固定机位', framing: '中景', axisRule: '同侧' }, performance: '', dialogue: '', audio: '',
      startState: { characterStates: [], propStates: [], screenDirection: '' }, endState: { characterStates: [], propStates: [], screenDirection: '' },
    } } as unknown as ProductionArtifactV1;
    render(<ProductionArtifactContent artifact={artifact} />);
    expect(screen.getByText('母片 5s')).toBeVisible();
    expect(screen.getByText('取用 0.5s–2.5s')).toBeVisible();
    expect(screen.getByText('成片位置 30s–32s')).toBeVisible();
    expect(screen.getByText('从凳面取垫再承托')).toBeVisible();
  });
  it('shows read failures, allows retry, and closes without any mutation call', async () => {
    vi.mocked(apiJson).mockRejectedValueOnce(new Error('连接暂时中断')).mockResolvedValueOnce([]);
    const onClose = vi.fn();
    render(<ProductionArtifactViewer sessionId="session-1" artifactId="missing" title="S022 · 镜头方案" onClose={onClose} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('连接暂时中断');
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }));
    expect(await screen.findByText('未找到这份产物，请刷新制片进度后重试。')).toBeVisible();
    expect(apiJson).toHaveBeenCalledTimes(2);
    expect(vi.mocked(apiJson).mock.calls.every(([path, options]) => path === 'agent-sessions/session-1/artifacts' && !options?.method)).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: '关闭制片产物' }));
    expect(onClose).toHaveBeenCalledOnce();
  });
});
