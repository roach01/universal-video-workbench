import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { VideoIntegrationsService } from '../src/providers/video-integrations.service.js';
import type { ServerConfigService } from '../src/server-config/server-config.service.js';
import { ProviderSubmissionUncertainError } from '../src/providers/provider-errors.js';
import { RunExecutorService } from '../src/worker/run-executor.service.js';
import { canvasGraphSchema } from '@uvb/contracts';

const directories: string[] = [];
afterEach(async () => { vi.unstubAllGlobals(); for (const dir of directories.splice(0)) await rm(dir, { recursive: true, force: true }); });
async function setup() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'uvb-integrations-test-')); directories.push(dir);
  const service = new VideoIntegrationsService({ dataDirectory: dir, encryptCredential: (value: string) => ({ ciphertext: `encrypted-${value}`, iv: 'iv', authTag: 'tag' }), decryptCredential: () => 'scail_pat_test' } as unknown as ServerConfigService);
  await service.updateConfig('user', { baseUrl: 'http://scail.local', enabled: true, token: 'scail_pat_test' });
  const image = path.join(dir, 'image.png'), video = path.join(dir, 'video.mp4');
  await writeFile(image, 'image'); await writeFile(video, 'video');
  const media = [{ nodeId: 'img', assetId: 'a1', kind: 'image' as const, filePath: image }, { nodeId: 'vid', assetId: 'a2', kind: 'video' as const, filePath: video }];
  return { service, dir, media };
}
describe('video integrations', () => {
  it.each(['wan', 'libtv', 'scail'])('resumes an existing %s task without another paid submission', async provider => {
    const graph = canvasGraphSchema.parse({ nodes: [{ id: 'video', type: 'generate.video', name: '视频', position: { x: 0, y: 0 }, config: { provider, prompt: 'ball', generationCount: 1 } }], edges: [], viewport: { x: 0, y: 0, zoom: 1 } });
    const integration = { submit: vi.fn(), wait: vi.fn().mockResolvedValue({ outputs: [{ saveTo: (file: string) => writeFile(file, 'generated-video') }] }) };
    const store = vi.fn().mockResolvedValue({ id: 'saved-video' });
    const prisma = { asset: { findMany: vi.fn().mockResolvedValue([]) }, nodeRun: { update: vi.fn() } };
    const service = new RunExecutorService(prisma as never, {} as never, {} as never, { storeGeneratedFile: store } as never, { getOrThrow: () => 1024 } as never, {} as never, undefined, undefined, undefined, undefined, undefined, integration as never);
    const internal = service as unknown as { generatedAssetBaseName: () => Promise<string>; persistArtifact: () => Promise<void>; executeNode: (...args: unknown[]) => Promise<Record<string,unknown>> };
    vi.spyOn(internal, 'generatedAssetBaseName').mockResolvedValue('视频'); vi.spyOn(internal, 'persistArtifact').mockResolvedValue(undefined);
    const state = { id: 'node-run', nodeId: 'video', providerTaskId: 'existing-paid-task', output: null };
    const output = await internal.executeNode({ id: 'run', userId: 'user', projectId: 'project' }, graph.nodes[0], state, [], graph, 'worker', async () => {});
    expect(integration.submit).not.toHaveBeenCalled();
    expect(integration.wait).toHaveBeenCalledWith('user', provider, 'existing-paid-task', expect.any(Function));
    expect(store).toHaveBeenCalledWith(expect.objectContaining({ metadata: expect.objectContaining({ provider, providerTaskId: 'existing-paid-task' }) }));
    expect(output.assetIds).toEqual(['saved-video']);
    expect(state.providerTaskId).toBeNull();
  });
  it('keeps Scail secrets out of settings responses and requires a replacement token for another origin', async () => {
    const { service } = await setup();
    expect(await service.getConfig('user')).toEqual({ baseUrl: 'http://scail.local', enabled: true, hasToken: true });
    await expect(service.updateConfig('user', { baseUrl: 'http://other.local', enabled: true })).rejects.toThrow('重新填写');
  });
  it('reuses the identical Scail body and asset IDs after a lost submit response; saves authenticated output', async () => {
    const { service, media, dir } = await setup();
    const submissions: string[] = []; let uploads = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      expect((init.headers as Record<string,string>).Authorization).toBe('Bearer scail_pat_test');
      if (url.includes('/assets/')) { uploads++; expect(init.body).toBeInstanceOf(Blob); return Response.json({ id: url.includes('/image') ? 'remote-image' : 'remote-video' }); }
      if (init.method === 'POST') {
        submissions.push(String(init.body));
        if (submissions.length === 1) throw new Error('connection reset');
        return Response.json({ id: 'job-1' });
      }
      if (url.includes('/content')) return new Response('video-bytes');
      return Response.json({ id: 'job-1', state: 'succeeded', outputs: [{ id: 'out-1' }], billing: { execution_cost_yuan: 0.2 } });
    }));
    const options = { parameters: {}, references: {} };
    await expect(service.submit('user', 'draw-1', 'scail', 'hello {{node:img}}', options, media)).rejects.toBeInstanceOf(ProviderSubmissionUncertainError);
    expect(await service.submit('user', 'draw-1', 'scail', 'hello {{node:img}}', options, media)).toBe('job-1');
    expect(uploads).toBe(2); expect(submissions[0]).toBe(submissions[1]);
    expect(JSON.parse(submissions[0]!)).toMatchObject({ idempotency_key: 'draw-1', image_asset_id: 'remote-image', video_asset_id: 'remote-video', short_side: 720, positive_prompt: 'hello ' });
    const result = await service.wait('user', 'scail', 'job-1', async () => 'run');
    expect(result.billing).toEqual({ execution_cost_yuan: 0.2 });
    const file = path.join(dir, 'output.mp4'); await result.outputs[0]!.saveTo(file); expect(await readFile(file, 'utf8')).toBe('video-bytes');
    expect(await service.submit('user', 'draw-1', 'scail', 'hello {{node:img}}', options, media)).toBe('job-1');
    expect(submissions).toHaveLength(2);
  });
  it('rejects incompatible references before any upload', async () => {
    const { service } = await setup(); const fetch = vi.fn(); vi.stubGlobal('fetch', fetch);
    await expect(service.submit('user', 'one', 'scail', 'x', { parameters: {}, references: {} }, [])).rejects.toThrow('驱动视频');
    expect(fetch).not.toHaveBeenCalled();
  });
  it('does not invent a Scail quote', async () => {
    const { service } = await setup(); expect(await service.quote('scail', 'scail')).toMatchObject({ amount: null, unit: 'CNY' });
  });
});
