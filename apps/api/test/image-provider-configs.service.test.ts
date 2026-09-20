import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ImageProviderConfigsService } from '../src/image-provider-configs/image-provider-configs.service.js';
import { ServerConfigService } from '../src/server-config/server-config.service.js';

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe('ImageProviderConfigsService', () => {
  it('only exposes Ext for APIMart on create, update and execution of old snapshots', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'uvb-image-provider-'));
    directories.push(directory);
    const values: Record<string, string> = { SERVER_DATA_DIR: directory, SERVER_RUNTIME: 'local', TEXT_PROVIDER_ENCRYPTION_KEY: Buffer.alloc(32, 9).toString('base64') };
    const serverConfig = new ServerConfigService({ getOrThrow: (key: string) => values[key] } as never);
    await serverConfig.saveInitial({ kind: 'sqlite' }, { kind: 'local' });
    const service = new ImageProviderConfigsService(serverConfig);
    const input = { name: 'APIMart', protocol: 'apimart-async' as const, baseUrl: 'https://api.apimart.ai/v1', apiKey: 'secret', models: ['gpt-image-2.5-flare', 'old-other-model'], enabled: true };
    const created = await service.create(input);
    expect(created.models).toEqual(['gpt-image-2.5-ext']);
    expect((await service.update(created.id, input)).models).toEqual(['gpt-image-2.5-ext']);
    expect((await service.list())[0]!.models).toEqual(['gpt-image-2.5-ext']);
    await expect(service.resolve(created.id, 'gpt-image-2.5-sunburst')).resolves.toMatchObject({ model: 'gpt-image-2.5-ext', imageVersion: 'sunburst' });
    await expect(service.resolve(created.id, 'old-other-model')).resolves.toMatchObject({ model: 'gpt-image-2.5-ext' });
  });
  it('creates multiple-model configurations and resolves the selected model', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'uvb-image-provider-'));
    directories.push(directory);
    const values: Record<string, string> = {
      SERVER_DATA_DIR: directory,
      SERVER_RUNTIME: 'local',
      TEXT_PROVIDER_ENCRYPTION_KEY: Buffer.alloc(32, 9).toString('base64'),
    };
    const environment = { getOrThrow: (key: string) => values[key] } as never;
    const serverConfig = new ServerConfigService(environment);
    await serverConfig.saveInitial({ kind: 'sqlite' }, { kind: 'local' });
    const service = new ImageProviderConfigsService(serverConfig);

    const created = await service.create({
      name: 'Image Gateway',
      protocol: 'openai-images',
      baseUrl: 'https://images.example.test/v1/',
      apiKey: 'sk-provider-secret',
      models: ['image-v1', 'image-v2', 'image-v1'],
      enabled: true,
    });

    expect(created).toMatchObject({ name: 'Image Gateway', baseUrl: 'https://images.example.test/v1', models: ['image-v1', 'image-v2'], apiKeyHint: '••••cret' });
    await expect(service.resolve(created.id, 'image-v2')).resolves.toMatchObject({ apiKey: 'sk-provider-secret', model: 'image-v2' });
    await expect(service.resolve(created.id, 'missing')).rejects.toMatchObject({ code: 'IMAGE_PROVIDER_MODEL_UNAVAILABLE' });
  });
});
