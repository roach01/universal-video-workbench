import { afterEach, describe, expect, it, vi } from 'vitest';

const sdk = vi.hoisted(() => ({
  baseUrls: [] as Array<string | undefined>,
  setInput: vi.fn(),
  fromFile: vi.fn((filePath: string) => ({ filePath })),
  fromJson: vi.fn((workflow: unknown) => ({ json: workflow, setInput: sdk.setInput })),
  submit: vi.fn(),
  getJob: vi.fn(),
}));

vi.mock('@comfyorg/sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@comfyorg/sdk')>();
  return {
    ...actual,
    Comfy: class {
      workflows = { fromJson: sdk.fromJson };
      assets = { fromFile: sdk.fromFile };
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

  it('applies prompt and media invocation inputs to a cloned workflow template', async () => {
    sdk.submit.mockResolvedValue({ id: 'job-dynamic' });
    const service = new ComfyUiService(config as never);
    const workflow = { '10': { class_type: 'LoadImage', inputs: { image: 'default.png' } }, '20': { class_type: 'PrimitiveStringMultiline', inputs: { value: 'default prompt' } } };
    const promptBinding = { id: 'prompt', kind: 'prompt', nodeId: '20', inputName: 'value', label: '提示词', classType: 'PrimitiveStringMultiline', nodeTitle: 'Prompt', required: false } as const;
    const imageBinding = { id: 'image-1', kind: 'image', nodeId: '10', inputName: 'image', label: '参考图 1', classType: 'LoadImage', nodeTitle: '加载图像', required: false } as const;

    await service.submit('http://127.0.0.1:8189', workflow, {
      prompt: '新的提示词',
      promptBinding,
      assets: [{ binding: imageBinding, filePath: 'D:/tmp/reference.png' }],
    });

    expect(sdk.setInput).toHaveBeenNthCalledWith(1, '20', 'value', '新的提示词');
    expect(sdk.fromFile).toHaveBeenCalledWith('D:/tmp/reference.png');
    expect(sdk.setInput).toHaveBeenNthCalledWith(2, '10', 'image', { filePath: 'D:/tmp/reference.png' });
    expect(workflow['10'].inputs.image).toBe('default.png');
    expect(workflow['20'].inputs.value).toBe('default prompt');
  });

  it('reports a refused ComfyUI connection as unavailable instead of an uncertain submission', async () => {
    const cause = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:8189'), { code: 'ECONNREFUSED' });
    sdk.submit.mockRejectedValue(new TypeError('fetch failed', { cause }));
    const service = new ComfyUiService(config as never);

    await expect(service.submit('http://127.0.0.1:8189', { '1': { class_type: 'SaveVideo', inputs: {} } })).rejects.toMatchObject({
      code: 'COMFYUI_UNREACHABLE',
      message: '无法连接 ComfyUI 服务，请确认服务器已启动并可从后端访问',
    });
  });

  it('reports local workflow preparation errors before attempting submission', async () => {
    sdk.fromJson.mockImplementationOnce(() => { throw new Error('unsupported workflow shape'); });
    const service = new ComfyUiService(config as never);

    await expect(service.submit('http://127.0.0.1:8189', { invalid: true })).rejects.toMatchObject({
      code: 'COMFYUI_REQUEST_PREPARATION_FAILED',
      message: 'ComfyUI 请求整理失败：unsupported workflow shape',
    });
    expect(sdk.submit).not.toHaveBeenCalled();
  });

  it('keeps a connection reset during submission in manual review', async () => {
    const cause = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
    sdk.submit.mockRejectedValue(new TypeError('fetch failed', { cause }));
    const service = new ComfyUiService(config as never);

    await expect(service.submit('http://127.0.0.1:8189', { '1': { class_type: 'SaveVideo', inputs: {} } })).rejects.toMatchObject({
      name: 'ProviderSubmissionUncertainError',
      message: 'ComfyUI 提交结果不确定，禁止自动重提',
    });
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
