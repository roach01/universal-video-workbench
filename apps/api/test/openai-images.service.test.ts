import { afterEach, describe, expect, it, vi } from 'vitest';
import { OpenAiImagesService } from '../src/providers/openai-images.service.js';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zy8sAAAAASUVORK5CYII=', 'base64');

afterEach(() => vi.unstubAllGlobals());

describe('OpenAiImagesService', () => {
  it('uses the configured URL, key and model for an OpenAI Images compatible response', async () => {
    const request = vi.fn().mockResolvedValue(new Response(JSON.stringify({ data: [{ b64_json: png.toString('base64') }] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }));
    vi.stubGlobal('fetch', request);
    const service = new OpenAiImagesService({ getOrThrow: (key: string) => key === 'ASSET_IMAGE_MAX_BYTES' ? 1024 * 1024 : 30_000 } as never);

    const result = await service.generate({
      id: 'provider-1', name: 'Compatible Images', protocol: 'openai-images', baseUrl: 'https://images.example.test/v1',
      apiKey: 'sk-secret', apiKeyHint: '••••cret', models: ['image-v1'], enabled: true, model: 'image-v1',
    }, { prompt: 'a green cube', size: '16:9', resolution: '1k' });

    expect(result.mimeType).toBe('image/png');
    expect(request).toHaveBeenCalledOnce();
    const [url, options] = request.mock.calls[0]!;
    expect(url).toBe('https://images.example.test/v1/images/generations');
    expect(options.headers).toMatchObject({ Authorization: 'Bearer sk-secret' });
    expect(JSON.parse(String(options.body))).toMatchObject({ model: 'image-v1', prompt: 'a green cube', size: '1536x1024' });
  });

  it('uses the standard image edit shape when upstream references are present', async () => {
    const request = vi.fn().mockResolvedValue(new Response(JSON.stringify({ data: [{ b64_json: png.toString('base64') }] }), { status: 200 }));
    vi.stubGlobal('fetch', request);
    const service = new OpenAiImagesService({ getOrThrow: (key: string) => key === 'ASSET_IMAGE_MAX_BYTES' ? 1024 * 1024 : 30_000 } as never);
    const reference = `data:image/png;base64,${png.toString('base64')}`;

    await service.generate({
      id: 'provider-1', name: 'Compatible Images', protocol: 'openai-images', baseUrl: 'https://images.example.test/v1',
      apiKey: 'sk-secret', apiKeyHint: '••••cret', models: ['image-v1'], enabled: true, model: 'image-v1',
    }, { prompt: 'keep the subject', size: '1:1', resolution: '1k', imageReferences: [reference] });

    expect(request.mock.calls[0]?.[0]).toBe('https://images.example.test/v1/images/edits');
    expect(JSON.parse(String(request.mock.calls[0]?.[1].body))).toMatchObject({ images: [{ image_url: reference }] });
  });

  it.each(['https://cdn.example.test/result.png', 'http://192.168.1.20/result.png', 'http://[::1]/result.png'])('downloads results from %s without host registration', async (resultUrl) => {
    const request = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: [{ url: resultUrl }] }), { status: 200 }))
      .mockResolvedValueOnce(new Response(png, { status: 200, headers: { 'content-type': 'image/png' } }));
    vi.stubGlobal('fetch', request);
    const service = new OpenAiImagesService(
      { getOrThrow: (key: string) => key === 'ASSET_IMAGE_MAX_BYTES' ? 1024 * 1024 : 30_000 } as never,
    );

    await expect(service.generate({
      id: 'provider-1', name: 'Compatible Images', protocol: 'openai-images', baseUrl: 'https://images.example.test/v1',
      apiKey: 'sk-secret', apiKeyHint: '••••cret', models: ['image-v1'], enabled: true, model: 'image-v1',
    }, { prompt: 'a green cube', size: '1:1', resolution: '1k' })).resolves.toMatchObject({ kind: 'complete', mimeType: 'image/png', body: new Uint8Array(png) });
    expect(request).toHaveBeenCalledTimes(2);
    expect(String(request.mock.calls[1]![0])).toBe(resultUrl);
  });
});
