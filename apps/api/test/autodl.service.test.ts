import { afterEach, describe, expect, it, vi } from 'vitest';
import { AutoDlService } from '../src/providers/autodl.service.js';

const config = (overrides: Record<string, number> = {}) => ({
  getOrThrow: (key: string) => overrides[key] ?? ({
    AUTODL_REQUEST_TIMEOUT_MS: 1_000,
    AUTODL_JOB_TIMEOUT_MS: 5_000,
    AUTODL_POLL_INTERVAL_MS: 1,
    ASSET_VIDEO_MAX_BYTES: 1_000,
  } as Record<string, number>)[key],
});

afterEach(() => vi.unstubAllGlobals());

describe('AutoDlService', () => {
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

  it('polls queued tasks until a video result is ready', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ code: 'Success', data: { status: 'QUEUED', results: [] } }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ code: 'Success', data: { status: 'SUCCESS', results: [{ type: 'video', url: 'https://127.0.0.1/video.mp4' }] } }), { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    const service = new AutoDlService(config() as never);

    await expect(service.waitForResult('token', 'task-1', async () => 'run')).rejects.toMatchObject({ code: 'AUTODL_RESULT_URL_REJECTED' });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('marks a completed task failed when its video URL is still missing', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ code: 'Success', data: { status: 'SUCCESS', results: [] } }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ code: 'Success', data: { status: 'SUCCESS', results: [{ type: 'video', url: 'https://1.1.1.1/video.mp4' }] } }), { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    const service = new AutoDlService(config() as never);

    await expect(service.waitForResult('token', 'task-1', async () => 'run')).rejects.toMatchObject({ code: 'AUTODL_VIDEO_OUTPUT_MISSING' });
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('records when a completed task first has no video result before failing it', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ code: 'Success', data: { status: 'SUCCESS', results: [] } }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ code: 'Success', data: { status: 'SUCCESS', results: [{ type: 'video', url: 'https://1.1.1.1/video.mp4' }] } }), { status: 200 }));
    const onCompletedWithoutResult = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('fetch', fetch);
    const service = new AutoDlService(config() as never);

    await expect(service.waitForResult('token', 'task-1', async () => 'run', { onCompletedWithoutResult })).rejects.toMatchObject({ code: 'AUTODL_VIDEO_OUTPUT_MISSING' });
    expect(onCompletedWithoutResult).toHaveBeenCalledOnce();
    expect(onCompletedWithoutResult).toHaveBeenCalledWith(expect.any(Date));
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('queries an expired completed task once before marking its missing video as failed', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ code: 'Success', data: { status: 'SUCCESS', results: [] } }), { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    const service = new AutoDlService(config({ AUTODL_JOB_TIMEOUT_MS: 5 }) as never);

    await expect(service.waitForResult('token', 'task-1', async () => 'run', {
      completedWithoutResultAt: new Date(Date.now() - 10_000),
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
      completedWithoutResultAt: new Date(Date.now() - 10_000),
    })).resolves.toBe('https://1.1.1.1/video.mp4');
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
