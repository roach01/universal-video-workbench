import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { CanvasAudioService, audioAnalysisSchema } from '../src/canvas-agent/canvas-audio.service.js';
import { TextProviderService } from '../src/providers/text-provider.service.js';
import { mediaCommand } from '../src/assets/media-processing.service.js';

describe('canvas audio analysis', () => {
  let directory: string | undefined;
  let server: Server | undefined;
  afterEach(async () => {
    if (server) await new Promise<void>((resolve, reject) => server!.close(error => error ? reject(error) : resolve()));
    server = undefined;
    if (directory) await rm(directory, { recursive: true, force: true });
    directory = undefined;
  });

  async function setup(duration = 4) {
    directory = await mkdtemp(path.join(os.tmpdir(), 'uvb-audio-test-'));
    const sourcePath = path.join(directory, 'source.wav');
    await mediaCommand('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `sine=frequency=440:sample_rate=8000:duration=${duration}`, sourcePath]);
    const source = { id: 'audio', kind: 'AUDIO', size: (await stat(sourcePath)).size };
    const prisma = { asset: { findFirst: vi.fn().mockResolvedValue(source) } };
    const assets = { materializeReadyAssets: vi.fn(async () => [{ filePath: sourcePath }]) };
    const configs = { list: vi.fn().mockResolvedValue([{ id: 'provider', models: [{ id: 'audio-model', supportsAudio: true }] }]) };
    const defaults = { get: vi.fn().mockResolvedValue({ text: null }) };
    const provider = { generate: vi.fn().mockResolvedValue({ text: '持续的单音，无人声。', configName: '测试音频服务' }) };
    const service = new CanvasAudioService(prisma as never, assets as never, configs as never, defaults as never, provider as never);
    return { sourcePath, prisma, assets, configs, defaults, provider, service };
  }

  it('sends playable audio bytes in an actual compatible HTTP request and reports the measured selection', async () => {
    const app = await setup();
    let body: any;
    server = createServer(async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      body = JSON.parse(Buffer.concat(chunks).toString());
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ choices: [{ message: { content: '持续的单音，无人声。' } }] }));
    });
    await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    const providerConfig = { id: 'provider', userId: 'user', kind: 'openai-compatible', name: '测试音频服务', baseUrl: `http://127.0.0.1:${port}/v1`, discoveredModels: ['audio-model'], manualModels: [], audioModelIds: ['audio-model'] };
    const provider = new TextProviderService({ textProviderConfig: { findFirst: vi.fn().mockResolvedValue(providerConfig) } } as never, { decrypt: () => 'test-only' } as never, {} as never);
    const service = new CanvasAudioService(app.prisma as never, app.assets as never, app.configs as never, app.defaults as never, provider);
    const result = await service.analyze('user', audioAnalysisSchema.parse({ assetId: 'audio', startMs: 1000, endMs: 3000 }));
    expect(result).toMatchObject({ sourceDurationMs: 4000, startMs: 1000, endMs: 3000, complete: false, nextStartMs: 3000, analysis: '持续的单音，无人声。' });
    expect(app.prisma.asset.findFirst).toHaveBeenCalledWith({ where: { id: 'audio', userId: 'user', kind: 'AUDIO', status: 'READY', deletedAt: null } });
    const payload = body.messages[1].content.find((part: { type: string }) => part.type === 'input_audio');
    expect(payload.input_audio.format).toBe('wav');
    const receivedPath = path.join(directory!, 'received.wav');
    await writeFile(receivedPath, Buffer.from(payload.input_audio.data, 'base64'));
    const received = JSON.parse((await mediaCommand('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', receivedPath])).stdout);
    expect(Number(received.format.duration)).toBeCloseTo(2, 2);
    expect(received.streams[0]).toMatchObject({ codec_name: 'pcm_s16le', sample_rate: '24000', channels: 2 });
    expect((await readFile(receivedPath)).length).toBeGreaterThan(100_000);
    const temporary = (app.assets.materializeReadyAssets.mock.calls[0] as unknown as [string, string[], string])[2];
    await expect(stat(temporary)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('bounds long audio and exposes the next unread range instead of claiming full coverage', async () => {
    const app = await setup(121);
    const first = await app.service.analyze('user', audioAnalysisSchema.parse({ assetId: 'audio' }));
    expect(first).toMatchObject({ sourceDurationMs: 121000, startMs: 0, endMs: 120000, complete: false, nextStartMs: 120000 });
    const last = await app.service.analyze('user', audioAnalysisSchema.parse({ assetId: 'audio', startMs: first.nextStartMs }));
    expect(last).toMatchObject({ startMs: 120000, endMs: 121000, complete: false, nextStartMs: null });
  });

  it('uses the audio-capable default and refuses an explicitly unavailable model before downloading', async () => {
    const app = await setup();
    app.configs.list.mockResolvedValue([{ id: 'provider', models: [{ id: 'audio-model', supportsAudio: true }, { id: 'preferred', supportsAudio: true }] }]);
    app.defaults.get.mockResolvedValue({ text: { textProviderConfigId: 'provider', textModelId: 'preferred' } } as never);
    await app.service.analyze('user', audioAnalysisSchema.parse({ assetId: 'audio' }));
    expect(app.provider.generate).toHaveBeenCalledWith(expect.objectContaining({ model: 'preferred' }));
    app.assets.materializeReadyAssets.mockClear();
    await expect(app.service.analyze('user', audioAnalysisSchema.parse({ assetId: 'audio', textProviderConfigId: 'other-user-config', textModelId: 'audio-model' }))).rejects.toMatchObject({ code: 'AUDIO_MODEL_NOT_CONFIGURED' });
    app.configs.list.mockResolvedValue([{ id: 'provider', models: [{ id: 'text-only', supportsAudio: false }] }]);
    await expect(app.service.analyze('user', audioAnalysisSchema.parse({ assetId: 'audio' }))).rejects.toMatchObject({ code: 'AUDIO_MODEL_NOT_CONFIGURED' });
    expect(app.assets.materializeReadyAssets).not.toHaveBeenCalled();
  });

  it('rejects ranges outside the real audio and removes temporary files even when the provider fails', async () => {
    const app = await setup();
    for (const range of [{ startMs: 4000 }, { endMs: 5000 }]) {
      await expect(app.service.analyze('user', audioAnalysisSchema.parse({ assetId: 'audio', ...range }))).rejects.toMatchObject({ code: 'AUDIO_RANGE_INVALID' });
    }
    expect(app.provider.generate).not.toHaveBeenCalled();
    app.provider.generate.mockRejectedValue(new Error('upstream unavailable'));
    await expect(app.service.analyze('user', audioAnalysisSchema.parse({ assetId: 'audio' }))).rejects.toThrow('upstream unavailable');
    for (const call of app.assets.materializeReadyAssets.mock.calls) await expect(stat((call as unknown as [string, string[], string])[2])).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it.each([{ startMs: -1 }, { startMs: 1000, endMs: 1000 }, { endMs: 120001 }, { textModelId: 'audio-model' }, { textProviderConfigId: 'provider' }])('rejects invalid selection %j', value => {
    expect(audioAnalysisSchema.safeParse({ assetId: 'audio', ...value }).success).toBe(false);
  });
});
