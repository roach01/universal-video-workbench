import { afterEach, describe, expect, it, vi } from 'vitest';

const sdk = vi.hoisted(() => ({
  baseUrls: [] as Array<string | undefined>,
  fromJson: vi.fn((workflow: unknown) => workflow),
  submit: vi.fn(),
  getJob: vi.fn(),
}));

vi.mock('@comfyorg/sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@comfyorg/sdk')>();
  return {
    ...actual,
    Comfy: class {
      workflows = { fromJson: sdk.fromJson };
      jobs = { get: sdk.getJob };
      constructor() { sdk.baseUrls.push(process.env.COMFY_BASE_URL); }
      submit = sdk.submit;
    },
  };
});

import { ComfyUiService } from '../src/providers/comfyui.service.js';

const config = {
  getOrThrow: (key: string) => key === 'COMFYUI_CONTROL_INTERVAL_MS' ? 10 : 10_000,
};

describe('ComfyUiService', () => {
  afterEach(() => {
    vi.clearAllMocks();
    sdk.baseUrls.length = 0;
    delete process.env.COMFY_BASE_URL;
  });

  it('constructs the official SDK against the selected server and restores process configuration', async () => {
    sdk.submit.mockResolvedValue({ id: 'job-1' });
    const service = new ComfyUiService(config as never);

    await expect(service.submit('http://127.0.0.1:8189', { '1': { class_type: 'SaveVideo', inputs: {} } })).resolves.toBe('job-1');

    expect(sdk.baseUrls).toEqual(['http://127.0.0.1:8189']);
    expect(process.env.COMFY_BASE_URL).toBeUndefined();
    expect(sdk.fromJson).toHaveBeenCalledWith({ '1': { class_type: 'SaveVideo', inputs: {} } });
  });

  it('resumes an existing job and exposes only video outputs', async () => {
    const saveTo = vi.fn().mockResolvedValue('saved');
    sdk.getJob.mockResolvedValue({
      result: vi.fn().mockResolvedValue(undefined),
      outputs: [
        { type: 'image', contentType: 'image/png', name: 'preview.png', sizeBytes: 10, toFile: vi.fn() },
        { type: 'video', contentType: 'video/mp4', name: 'result.mp4', sizeBytes: 42, toFile: saveTo },
      ],
    });
    const service = new ComfyUiService(config as never);

    const outputs = await service.waitForVideos('http://127.0.0.1:8189', 'job-1', async () => 'run');

    expect(outputs).toHaveLength(1);
    expect(outputs[0]).toMatchObject({ name: 'result.mp4', mimeType: 'video/mp4', sizeBytes: 42 });
    await outputs[0]!.saveTo('D:/tmp/result.mp4');
    expect(saveTo).toHaveBeenCalledWith('D:/tmp/result.mp4');
  });
});
