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
  it.each(['gpt-image-2.5', 'gpt-image-2.5-flare', 'gpt-image-2.5-sunburst'])('submits %s at 2K and high quality by default', async (model) => {
    const service = new ApiMartService({ getOrThrow: () => undefined } as never, {} as never);
    const connection = { id: 'provider-1', name: 'APIMart', protocol: 'apimart-async' as const, baseUrl: 'http://provider.test/v1', apiKey: 'test-key', model, models: [model], enabled: true };
    const node = canvasNodeSchema.parse({ id: 'image', type: 'generate.image', name: '图片', position: { x: 0, y: 0 }, config: { prompt: 'rainy city' } });
    if (node.type !== 'generate.image') throw new Error('Expected image node');

    await expect(service.submit({ prompt: node.config.prompt, size: node.config.size, resolution: node.config.resolution, imageReferences: ['https://r2.test/reference'] }, connection)).resolves.toBe('task-1');
    expect(submitted).toEqual({ model, prompt: 'rainy city', n: 1, size: '1:1', resolution: '2k', quality: 'high', image_urls: ['https://r2.test/reference'] });
  });

  it.each(['low', 'medium', 'xhigh', 'max', 'auto'] as const)('preserves explicit GPT Image 2.5 quality %s and resolution', async (quality) => {
    const service = new ApiMartService({ getOrThrow: () => undefined } as never, {} as never);
    const connection = { id: 'provider-1', name: 'APIMart', protocol: 'apimart-async' as const, baseUrl: 'http://provider.test/v1', apiKey: 'test-key', model: 'gpt-image-2.5', models: ['gpt-image-2.5'], enabled: true };
    await service.submit({ prompt: 'rainy city', size: '16:9', resolution: '4k', quality }, connection);
    expect(submitted).toEqual({ model: 'gpt-image-2.5', prompt: 'rainy city', n: 1, size: '16:9', resolution: '4k', quality });
  });

  it('submits exactly one gpt-image-2 image with only supported fields', async () => {
    const service = new ApiMartService({ getOrThrow: () => undefined } as never, {} as never);
    const connection = { id: 'provider-1', name: 'APIMart', protocol: 'apimart-async' as const, baseUrl: 'http://provider.test/v1', apiKey: 'test-key', model: 'gpt-image-2', models: ['gpt-image-2'], enabled: true };

    const taskId = await service.submit({ prompt: 'rainy city', size: '16:9', resolution: '2k', quality: 'max', imageReferences: ['https://r2.test/reference'] }, connection);

    expect(taskId).toBe('task-1');
    expect(submitted).toEqual({ model: 'gpt-image-2', prompt: 'rainy city', n: 1, size: '16:9', resolution: '2k', image_urls: ['https://r2.test/reference'] });
  });

  it('includes the upstream rejection text and a concrete solution', async () => {
    server.use(http.post('http://provider.test/v1/images/generations', () => HttpResponse.json({ error: { message: 'Invalid API key' } }, { status: 401 })));
    const service = new ApiMartService({ getOrThrow: () => undefined } as never, {} as never);
    const connection = { id: 'provider-1', name: 'Image Gateway', protocol: 'apimart-async' as const, baseUrl: 'http://provider.test/v1', apiKey: 'bad-key', model: 'gpt-image-2', models: ['gpt-image-2'], enabled: true };

    await expect(service.submit({ prompt: 'rainy city', size: '1:1', resolution: '1k' }, connection)).rejects.toMatchObject({
      code: 'APIMART_SUBMISSION_REJECTED',
      message: 'Image Gateway 提交生图任务失败（HTTP 401）：Invalid API key。解决办法：检查 API Key 是否正确、未过期，并确认请求地址属于该 Key 对应的平台。',
    });
  });

  it('downloads results from the exact APIMart storage hosts and rejects other hosts', async () => {
    const values = { ASSET_IMAGE_MAX_BYTES: 1024 * 1024 };
    const serverConfig = { getNetworkPolicies: () => Promise.resolve({ providers: { imageResultAllowedHosts: ['upload.apimart.ai', 'getapib.org'] } }) };
    const service = new ApiMartService({ getOrThrow: (key: keyof typeof values) => values[key] } as never, serverConfig as never);

    await expect(service.downloadResult('https://getapib.org/f/image/result.png')).resolves.toMatchObject({ mimeType: 'image/png' });
    await expect(service.downloadResult('https://getapib.org.evil.test/f/image/result.png')).rejects.toMatchObject({ code: 'APIMART_RESULT_URL_REJECTED' });
  });
});
