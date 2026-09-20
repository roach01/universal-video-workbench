import { describe, expect, it } from 'vitest';
import { applyCanvasChanges, canvasGraphSchema } from '@uvb/contracts';
import { ApiMartCompatibilityService } from '../src/image-provider-configs/apimart-compatibility.service.js';
import { canvasDatabase } from './helpers/canvas-database.js';

describe('APIMart startup compatibility', () => {
  it.each([true, false])('migrates only APIMart selections, keeps history and is idempotent (automatic APIMart: %s)', async automatic => {
    const graph = canvasGraphSchema.parse({ nodes: [
      { id: 'old', name: '旧图', type: 'generate.image', position: { x: 0, y: 0 }, config: { imageProviderConfigId: 'apimart', imageModelId: 'gpt-image-2.5-sunburst', prompt: 'gpt-image-2.5-flare is literal prompt text', quality: 'high', size: '9:21' }, resultSnapshot: { output: { assetIds: ['paid-image'] }, artifacts: [], capturedAt: '2026-09-20T00:00:00.000Z' } },
      { id: 'openai', name: '其他服务', type: 'generate.image', position: { x: 300, y: 0 }, config: { imageProviderConfigId: 'openai', imageModelId: 'gpt-image-2.5-flare', prompt: '保留', quality: 'high' } },
      { id: 'auto', name: '自动服务', type: 'generate.image', position: { x: 600, y: 0 }, config: { prompt: '自动' } },
    ], edges: [], groups: [], viewport: { x: 0, y: 0, zoom: 1 } });
    const db = await canvasDatabase(graph);
    try {
      const providers = [{ id: 'apimart', protocol: 'apimart-async', enabled: true }, { id: 'openai', protocol: 'openai-images', enabled: true }];
      if (!automatic) providers.reverse();
      await db.prisma.user.update({ where: { id: db.userId }, data: { generationDefaults: { text: null, video: null, image: { imageProviderConfigId: 'apimart', imageModelId: 'gpt-image-2.5-sunburst' } } } });
      const other = await db.prisma.user.create({ data: { email: 'other@example.test', displayName: 'Other', passwordHash: 'test', generationDefaults: { text: null, video: null, image: { imageProviderConfigId: 'openai', imageModelId: 'gpt-image-2.5-sunburst' } } } });
      const service = new ApiMartCompatibilityService(db.prisma, { requireConfig: () => ({ imageProviders: providers }) } as never);
      await service.onModuleInit();
      const canvas = await db.prisma.canvas.findUniqueOrThrow({ where: { id: db.canvasId } });
      const migrated = canvasGraphSchema.parse(canvas.graph);
      expect(canvas.revision).toBe(1);
      expect(migrated.nodes[0]!.config).toMatchObject({ imageModelId: 'gpt-image-2.5-ext', imageVersion: 'sunburst', size: 'auto', prompt: 'gpt-image-2.5-flare is literal prompt text' });
      expect(migrated.nodes[0]!.config).not.toHaveProperty('quality');
      expect(migrated.nodes[0]!.resultSnapshot).toEqual(graph.nodes[0]!.resultSnapshot);
      expect(migrated.nodes[1]).toEqual(graph.nodes[1]);
      expect(migrated.nodes[2]!.config).toEqual(automatic ? { ...graph.nodes[2]!.config, imageModelId: 'gpt-image-2.5-ext', imageVersion: 'flare' } : graph.nodes[2]!.config);
      expect((await db.prisma.user.findUniqueOrThrow({ where: { id: db.userId } })).generationDefaults).toMatchObject({ image: { imageModelId: 'gpt-image-2.5-ext', imageVersion: 'sunburst' } });
      expect((await db.prisma.user.findUniqueOrThrow({ where: { id: other.id } })).generationDefaults).toEqual(other.generationDefaults);
      const original = await db.prisma.canvasVersion.findFirstOrThrow({ where: { canvasId: db.canvasId } });
      expect(original.graph).toEqual(graph);
      const changes = await db.service.changes(db.userId, db.projectId, db.canvasId, 0);
      expect(changes).toHaveLength(1);
      expect(applyCanvasChanges(graph, changes[0]!.changes)).toEqual(migrated);
      await service.onModuleInit();
      expect((await db.prisma.canvas.findUniqueOrThrow({ where: { id: db.canvasId } })).revision).toBe(1);
      expect(await db.prisma.canvasMutation.count()).toBe(1);
      expect(await db.prisma.canvasVersion.count()).toBe(1);
    } finally { await db.close(); }
  });
});
