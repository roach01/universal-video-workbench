import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { ApiMartService } from '../src/providers/apimart.service.js';
import { canvasNodeSchema } from '@uvb/contracts';

let submitted: unknown;
const server = setupServer(
  http.post('http://provider.test/v1/images/generations', async ({ request }) => {
    submitted = await request.json();
    return HttpResponse.json({ code: 200, data: [{ status: 'submitted', task_id: 'task-1' }] });
  }),
  http.get('https://getapib.org/f/image/result.png', () => new HttpResponse(
    Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'),
    { headers: { 'Content-Type': 'image/png' } },
  )),
);

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => { server.resetHandlers(); submitted = undefined; });
afterAll(() => server.close());

describe('ApiMartService', () => {
  it('submits URL and Data URL references directly in their original order', async () => {
    const referenceBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
    const service = new ApiMartService({ getOrThrow: () => undefined } as never);
    const connection = { id: 'provider-1', name: 'APIMart', protocol: 'apimart-async' as const, baseUrl: 'http://provider.test/v1', apiKey: 'test-key', model: 'gpt-image-2.5', models: ['gpt-image-2.5'], enabled: true };
    await service.submit({ prompt: 'rainy city', size: '16:9', resolution: '2k', imageReferences: ['https://r2.test/reference', `data:image/png;base64,${referenceBytes.toString('base64')}`] }, connection);
    expect(submitted).toMatchObject({ model: 'gpt-image-2.5-ext', version: 'flare', image_urls: ['https://r2.test/reference', `data:image/png;base64,${referenceBytes.toString('base64')}`] });
    expect(submitted).not.toHaveProperty('quality');
  });

  it('does not submit more than 16 reference images', async () => {
    const service = new ApiMartService({ getOrThrow: () => undefined } as never);
    const connection = { id: 'provider-1', name: 'APIMart', protocol: 'apimart-async' as const, baseUrl: 'http://provider.test/v1', apiKey: 'test-key', model: 'gpt-image-2.5-flare', models: ['gpt-image-2.5-flare'], enabled: true };
    await expect(service.submit({ prompt: 'rainy city', size: '16:9', resolution: '2k', imageReferences: Array(17).fill('https://r2.test/reference') }, connection)).rejects.toMatchObject({ code: 'TOO_MANY_REFERENCE_IMAGES' });
    expect(submitted).toBeUndefined();
  });

  it.each(['gpt-image-2.5-ext', 'gpt-image-2.5', 'gpt-image-2.5-flare', 'gpt-image-2.5-sunburst'])('routes %s to Ext at 2K with the correct version', async (model) => {
    const service = new ApiMartService({ getOrThrow: () => undefined } as never);
    const connection = { id: 'provider-1', name: 'APIMart', protocol: 'apimart-async' as const, baseUrl: 'http://provider.test/v1', apiKey: 'test-key', model, models: [model], enabled: true };
    const node = canvasNodeSchema.parse({ id: 'image', type: 'generate.image', name: '图片', position: { x: 0, y: 0 }, config: { prompt: 'rainy city' } });
    if (node.type !== 'generate.image') throw new Error('Expected image node');

    await expect(service.submit({ prompt: node.config.prompt, size: node.config.size, resolution: node.config.resolution, imageReferences: ['https://r2.test/reference'] }, connection)).resolves.toBe('task-1');
    expect(submitted).toEqual({ model: 'gpt-image-2.5-ext', version: model === 'gpt-image-2.5-sunburst' ? 'sunburst' : 'flare', prompt: 'rainy city', n: 1, size: '1:1', resolution: '2K', image_urls: ['https://r2.test/reference'] });
  });

  it.each(['low', 'medium', 'xhigh', 'max', 'auto'] as const)('drops unsupported legacy quality %s and preserves resolution', async (quality) => {
    const service = new ApiMartService({ getOrThrow: () => undefined } as never);
    const connection = { id: 'provider-1', name: 'APIMart', protocol: 'apimart-async' as const, baseUrl: 'http://provider.test/v1', apiKey: 'test-key', model: 'gpt-image-2.5', models: ['gpt-image-2.5'], enabled: true };
    await service.submit({ prompt: 'rainy city', size: '16:9', resolution: '4k', quality }, connection);
    expect(submitted).toEqual({ model: 'gpt-image-2.5-ext', version: 'flare', prompt: 'rainy city', n: 1, size: '16:9', resolution: '4K' });
  });

  it('routes older APIMart models to Ext and submits exactly one image per draw', async () => {
    const service = new ApiMartService({ getOrThrow: () => undefined } as never);
    const connection = { id: 'provider-1', name: 'APIMart', protocol: 'apimart-async' as const, baseUrl: 'http://provider.test/v1', apiKey: 'test-key', model: 'gpt-image-2', models: ['gpt-image-2'], enabled: true };

    const taskId = await service.submit({ prompt: 'rainy city', size: '16:9', resolution: '2k', quality: 'max', imageReferences: ['https://r2.test/reference'] }, connection);

    expect(taskId).toBe('task-1');
    expect(submitted).toEqual({ model: 'gpt-image-2.5-ext', version: 'flare', prompt: 'rainy city', n: 1, size: '16:9', resolution: '2K', image_urls: ['https://r2.test/reference'] });
  });

  it('includes the upstream rejection text and a concrete solution', async () => {
    server.use(http.post('http://provider.test/v1/images/generations', () => HttpResponse.json({ error: { message: 'Invalid API key' } }, { status: 401 })));
    const service = new ApiMartService({ getOrThrow: () => undefined } as never);
    const connection = { id: 'provider-1', name: 'Image Gateway', protocol: 'apimart-async' as const, baseUrl: 'http://provider.test/v1', apiKey: 'bad-key', model: 'gpt-image-2', models: ['gpt-image-2'], enabled: true };

    await expect(service.submit({ prompt: 'rainy city', size: '1:1', resolution: '1k' }, connection)).rejects.toMatchObject({
      code: 'APIMART_SUBMISSION_REJECTED',
      message: 'Image Gateway 提交生图任务失败（HTTP 401）：Invalid API key。解决办法：检查 API Key 是否正确、未过期，并确认请求地址属于该 Key 对应的平台。',
    });
  });

  it('reports model_not_found as a model configuration error even when upstream returns 503', async () => {
    server.use(http.post('http://provider.test/v1/images/generations', () => HttpResponse.json({ error: { code: 'model_not_found', message: 'Please wait and try again later.' } }, { status: 503 })));
    const service = new ApiMartService({ getOrThrow: () => undefined } as never);
    const connection = { id: 'provider-1', name: 'APIMart', protocol: 'apimart-async' as const, baseUrl: 'http://provider.test/v1', apiKey: 'test-key', model: 'missing-model', models: ['missing-model'], enabled: true };
    await expect(service.submit({ prompt: 'rainy city', size: '16:9', resolution: '2k' }, connection)).rejects.toMatchObject({
      code: 'IMAGE_PROVIDER_MODEL_UNAVAILABLE', message: expect.stringContaining('gpt-image-2.5-ext'),
    });
  });

  it.each(['https://cdn.example.test/result.png', 'http://192.168.1.20/result.png', 'http://127.0.0.1/result.png'])('downloads results from %s without host registration', async (resultUrl) => {
    const values = { ASSET_IMAGE_MAX_BYTES: 1024 * 1024 };
    const service = new ApiMartService({ getOrThrow: (key: keyof typeof values) => values[key] } as never);
    server.use(http.get(resultUrl, () => HttpResponse.redirect('https://getapib.org/f/image/result.png')));

    await expect(service.downloadResult(resultUrl)).resolves.toMatchObject({ mimeType: 'image/png' });
  });

  it('accepts the versioned 202 task response, selects Sunburst and polls the image result', async () => {
    server.use(http.post('http://provider.test/v1/images/generations', async ({ request }) => {
      expect(request.headers.get('X-APIMart-Response-Version')).toBe('2026-07-27');
      expect(request.headers.get('Idempotency-Key')).toMatch(/^[a-f0-9-]{36}$/);
      expect(await request.json()).toEqual({ model: 'gpt-image-2.5-ext', version: 'sunburst', prompt: 'rainy city', n: 1, size: 'auto', resolution: '1K' });
      return HttpResponse.json({ code: 202, data: { id: 'ext-task', object: 'generation.task', status: 'pending', poll_url: '/v1/tasks/ext-task' } }, { status: 202 });
    }), http.get('http://provider.test/v1/tasks/ext-task', () => HttpResponse.json({ code: 200, data: { status: 'completed', result: { images: [{ url: ['https://result.test/image.png'] }] } } })));
    const service = new ApiMartService({ getOrThrow: () => 1000 } as never);
    const connection = { id: 'provider-1', name: 'APIMart', protocol: 'apimart-async' as const, baseUrl: 'http://provider.test/v1', apiKey: 'test-key', model: 'gpt-image-2.5-ext', models: ['gpt-image-2.5-ext'], enabled: true };
    const task = await service.submit({ prompt: 'rainy city', size: '9:21', resolution: '1k', imageVersion: 'sunburst' }, connection);
    expect(task).toBe('ext-task');
    await expect(service.poll(task, undefined, connection)).resolves.toBe('https://result.test/image.png');
  });
});
