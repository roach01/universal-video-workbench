import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ServerConfigService } from '../src/server-config/server-config.service.js';

const directories: string[] = [];

function environment(dataDirectory: string) {
  const values: Record<string, string | boolean | number> = {
    SERVER_DATA_DIR: dataDirectory,
    SERVER_RUNTIME: 'local',
    TEXT_PROVIDER_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
    AGENT_PRODUCTION_PLAN_V1: 'shadow',
    AGENT_PRODUCTION_MEDIA_QC: false,
    WORKER_CONCURRENCY: 8,
    WORKER_NODE_CONCURRENCY: 8,
  };
  return { getOrThrow: (key: string) => values[key] } as never;
}

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe('ServerConfigService', () => {
  it('replaces all APIMart model lists on startup while retaining other services and credentials', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'uvb-server-config-'));
    directories.push(directory);
    const service = new ServerConfigService(environment(directory));
    await service.saveInitial({ kind: 'sqlite' }, { kind: 'local' });
    const credential = service.encryptCredential('provider-secret');
    const providers = ['apimart-async', 'openai-images'].map(protocol => ({ id: protocol, name: protocol, protocol, baseUrl: 'https://provider.test/v1', credential, models: ['gpt-image-2.5-flare', 'gpt-image-2.5-sunburst', 'gpt-image-2'], enabled: false }));
    await writeFile(service.configPath, JSON.stringify({ ...service.requireConfig(), imageProviders: providers }));
    const reloaded = new ServerConfigService(environment(directory));
    await reloaded.onModuleInit();
    expect(reloaded.requireConfig().imageProviders[0]).toEqual({ ...providers[0], models: ['gpt-image-2.5-ext'] });
    expect(reloaded.requireConfig().imageProviders[1]).toEqual(providers[1]);
    expect(reloaded.decryptCredential(reloaded.requireConfig().imageProviders[0]!.credential!)).toBe('provider-secret');
    const persisted = await readFile(service.configPath, 'utf8');
    const again = new ServerConfigService(environment(directory));
    await again.onModuleInit();
    expect(await readFile(service.configPath, 'utf8')).toBe(persisted);
    expect(again.requireConfig()).toEqual(reloaded.requireConfig());
  });
  it('persists generation concurrency across API and worker reloads and validates its range', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'uvb-server-config-'));
    directories.push(directory);
    const service = new ServerConfigService(environment(directory));
    await service.saveInitial({ kind: 'sqlite' }, { kind: 'local' });
    expect(service.getGenerationSettings()).toEqual({ concurrency: 8 });
    const workerConfig = new ServerConfigService(environment(directory));
    await workerConfig.load();
    await service.updateGenerationSettings({ concurrency: 3 });
    await workerConfig.load();
    expect(workerConfig.getGenerationSettings()).toEqual({ concurrency: 3 });
    expect(workerConfig.requireConfig()).toMatchObject({ database: { kind: 'sqlite' }, storage: { kind: 'local' } });
    for (const concurrency of [0, -1, 1.5, 65]) await expect(service.updateGenerationSettings({ concurrency })).rejects.toThrow();
    expect(service.getGenerationSettings()).toEqual({ concurrency: 3 });
  });

  it('persists first-run configuration and encrypts provider credentials at rest', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'uvb-server-config-'));
    directories.push(directory);
    const service = new ServerConfigService(environment(directory));

    await service.load();
    expect(service.getStatus().state).toBe('REQUIRED');

    await service.saveInitial({ kind: 'sqlite' }, { kind: 'local' });
    const credential = service.encryptCredential('sk-image-provider-secret');
    await service.replaceImageProviders([{
      id: 'provider-1',
      name: 'Studio Images',
      protocol: 'openai-images',
      baseUrl: 'https://images.example.test/v1',
      credential,
      apiKeyHint: '••••cret',
      models: ['image-model-1'],
      enabled: true,
    }]);

    const serialized = await readFile(service.configPath, 'utf8');
    expect(serialized).not.toContain('sk-image-provider-secret');

    const reloaded = new ServerConfigService(environment(directory));
    await reloaded.load();
    expect(reloaded.getStatus()).toMatchObject({
      state: 'READY', databaseKind: 'sqlite', storageKind: 'local',
    });
    expect(reloaded.decryptCredential(reloaded.requireConfig().imageProviders[0]!.credential!)).toBe('sk-image-provider-secret');
  });

  it('loads an existing deployment while discarding all retired network policies', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'uvb-server-config-'));
    directories.push(directory);
    const service = new ServerConfigService(environment(directory));
    await service.saveInitial({ kind: 'sqlite' }, { kind: 'local' });
    const saved = service.requireConfig();
    await writeFile(service.configPath, JSON.stringify({
      ...saved,
      networkPolicies: {
        web: { corsOrigins: [] },
        skills: { gitAllowedHosts: [] },
        providers: { textProviderAllowedPrivateHosts: [], comfyUiAllowedHosts: ['old.internal'], imageResultAllowedHosts: [] },
      },
    }));

    const reloaded = new ServerConfigService(environment(directory));
    await reloaded.load();

    expect(reloaded.getStatus().state).toBe('READY');
    expect(reloaded.requireConfig()).toEqual(saved);
    await reloaded.replaceImageProviders(saved.imageProviders);
    expect(await readFile(service.configPath, 'utf8')).not.toContain('networkPolicies');
  });
});
