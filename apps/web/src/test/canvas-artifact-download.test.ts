import { beforeEach, describe, expect, it, vi } from 'vitest';
import { requestCanvasArtifactArchive } from '../lib/assets';

const { apiJsonMock } = vi.hoisted(() => ({ apiJsonMock: vi.fn() }));

vi.mock('../lib/api', () => ({
  apiJson: apiJsonMock,
  resolveApiUrl: (path: string) => `http://localhost:55000/api/v1/${path}`,
}));

describe('canvas artifact archive download', () => {
  beforeEach(() => {
    apiJsonMock.mockReset();
  });

  it('starts a native browser download without buffering the ZIP as a Blob', async () => {
    apiJsonMock.mockResolvedValue({ url: 'runs/artifacts/archive-download/signed-token', expiresIn: 300 });
    let downloadedFrom = '';
    let downloadedAs = '';
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function captureDownload(this: HTMLAnchorElement) {
      downloadedFrom = this.href;
      downloadedAs = this.download;
    });

    await requestCanvasArtifactArchive('canvas 1', '备用场景');

    expect(apiJsonMock).toHaveBeenCalledWith('runs/artifacts/archive-url?canvasId=canvas%201');
    expect(downloadedFrom).toBe('http://localhost:55000/api/v1/runs/artifacts/archive-download/signed-token');
    expect(downloadedAs).toBe('备用场景-全部产物.zip');
  });
});
