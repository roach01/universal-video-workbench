import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import type { ProductionArtifactV1 } from '@uvb/contracts';
import ProductionShotLibrary, { productionShotRows } from '../components/ProductionShotLibrary';
import { apiJson } from '../lib/api';
vi.mock('../lib/api', () => ({ apiJson: vi.fn() }));
beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });
const artifacts = [
  { id: 'edit', kind: 'EDIT_PLAN', artifactVersion: 3, content: { shots: ['S001', 'S002', 'S003'].map((shotId, i) => ({ shotId, range: { startMs: i * 2000, endMs: (i + 1) * 2000 }, entryReason: `切入${shotId}` })) } },
  { id: 'old', kind: 'SHOT_PLAN', artifactVersion: 1, status: 'INVALIDATED', content: { shotId: 'S001', narrativePurpose: '旧版本' } },
  { id: 'retained', kind: 'SHOT_PLAN', artifactVersion: 2, status: 'INVALIDATED', content: { shotId: 'S001', generationDurationMs: 6000, narrativePurpose: '待复核的原稿仍然可见' } },
  { id: 'current', contentHash: 'hash-current', kind: 'SHOT_PLAN', artifactVersion: 1, status: 'ACCEPTED', content: { shotId: 'S002', generationDurationMs: 5000, narrativePurpose: '当前通过的分镜' } },
] as unknown as ProductionArtifactV1[];

it('shows the complete edit order, latest retained originals and unwritten slots', async () => {
  expect(productionShotRows([...artifacts].reverse()).map(row => [row.id, row.artifact?.id])).toEqual([['S001', 'retained'], ['S002', 'current'], ['S003', undefined]]);
  vi.mocked(apiJson).mockImplementation(async path => path.endsWith('/reviews') ? [{ targetArtifactId: 'current', targetContentHash: 'hash-current', verdict: 'PASS', createdAt: '2026-09-06T00:00:00Z' }] : artifacts);
  const close = vi.fn();
  render(<ProductionShotLibrary sessionId="session-1" reviewVerdicts={{}} onClose={close} />);
  expect(await screen.findByText('2 / 3 镜已有原稿 · 1 镜待复核')).toBeVisible();
  expect(screen.getByRole('button', { name: '查看 S001 分镜' })).toBeVisible();
  expect(screen.getByText('待复核的原稿仍然可见')).toBeVisible();
  expect(screen.queryByText('旧版本')).not.toBeInTheDocument();
  expect(screen.getByText('已采纳 · 文本评审通过')).toBeVisible();
  expect(screen.getByText('5s')).toBeVisible();
  expect(screen.getAllByText('2s')).toHaveLength(3);
  expect(screen.getByText('≥5s · 待规划')).toBeVisible();
  expect(screen.getByText('待编写')).toBeVisible();
  expect(apiJson).toHaveBeenCalledWith('agent-sessions/session-1/artifacts', expect.objectContaining({ signal: expect.any(AbortSignal) }));
  fireEvent.click(screen.getByRole('button', { name: '关闭全部分镜' }));
  expect(close).toHaveBeenCalledOnce();
});

it('shows accepted artifacts without requiring an optional text review', async () => {
  vi.mocked(apiJson).mockImplementation(async path => path.endsWith('/reviews') ? [] : artifacts);
  render(<ProductionShotLibrary sessionId="session-1" reviewVerdicts={{}} onClose={vi.fn()} />);
  expect(await screen.findByText('已采纳')).toBeVisible();
  expect(screen.queryByText(/待评审|未通过独立评审/)).not.toBeInTheDocument();
});
