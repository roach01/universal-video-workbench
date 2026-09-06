import { afterEach, describe, expect, it, vi } from 'vitest';

const { apiJsonMock } = vi.hoisted(() => ({ apiJsonMock: vi.fn() }));
vi.mock('../lib/api', () => ({ apiJson: apiJsonMock }));

import { fetchMediaAssets, uploadMediaFiles, type MediaUploadProgress } from '../lib/assets';

class FakeXMLHttpRequest {
  status = 200;
  private progressListener?: (event: { lengthComputable: boolean; loaded: number; total: number }) => void;
  private listeners: Record<string, () => void> = {};
  readonly upload = {
    addEventListener: (_type: string, listener: (event: { lengthComputable: boolean; loaded: number; total: number }) => void) => {
      this.progressListener = listener;
    },
  };

  open() {}
  setRequestHeader() {}
  getResponseHeader(name: string) { return name.toLowerCase() === 'etag' ? 'real-etag' : null; }
  addEventListener(type: string, listener: () => void) { this.listeners[type] = listener; }
  send(file: File) {
    this.progressListener?.({ lengthComputable: true, loaded: file.size / 2, total: file.size });
    this.listeners.load?.();
  }
}

describe('uploadMediaFiles', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    apiJsonMock.mockReset();
  });

  it('reports real byte progress and verification phases', async () => {
    vi.stubGlobal('XMLHttpRequest', FakeXMLHttpRequest);
    const asset = {
      id: 'asset-1', kind: 'image', status: 'READY', originalName: 'frame.png', mimeType: 'image/png',
      size: '10', folderId: null, sourceProjectId: null, sourceType: 'UPLOAD', createdAt: new Date().toISOString(),
    };
    apiJsonMock.mockImplementation((path: string) => {
      if (path === 'assets/upload-intents') return Promise.resolve({ asset: { ...asset, status: 'UPLOADING' }, uploadUrl: 'https://r2.example/upload', requiredHeaders: { 'Content-Type': 'image/png' } });
      if (path.endsWith('/complete')) return Promise.resolve(asset);
      if (path.endsWith('/url')) return Promise.resolve({ url: 'https://r2.example/read' });
      throw new Error(`unexpected API path: ${path}`);
    });
    const progress: MediaUploadProgress[] = [];

    await uploadMediaFiles([new File(['0123456789'], 'frame.png', { type: 'image/png' })], {}, (event) => progress.push(event));

    expect(progress.map((event) => event.phase)).toEqual(['preparing', 'uploading', 'uploading', 'uploading', 'verifying', 'complete']);
    expect(progress.some((event) => event.loaded === 5 && event.percent === 50)).toBe(true);
    expect(progress.at(-1)).toMatchObject({ phase: 'complete', loaded: 10, total: 10, percent: 100 });
  });
});

describe('fetchMediaAssets', () => {
  afterEach(() => {
    apiJsonMock.mockReset();
  });

  it('passes the canvas project scope and cancellation signal to every page', async () => {
    const signal = new AbortController().signal;
    apiJsonMock.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 100 });
    await fetchMediaAssets({ projectId: 'current-project' }, signal);
    expect(apiJsonMock).toHaveBeenCalledWith('assets?projectId=current-project&page=1&pageSize=100', { signal });
  });

  it('does not create a per-asset request storm when the list could not sign previews', async () => {
    apiJsonMock.mockResolvedValue({ items: [{ id: 'asset-1', kind: 'image', originalName: '参考.png', sourceType: 'UPLOAD', folderId: null, mimeType: 'image/png', size: '42' }], total: 1, page: 1, pageSize: 100 });
    expect(await fetchMediaAssets()).toMatchObject([{ id: 'asset-1', name: '参考.png' }]);
    expect(apiJsonMock).toHaveBeenCalledOnce();
  });

  it('loads every page so older folder assets are not hidden by the 100 item page limit', async () => {
    const asset = (id: number, folderId: string | null = null) => ({
      id: `asset-${id}`,
      kind: id <= 31 ? 'video' : 'image',
      status: 'READY',
      originalName: `asset-${id}.png`,
      mimeType: id <= 31 ? 'video/mp4' : 'image/png',
      size: '10',
      folderId,
      sourceProjectId: null,
      sourceType: 'UPLOAD',
      createdAt: new Date(2026, 8, 3, 0, 0, id).toISOString(),
      accessUrl: `https://assets.example/asset-${id}`,
    });
    const firstPage = Array.from({ length: 100 }, (_, index) => asset(index + 1));
    const secondPage = Array.from({ length: 30 }, (_, index) => asset(index + 101, index < 3 ? 'characters' : null));
    apiJsonMock.mockImplementation((path: string) => {
      if (path === 'assets?page=1&pageSize=100') return Promise.resolve({ items: firstPage, total: 130, page: 1, pageSize: 100 });
      if (path === 'assets?page=2&pageSize=100') return Promise.resolve({ items: secondPage, total: 130, page: 2, pageSize: 100 });
      throw new Error(`unexpected API path: ${path}`);
    });

    const assets = await fetchMediaAssets();

    expect(assets).toHaveLength(130);
    expect(assets.filter((item) => item.folderId === 'characters')).toHaveLength(3);
    expect(assets.at(100)?.id).toBe('asset-101');
    expect(apiJsonMock).toHaveBeenCalledTimes(2);
  });
});
