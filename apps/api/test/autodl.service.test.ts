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
