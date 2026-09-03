import { afterEach, describe, expect, it, vi } from 'vitest';
import { fileURLToPath } from 'node:url';

const sdk = vi.hoisted(() => ({
  baseUrls: [] as Array<string | undefined>,
  setInput: vi.fn(),
  fromFile: vi.fn((filePath: string) => ({ filePath })),
  fromJson: vi.fn((workflow: unknown) => ({ json: workflow, setInput: sdk.setInput })),
  submit: vi.fn(),
  getJob: vi.fn(),
}));

const nativeSdk = vi.hoisted(() => ({
  urls: [] as string[],
  queuePrompt: vi.fn(),
  fetchApi: vi.fn(),
  getQueue: vi.fn(),
  interrupt: vi.fn(),
  deleteItem: vi.fn(),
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

vi.mock('@stable-canvas/comfyui-client', () => ({
  HttpError: class HttpError extends Error {
    constructor(message: string, public status: number) { super(message); }
  },
  Client: class {
    constructor({ api_host, api_base, ssl }: { api_host: string; api_base: string; ssl: boolean }) { nativeSdk.urls.push(`${ssl ? 'https' : 'http'}://${api_host}${api_base}`); }
    queuePrompt = nativeSdk.queuePrompt;
    fetchApi = nativeSdk.fetchApi;
    getQueue = nativeSdk.getQueue;
    interrupt = nativeSdk.interrupt;
    deleteItem = nativeSdk.deleteItem;
  },
}));

import { ComfyUiService } from '../src/providers/comfyui.service.js';

const config = {
  getOrThrow: (key: string) => key === 'COMFYUI_CONTROL_INTERVAL_MS' ? 10 : key === 'COMFYUI_REQUEST_TIMEOUT_MS' ? 1_000 : 10_000,
};

function response(status: number, body = ''): Response {
  return body
    ? new Response(body, { status, headers: { 'content-type': 'application/json' } })
    : new Response(null, { status });
}

function useV2Endpoint(): void {
  vi.stubGlobal('fetch', vi.fn(async () => response(200, '{"status":"ok"}')));
}

function useNativeEndpoint(): void {
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
    const url = String(input);
    if (url.endsWith('/api/v2/health')) return response(404);
    if (url.endsWith('/system_stats')) return response(200, '{"system":{}}');
    if (url.endsWith('/upload/image')) return response(200, '{"name":"reference.png","subfolder":"frameflow","type":"input"}');
    throw new Error(`Unexpected probe: ${url}`);
  }));
}

