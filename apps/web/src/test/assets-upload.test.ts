import { afterEach, describe, expect, it, vi } from 'vitest';

const { apiJsonMock } = vi.hoisted(() => ({ apiJsonMock: vi.fn() }));
vi.mock('../lib/api', () => ({ apiJson: apiJsonMock }));

import { uploadMediaFiles, type MediaUploadProgress } from '../lib/assets';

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
