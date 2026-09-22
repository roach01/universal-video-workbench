import { afterEach, describe, expect, it, vi } from 'vitest';
import { AutoDlService } from '../src/providers/autodl.service.js';
import { ProviderSubmissionUncertainError } from '../src/providers/provider-errors.js';

const config = (overrides: Record<string, number> = {}) => ({
  getOrThrow: (key: string) => overrides[key] ?? ({
    AUTODL_REQUEST_TIMEOUT_MS: 1_000,
    AUTODL_JOB_TIMEOUT_MS: 5_000,
    AUTODL_POLL_INTERVAL_MS: 1,
    ASSET_VIDEO_MAX_BYTES: 1_000,
  } as Record<string, number>)[key],
});

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); });

const videoInput = { model: 'minimax_h3_lightx2v_v5_15s' as const, prompt: 'A box opens.', durationSeconds: 8, resolution: '768p横', imageUrls: [], audioUrls: [] };

function fakeTimeouts() {
  vi.useFakeTimers();
  vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException('Timed out', 'TimeoutError')), ms);
    return controller.signal;
  });
}

describe('AutoDlService', () => {
  it('keeps one submission open for a task receipt arriving after nine minutes', async () => {
    fakeTimeouts();
    const fetch = vi.fn((_url: string, init: RequestInit) => new Promise<Response>((resolve, reject) => {
      init.signal!.addEventListener('abort', () => reject(init.signal!.reason));
      setTimeout(() => resolve(new Response(JSON.stringify({ code: 'Success', data: { task_id: 'late-task' } }))), 9 * 60_000);
    }));
    vi.stubGlobal('fetch', fetch);
    const result = new AutoDlService(config() as never).submit('token', videoInput);
    const assertion = expect(result).resolves.toBe('late-task');
    await vi.advanceTimersByTimeAsync(9 * 60_000);
    await assertion;
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('stops a submission without a receipt at ten minutes without posting it again', async () => {
    fakeTimeouts();
    const fetch = vi.fn((_url: string, init: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init.signal!.addEventListener('abort', () => reject(init.signal!.reason));
    }));
    vi.stubGlobal('fetch', fetch);
    const settled = vi.fn();
    const result = new AutoDlService(config() as never).submit('token', videoInput).catch(error => { settled(); return error; });
    await vi.advanceTimersByTimeAsync(599_999);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toBeInstanceOf(ProviderSubmissionUncertainError);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('preserves a usable task receipt even when the provider uses another envelope code', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ code: 'Queued', data: { task_id: 'known-task' } }))));
    await expect(new AutoDlService(config() as never).submit('token', videoInput)).resolves.toBe('known-task');
  });

  it('reports a business rejection instead of claiming that submission succeeded', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ code: 'InvalidArgument', msg: 'duration exceeds workflow limit', request_id: 'request-1' }))));
    await expect(new AutoDlService(config() as never).submit('token', videoInput)).rejects.toMatchObject({
      code: 'AUTODL_REQUEST_REJECTED', message: expect.stringContaining('duration exceeds workflow limit'),
    });
  });

  it.each(['{"code":"Success","data":{}}', 'invalid json', 'null'])('keeps an unqueryable submission uncertain rather than inviting a new paid submission (%s)', async body => {
    const fetch = vi.fn().mockResolvedValue(new Response(body));
    vi.stubGlobal('fetch', fetch);
    await expect(new AutoDlService(config() as never).submit('token', videoInput)).rejects.toBeInstanceOf(ProviderSubmissionUncertainError);
    expect(fetch).toHaveBeenCalledOnce();
  });
  it('submits the exact workflow body and reads the task id', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ code: 'Success', data: { task_id: 'task-1' } }), { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    const service = new AutoDlService(config() as never);

    await expect(service.submit('token-1', {
      model: 'minimax_h3_image_audio_to_video_v2_15s', prompt: '两个人对话', durationSeconds: 15, resolution: '768p横',
      imageUrls: ['https://cdn.example.com/a.png'], audioUrls: ['https://cdn.example.com/a.wav'],
    })).resolves.toBe('task-1');

    expect(fetch).toHaveBeenCalledWith(expect.stringContaining('minimax_h3_image_audio_to_video_v2_15s'), expect.objectContaining({
      method: 'POST', headers: expect.objectContaining({ Authorization: 'token-1' }),
      body: JSON.stringify({ prompt: '两个人对话', duration: 15, resolution: '768p横', ref_image_0: 'https://cdn.example.com/a.png', ref_audio_0: 'https://cdn.example.com/a.wav' }),
    }));
  });

  it('submits the text-to-video workflow with its own size-labelled resolution', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ code: 'Success', data: { task_id: 'text-task' } }), { status: 200 }));
    vi.stubGlobal('fetch', fetch);

    await expect(new AutoDlService(config() as never).submit('token-1', {
      model: 'minimax_h3_z0901', prompt: '机械狗穿过斑马线', durationSeconds: 5, resolution: '768p竖(768*1344)', imageUrls: [], audioUrls: [],
    })).resolves.toBe('text-task');

    expect(fetch).toHaveBeenCalledWith(expect.stringContaining('minimax_h3_z0901'), expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ prompt: '机械狗穿过斑马线', duration: 5, resolution: '768p竖(768*1344)' }),
    }));
  });

  it('omits resolution when the node carries none', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ code: 'Success', data: { task_id: 'text-task' } }), { status: 200 }));
    vi.stubGlobal('fetch', fetch);

    await new AutoDlService(config() as never).submit('token-1', {
      model: 'minimax_h3_z0901', prompt: '机械狗穿过斑马线', durationSeconds: 5, resolution: undefined, imageUrls: [], audioUrls: [],
    });

    expect(JSON.parse(fetch.mock.calls[0]![1].body as string)).toEqual({ prompt: '机械狗穿过斑马线', duration: 5 });
  });

  it.each(['http://127.0.0.1/video.mp4', 'http://192.168.1.20/video.mp4', 'https://cdn.example.test/video.mp4'])('polls queued tasks until a result at %s is ready', async (resultUrl) => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ code: 'Success', data: { status: 'QUEUED', results: [] } }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ code: 'Success', data: { status: 'SUCCESS', results: [{ type: 'video', url: resultUrl }] } }), { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    const service = new AutoDlService(config() as never);

    await expect(service.waitForResult('token', 'task-1', async () => 'run')).resolves.toBe(resultUrl);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('sends full-reference endpoint instructions with the corresponding ordered Picture inputs', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ code: 'Success', data: { task_id: 'frame-task' } }), { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    const prompt = [
      'subject_definitions:', '<Picture 1> is the first frame of [Shot 1]. <Picture 2> is the last frame of [Shot 1].',
      'summary:', '[keyframe completion] Continue from <Picture 1> to <Picture 2>.',
      'retention_analysis:', '<Picture 1> ([Shot 1] first frame): fully_preserved. <Picture 2> ([Shot 1] last frame): fully_preserved.',
      'detailed_description:', '[Shot 1] The shot begins from <Picture 1>. The person walks through the doorway continuously and the shot ends on <Picture 2> at 15.00 seconds.',
      'overall_soundscape:', 'Footsteps.', 'non_diegetic_music:', 'N/A',
    ].join('\n');
    await new AutoDlService(config() as never).submit('test-token', {
      model: 'minimax_h3_lightx2v_v5_15s', prompt, durationSeconds: 15, resolution: '768p横',
      imageUrls: ['https://example.test/extracted-previous-tail.png', 'https://example.test/planned-ending.png'], audioUrls: [],
    });
    const body = JSON.parse(fetch.mock.calls[0]![1].body as string);
    expect(body).toEqual({ prompt, duration: 15, resolution: '768p横',
      ref_image_0: 'https://example.test/extracted-previous-tail.png', ref_image_1: 'https://example.test/planned-ending.png' });
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('continues querying a completed task until its delayed video URL appears', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ code: 'Success', data: { status: 'SUCCESS', results: [] } }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ code: 'Success', data: { status: 'SUCCESS', results: [{ type: 'video', url: 'https://1.1.1.1/video.mp4' }] } }), { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    const service = new AutoDlService(config() as never);

    await expect(service.waitForResult('token', 'task-1', async () => 'run')).resolves.toBe('https://1.1.1.1/video.mp4');
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('records the start of the missing-result wait once and accepts a result after nine minutes', async () => {
    vi.useFakeTimers();
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ code: 'Success', data: { status: 'SUCCESS', results: [] } }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ code: 'Success', data: { status: 'SUCCESS', results: [{ type: 'video', url: 'https://1.1.1.1/video.mp4' }] } }), { status: 200 }));
    const onCompletedWithoutResult = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('fetch', fetch);
    const service = new AutoDlService(config({ AUTODL_POLL_INTERVAL_MS: 9 * 60_000 }) as never);

    const result = service.waitForResult('token', 'task-1', async () => 'run', { onCompletedWithoutResult });
    const assertion = expect(result).resolves.toBe('https://1.1.1.1/video.mp4');
    await vi.advanceTimersByTimeAsync(9 * 60_000);
    await assertion;
    expect(onCompletedWithoutResult).toHaveBeenCalledOnce();
    expect(onCompletedWithoutResult).toHaveBeenCalledWith(expect.any(Date));
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('queries an expired completed task once before marking its missing video as failed', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ code: 'Success', data: { status: 'SUCCESS', results: [] } }), { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    const service = new AutoDlService(config({ AUTODL_JOB_TIMEOUT_MS: 5 }) as never);

    await expect(service.waitForResult('token', 'task-1', async () => 'run', {
      completedWithoutResultAt: new Date(Date.now() - 10 * 60_000 - 1),
    })).rejects.toMatchObject({ code: 'AUTODL_VIDEO_OUTPUT_MISSING' });
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('accepts a late video returned by the one startup query after the deadline', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      code: 'Success', data: { status: 'SUCCESS', results: [{ type: 'video', url: 'https://1.1.1.1/video.mp4' }] },
    }), { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    const service = new AutoDlService(config({ AUTODL_JOB_TIMEOUT_MS: 5 }) as never);

    await expect(service.waitForResult('token', 'task-1', async () => 'run', {
      completedWithoutResultAt: new Date(Date.now() - 10 * 60_000 - 1),
    })).resolves.toBe('https://1.1.1.1/video.mp4');
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('waits ten minutes for an empty successful result, retaining the original completion timestamp', async () => {
    vi.useFakeTimers();
    const completedAt = new Date();
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => new Response(JSON.stringify({ code: 'Success', data: { status: 'SUCCESS', results: [{ type: 'video', url: '' }] } })));
    vi.stubGlobal('fetch', fetch);
    const onCompletedWithoutResult = vi.fn();
    const settled = vi.fn();
    const result = new AutoDlService(config({ AUTODL_POLL_INTERVAL_MS: 60_000 }) as never)
      .waitForResult('token', 'task-1', async () => 'run', { onCompletedWithoutResult }).catch(error => { settled(); return error; });
    await vi.advanceTimersByTimeAsync(599_999);
    expect(settled).not.toHaveBeenCalled();
    expect(onCompletedWithoutResult).toHaveBeenCalledExactlyOnceWith(completedAt);
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toMatchObject({ code: 'AUTODL_VIDEO_OUTPUT_MISSING', message: expect.stringContaining('10 分钟') });
    expect(fetch.mock.calls.every(([, init]) => (init as RequestInit).method === 'GET')).toBe(true);
  });

  it('resumes the remaining grace period after restart rather than granting ten new minutes', async () => {
    vi.useFakeTimers();
    const completedWithoutResultAt = new Date(Date.now() - 9 * 60_000);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ code: 'Success', data: { status: 'SUCCESS', results: [] } }))));
    const onCompletedWithoutResult = vi.fn();
    const settled = vi.fn();
    const result = new AutoDlService(config({ AUTODL_POLL_INTERVAL_MS: 5_000 }) as never)
      .waitForResult('token', 'task-1', async () => 'run', { completedWithoutResultAt, onCompletedWithoutResult }).catch(error => { settled(); return error; });
    await vi.advanceTimersByTimeAsync(59_999);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toMatchObject({ code: 'AUTODL_VIDEO_OUTPUT_MISSING' });
    expect(onCompletedWithoutResult).not.toHaveBeenCalled();
  });

  it('honors cancellation while waiting for a delayed result', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ code: 'Success', data: { status: 'SUCCESS', results: [] } })));
    vi.stubGlobal('fetch', fetch);
    const control = vi.fn().mockResolvedValueOnce('run').mockResolvedValue('cancel');
    await expect(new AutoDlService(config() as never).waitForResult('token', 'task-1', control)).rejects.toThrow('RUN_INTERRUPTED');
    expect(fetch).toHaveBeenCalledOnce();
  });

  it.each([404, 408, 429, 502, 503, 504])('keeps polling the existing task through a transient HTTP %i query failure', async status => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response('{}', { status }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ code: 'Success', data: { status: 'SUCCESS', results: [{ type: 'video', url: 'https://example.test/result.mp4' }] } })));
    vi.stubGlobal('fetch', fetch);
    await expect(new AutoDlService(config() as never).waitForResult('token', 'task-1', async () => 'run')).resolves.toBe('https://example.test/result.mp4');
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls.every(([, init]) => init.method === 'GET')).toBe(true);
  });

  it.each([new DOMException('Timed out', 'TimeoutError'), new TypeError('terminated')])('keeps querying after the result response body is interrupted (%s)', async error => {
    const interrupted = new Response('{}');
    vi.spyOn(interrupted, 'json').mockRejectedValue(error);
    const fetch = vi.fn().mockResolvedValueOnce(interrupted)
      .mockResolvedValueOnce(new Response(JSON.stringify({ code: 'Success', data: { status: 'SUCCESS', results: [{ type: 'video', url: 'https://example.test/result.mp4' }] } })));
    vi.stubGlobal('fetch', fetch);
    await expect(new AutoDlService(config() as never).waitForResult('token', 'task-1', async () => 'run')).resolves.toBe('https://example.test/result.mp4');
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls.every(([, init]) => init.method === 'GET')).toBe(true);
  });

  it('retains uncertainty when the submission response body times out', async () => {
    const response = new Response('{}');
    vi.spyOn(response, 'json').mockRejectedValue(new DOMException('Timed out', 'TimeoutError'));
    const fetch = vi.fn().mockResolvedValue(response);
    vi.stubGlobal('fetch', fetch);
    await expect(new AutoDlService(config() as never).submit('token', videoInput)).rejects.toBeInstanceOf(ProviderSubmissionUncertainError);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('keeps querying after a temporary HTTP failure with an unreadable body', async () => {
    const response = new Response('', { status: 503 });
    vi.spyOn(response, 'text').mockRejectedValue(new TypeError('terminated'));
    const fetch = vi.fn().mockResolvedValueOnce(response)
      .mockResolvedValueOnce(new Response(JSON.stringify({ code: 'Success', data: { status: 'SUCCESS', results: [{ type: 'video', url: 'https://example.test/result.mp4' }] } })));
    vi.stubGlobal('fetch', fetch);
    await expect(new AutoDlService(config() as never).waitForResult('token', 'task-1', async () => 'run')).resolves.toBe('https://example.test/result.mp4');
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('stops querying when the provider explicitly reports a failed task', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ code: 'Success', data: { status: 'FAILED', message: 'workflow failed' } })));
    vi.stubGlobal('fetch', fetch);
    await expect(new AutoDlService(config() as never).waitForResult('token', 'task-1', async () => 'run')).rejects.toMatchObject({ code: 'AUTODL_TASK_FAILED' });
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('retries a transient status-query network failure without losing the submitted task', async () => {
    const fetch = vi.fn()
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValueOnce(new Response(JSON.stringify({ code: 'Success', data: { status: 'SUCCESS', results: [{ type: 'video', url: 'https://1.1.1.1/video.mp4' }] } }), { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    const service = new AutoDlService(config() as never);

    await expect(service.waitForResult('token', 'task-1', async () => 'run')).resolves.toBe('https://1.1.1.1/video.mp4');
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('does not prefix the documented raw Authorization token with Bearer', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response('{}', { status: 422 }));
    vi.stubGlobal('fetch', fetch);
    const service = new AutoDlService(config() as never);

    await expect(service.testConnection('raw-token')).resolves.toEqual({ ok: true, message: 'AutoDL Token 有效' });
    expect(fetch.mock.calls[0]?.[1]?.headers).toMatchObject({ Authorization: 'raw-token' });
  });
});