describe('ComfyUiService', () => {
  afterEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    sdk.baseUrls.length = 0;
    nativeSdk.urls.length = 0;
    sdk.submit.mockReset();
    sdk.getJob.mockReset();
    sdk.fromFile.mockReset().mockImplementation((filePath: string) => ({ filePath }));
    sdk.fromJson.mockReset().mockImplementation((workflow: unknown) => ({ json: workflow, setInput: sdk.setInput }));
    nativeSdk.queuePrompt.mockReset();
    nativeSdk.fetchApi.mockReset();
    nativeSdk.getQueue.mockReset();
    nativeSdk.interrupt.mockReset();
    nativeSdk.deleteItem.mockReset();
    delete process.env.COMFY_BASE_URL;
  });

  it('constructs the official SDK against the selected server and restores process configuration', async () => {
    useV2Endpoint();
    sdk.submit.mockResolvedValue({ id: 'job-1' });
    const service = new ComfyUiService(config as never);

    await expect(service.submit('http://127.0.0.1:8189', { '1': { class_type: 'SaveVideo', inputs: {} } })).resolves.toBe('job-1');

    expect(sdk.baseUrls).toEqual(['http://127.0.0.1:8189']);
    expect(process.env.COMFY_BASE_URL).toBeUndefined();
    expect(sdk.fromJson).toHaveBeenCalledWith({ '1': { class_type: 'SaveVideo', inputs: {} } });
  });

  it('applies prompt and media invocation inputs to a cloned workflow template', async () => {
    useV2Endpoint();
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

  it('uses a fresh seed on every submission while keeping the saved workflow fixed', async () => {
    useV2Endpoint();
    sdk.submit.mockResolvedValue({ id: 'job-seeded' });
    const random = vi.spyOn(Math, 'random').mockReturnValueOnce(0.1).mockReturnValueOnce(0.2);
    const service = new ComfyUiService(config as never);
    const workflow = { '129': { class_type: 'RandomNoise', inputs: { noise_seed: 42 } } };

    await service.submit('http://127.0.0.1:8189', workflow);
    await service.submit('http://127.0.0.1:8189', workflow);

    const first = (sdk.fromJson.mock.calls[0]?.[0] as typeof workflow)['129'].inputs.noise_seed;
    const second = (sdk.fromJson.mock.calls[1]?.[0] as typeof workflow)['129'].inputs.noise_seed;
    expect(first).not.toBe(42);
    expect(second).not.toBe(42);
    expect(first).not.toBe(second);
    expect(workflow['129'].inputs.noise_seed).toBe(42);
    random.mockRestore();
  });

  it('returns the submitted seed map and reuses an exact seed for replay', async () => {
    useV2Endpoint();
    sdk.submit.mockResolvedValue({ id: 'job-replay' });
    const service = new ComfyUiService(config as never);
    const workflow = { '129': { class_type: 'RandomNoise', inputs: { noise_seed: 42 } } };

    await expect(service.submitWithSeedInfo('http://127.0.0.1:8189', workflow, {
      prompt: '', assets: [], seedValues: [{ nodeId: '129', inputName: 'noise_seed', value: 987654321 }],
    })).resolves.toEqual({
      taskId: 'job-replay',
      seeds: [{ nodeId: '129', inputName: 'noise_seed', value: 987654321 }],
    });

    expect((sdk.fromJson.mock.calls[0]?.[0] as typeof workflow)['129'].inputs.noise_seed).toBe(987654321);
    expect(workflow['129'].inputs.noise_seed).toBe(42);
    await expect(service.submitWithSeedInfo('http://127.0.0.1:8189', workflow, {
      prompt: '', assets: [], seedValues: [{ nodeId: 'missing', inputName: 'noise_seed', value: 1 }],
    })).rejects.toMatchObject({ code: 'COMFYUI_REPLAY_SEED_MISMATCH' });
  });

  it('reports a refused ComfyUI connection as unavailable instead of an uncertain submission', async () => {
    useV2Endpoint();
    const cause = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:8189'), { code: 'ECONNREFUSED' });
    sdk.submit.mockRejectedValue(new TypeError('fetch failed', { cause }));
    const service = new ComfyUiService(config as never);

    await expect(service.submit('http://127.0.0.1:8189', { '1': { class_type: 'SaveVideo', inputs: {} } })).rejects.toMatchObject({
      code: 'COMFYUI_UNREACHABLE',
      message: '无法连接 ComfyUI 服务，请确认服务器已启动并可从后端访问',
    });
  });

  it('reports local workflow preparation errors before attempting submission', async () => {
    useV2Endpoint();
    sdk.fromJson.mockImplementationOnce(() => { throw new Error('unsupported workflow shape'); });
    const service = new ComfyUiService(config as never);

    await expect(service.submit('http://127.0.0.1:8189', { invalid: true })).rejects.toMatchObject({
      code: 'COMFYUI_REQUEST_PREPARATION_FAILED',
      message: 'ComfyUI 请求整理失败：unsupported workflow shape',
    });
    expect(sdk.submit).not.toHaveBeenCalled();
  });

  it('keeps a connection reset during submission in manual review', async () => {
    useV2Endpoint();
    const cause = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
    sdk.submit.mockRejectedValue(new TypeError('fetch failed', { cause }));
    const service = new ComfyUiService(config as never);

    await expect(service.submit('http://127.0.0.1:8189', { '1': { class_type: 'SaveVideo', inputs: {} } })).rejects.toMatchObject({
      name: 'ProviderSubmissionUncertainError',
      message: expect.stringContaining('ComfyUI 提交结果不确定：fetch failed；socket hang up'),
    });
  });

  it('rechecks the live ComfyUI allowlist before an existing configuration runs', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const serverConfig = { getNetworkPolicies: () => Promise.resolve({ providers: { comfyUiAllowedHosts: ['allowed.example.test'] } }) };
    const service = new ComfyUiService(config as never, serverConfig as never);

    await expect(service.submit('https://removed.example.test', { '1': { class_type: 'SaveVideo', inputs: {} } })).rejects.toMatchObject({
      code: 'COMFYUI_HOST_REJECTED',
      message: expect.stringContaining('已不在允许列表'),
    });
    expect(fetch).not.toHaveBeenCalled();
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

  it('detects a native ComfyUI server and submits through the native client', async () => {
    useNativeEndpoint();
    nativeSdk.queuePrompt.mockResolvedValue({ prompt_id: 'prompt-1', number: 1 });
    const service = new ComfyUiService(config as never);

    await expect(service.submit('http://127.0.0.1:8188', { '1': { class_type: 'SaveVideo', inputs: {} } }, { prompt: '生成视频', assets: [] })).resolves.toBe('native:prompt-1');

    expect(nativeSdk.urls).toEqual(['http://127.0.0.1:8188']);
    expect(nativeSdk.queuePrompt).toHaveBeenCalledWith(0, { prompt: { '1': { class_type: 'SaveVideo', inputs: {} } }, workflow: {} });
    expect(sdk.submit).not.toHaveBeenCalled();
  });

  it('uploads native inputs and injects the returned ComfyUI filename', async () => {
    useNativeEndpoint();
    nativeSdk.queuePrompt.mockResolvedValue({ prompt_id: 'prompt-assets', number: 2 });
    const service = new ComfyUiService(config as never);
    const workflow = { '10': { class_type: 'LoadImage', inputs: { image: 'default.png' } }, '20': { class_type: 'PrimitiveStringMultiline', inputs: { value: 'default prompt' } } };
    const promptBinding = { id: 'prompt', kind: 'prompt', nodeId: '20', inputName: 'value', label: '提示词', classType: 'PrimitiveStringMultiline', nodeTitle: 'Prompt', required: false } as const;
    const imageBinding = { id: 'image-1', kind: 'image', nodeId: '10', inputName: 'image', label: '参考图 1', classType: 'LoadImage', nodeTitle: '加载图像', required: false } as const;

    await service.submit('http://127.0.0.1:8188', workflow, {
      prompt: '新的提示词',
      promptBinding,
      assets: [{ binding: imageBinding, filePath: fileURLToPath(import.meta.url) }],
    });

    expect(fetch).toHaveBeenCalledWith('http://127.0.0.1:8188/upload/image', expect.objectContaining({ method: 'POST', body: expect.any(FormData) }));
    expect(nativeSdk.queuePrompt).toHaveBeenCalledWith(0, {
      prompt: {
        '10': { class_type: 'LoadImage', inputs: { image: 'frameflow/reference.png' } },
        '20': { class_type: 'PrimitiveStringMultiline', inputs: { value: '新的提示词' } },
      },
      workflow: {},
    });
    expect(workflow['10'].inputs.image).toBe('default.png');
  });

  it('polls a native task and exposes video history outputs', async () => {
    nativeSdk.fetchApi.mockResolvedValue(response(200, JSON.stringify({
      'prompt-2': {
        status: { completed: true, status_str: 'success', messages: [] },
        outputs: {
          '99': { gifs: [{ filename: 'result.mp4', subfolder: 'videos', type: 'output', format: 'video/h264-mp4' }] },
        },
      },
    })));
    const service = new ComfyUiService(config as never);

    const outputs = await service.waitForVideos('http://127.0.0.1:8188', 'native:prompt-2', async () => 'run');

    expect(outputs).toHaveLength(1);
    expect(outputs[0]).toMatchObject({ name: 'result.mp4', mimeType: 'video/mp4' });
    expect(nativeSdk.fetchApi).toHaveBeenCalledWith('/history/prompt-2', { cache: 'no-store' });
  });

  it('surfaces the native ComfyUI execution error when failed history is not marked completed', async () => {
    nativeSdk.fetchApi.mockResolvedValue(response(200, JSON.stringify({
      'prompt-failed': {
        status: { completed: false, status_str: 'error', messages: [['execution_error', { exception_message: '模型文件不存在', node_id: '42' }]] },
        outputs: {},
      },
    })));
    const fastConfig = {
      getOrThrow: (key: string) => key === 'COMFYUI_CONTROL_INTERVAL_MS' ? 1 : key === 'COMFYUI_JOB_TIMEOUT_MS' ? 25 : 1_000,
    };
    const service = new ComfyUiService(fastConfig as never);

    await expect(service.waitForVideos('http://127.0.0.1:8188', 'native:prompt-failed', async () => 'run')).rejects.toMatchObject({
      code: 'COMFYUI_TASK_FAILED',
      message: 'ComfyUI 工作流执行失败：模型文件不存在',
    });
  });

  it('reports an unreachable ComfyUI host before attempting a paid submission', async () => {
    const cause = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:8188'), { code: 'ECONNREFUSED' });
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed', { cause }); }));
    const service = new ComfyUiService(config as never);

    await expect(service.submit('http://127.0.0.1:8188', { '1': { class_type: 'SaveVideo', inputs: {} } })).rejects.toMatchObject({
      code: 'COMFYUI_UNREACHABLE',
    });
    expect(sdk.submit).not.toHaveBeenCalled();
    expect(nativeSdk.queuePrompt).not.toHaveBeenCalled();
  });

  it('reports an address that is neither native ComfyUI nor API v2 before submission', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => response(404)));
    const service = new ComfyUiService(config as never);

    await expect(service.submit('http://127.0.0.1:8188', { '1': { class_type: 'SaveVideo', inputs: {} } })).rejects.toMatchObject({
      code: 'COMFYUI_ENDPOINT_INCOMPATIBLE',
    });
    expect(sdk.submit).not.toHaveBeenCalled();
    expect(nativeSdk.queuePrompt).not.toHaveBeenCalled();
  });
});
