import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { requestCanvasArtifactArchive } from '../lib/assets';

const { apiFetchMock } = vi.hoisted(() => ({ apiFetchMock: vi.fn() }));

vi.mock('../lib/api', () => ({
  apiFetch: apiFetchMock,
  apiJson: vi.fn(),
}));

describe('canvas artifact archive download', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    apiFetchMock.mockReset();
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: vi.fn(() => 'blob:canvas-artifacts') });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('uses the server filename and releases the object URL', async () => {
    apiFetchMock.mockResolvedValue(new Response(new Blob(['zip']), {
      headers: {
        'content-disposition': "attachment; filename*=UTF-8''%E9%BB%98%E8%AE%A4%E5%9C%BA%E6%99%AF-%E5%85%A8%E9%83%A8%E4%BA%A7%E7%89%A9.zip",
        'content-type': 'application/zip',
      },
    }));
    let downloadedAs = '';
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function captureDownload(this: HTMLAnchorElement) {
      downloadedAs = this.download;
    });

    await requestCanvasArtifactArchive('canvas 1', '备用场景');

    expect(apiFetchMock).toHaveBeenCalledWith('runs/artifacts/archive?canvasId=canvas%201');
    expect(downloadedAs).toBe('默认场景-全部产物.zip');
    expect(URL.createObjectURL).toHaveBeenCalledOnce();
    vi.runAllTimers();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:canvas-artifacts');
  });
});
