import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ServerConfigService } from '../src/server-config/server-config.service.js';

const directories: string[] = [];

function environment(dataDirectory: string) {
  const values: Record<string, string | boolean> = {
    SERVER_DATA_DIR: dataDirectory,
    SERVER_RUNTIME: 'local',
    TEXT_PROVIDER_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
    AGENT_PRODUCTION_PLAN_V1: 'shadow',
    AGENT_PRODUCTION_MEDIA_QC: false,
  };
  return { getOrThrow: (key: string) => values[key] } as never;
}

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe('ServerConfigService', () => {
  it('persists first-run configuration and encrypts provider credentials at rest', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'uvb-server-config-'));
    directories.push(directory);
    const service = new ServerConfigService(environment(directory));

    await service.load();
    expect(service.getStatus().state).toBe('REQUIRED');
    expect(service.isCorsOriginAllowed('http://localhost:55000')).toBe(true);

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
    await service.replaceNetworkPolicyGroup('web', { corsOrigins: ['https://workbench.example.test'] });
    await service.replaceNetworkPolicyGroup('skills', { gitAllowedHosts: ['git.example.test'] });

    const serialized = await readFile(service.configPath, 'utf8');
    expect(serialized).not.toContain('sk-image-provider-secret');

    const reloaded = new ServerConfigService(environment(directory));
    await reloaded.load();
    expect(reloaded.getStatus()).toMatchObject({
      state: 'READY', databaseKind: 'sqlite', storageKind: 'local',
    });
    expect(reloaded.decryptCredential(reloaded.requireConfig().imageProviders[0]!.credential!)).toBe('sk-image-provider-secret');
    await expect(reloaded.getNetworkPolicies()).resolves.toMatchObject({
      web: { corsOrigins: ['https://workbench.example.test'] },
      skills: { gitAllowedHosts: ['git.example.test'] },
    });
    expect(reloaded.isCorsOriginAllowed('https://workbench.example.test')).toBe(true);
    expect(reloaded.isCorsOriginAllowed('https://evil.example.test')).toBe(false);
  });

  it('loads an existing deployment while discarding retired provider host policies', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'uvb-server-config-'));
    directories.push(directory);
    const service = new ServerConfigService(environment(directory));
    await service.saveInitial({ kind: 'sqlite' }, { kind: 'local' });
    const saved = service.requireConfig();
    await writeFile(service.configPath, JSON.stringify({
      ...saved,
      networkPolicies: { ...saved.networkPolicies, providers: {
        textProviderAllowedPrivateHosts: [], comfyUiAllowedHosts: ['old.internal'], imageResultAllowedHosts: [],
      } },
    }));

    const reloaded = new ServerConfigService(environment(directory));
    await reloaded.load();

    expect(reloaded.getStatus().state).toBe('READY');
    await expect(reloaded.getNetworkPolicies()).resolves.toEqual(saved.networkPolicies);
    await reloaded.replaceNetworkPolicyGroup('web', saved.networkPolicies.web);
    expect(await readFile(service.configPath, 'utf8')).not.toContain('comfyUiAllowedHosts');
  });
});
