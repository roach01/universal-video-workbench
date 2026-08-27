import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { ApiMartService } from '../src/providers/apimart.service.js';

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
  it('submits exactly one gpt-image-2 image with only supported fields', async () => {
    const values = { APIMART_BASE_URL: 'http://provider.test/v1', APIMART_API_KEY: 'test-key', APIMART_MODEL: 'gpt-image-2' };
    const service = new ApiMartService({ getOrThrow: (key: keyof typeof values) => values[key] } as never);

    const taskId = await service.submit({ prompt: 'rainy city', size: '16:9', resolution: '2k', imageReferences: ['https://r2.test/reference'] });

    expect(taskId).toBe('task-1');
    expect(submitted).toEqual({ model: 'gpt-image-2', prompt: 'rainy city', n: 1, size: '16:9', resolution: '2k', image_urls: ['https://r2.test/reference'] });
  });

  it('downloads results from the exact APIMart storage hosts and rejects other hosts', async () => {
    const values = { APIMART_RESULT_ALLOWED_HOSTS: ['upload.apimart.ai', 'getapib.org'], ASSET_IMAGE_MAX_BYTES: 1024 * 1024 };
    const service = new ApiMartService({ getOrThrow: (key: keyof typeof values) => values[key] } as never);

    await expect(service.downloadResult('https://getapib.org/f/image/result.png')).resolves.toMatchObject({ mimeType: 'image/png' });
    await expect(service.downloadResult('https://getapib.org.evil.test/f/image/result.png')).rejects.toMatchObject({ code: 'APIMART_RESULT_URL_REJECTED' });
  });
});
