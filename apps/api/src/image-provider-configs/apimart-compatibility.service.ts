import { createHash, randomUUID } from 'node:crypto';
import { Injectable, type OnModuleInit } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { canvasGraphSchema, diffCanvasGraphs, normalizeApiMartImageConfig, type CanvasChangeSet, type CanvasGraph } from '@uvb/contracts';
import { PrismaService } from '../prisma/prisma.service.js';
import { ServerConfigService } from '../server-config/server-config.service.js';

@Injectable()
export class ApiMartCompatibilityService implements OnModuleInit {
  constructor(private readonly prisma: PrismaService, private readonly serverConfig: ServerConfigService) {}

  async onModuleInit(): Promise<void> {
    if (!(await this.prisma.refresh())) return;
    const providers = this.serverConfig.requireConfig().imageProviders;
    const apimartIds = new Set(providers.filter(provider => provider.protocol === 'apimart-async').map(provider => provider.id));
    if (!apimartIds.size) return;
    const automatic = providers.find(provider => provider.enabled)?.protocol === 'apimart-async';
    const usesApiMart = (config: Record<string, unknown>) => typeof config.imageProviderConfigId === 'string' ? apimartIds.has(config.imageProviderConfigId) : automatic;

    await this.prisma.$transaction(async tx => {
      const users = await tx.user.findMany({ select: { id: true, generationDefaults: true } });
      for (const user of users) {
        const defaults = user.generationDefaults;
        if (!defaults || typeof defaults !== 'object' || Array.isArray(defaults)) continue;
        const image = defaults.image;
        if (!image || typeof image !== 'object' || Array.isArray(image) || !usesApiMart(image)) continue;
        const next = { ...defaults, image: normalizeApiMartImageConfig(image) };
        if (JSON.stringify(next) !== JSON.stringify(defaults)) await tx.user.update({ where: { id: user.id }, data: { generationDefaults: next as Prisma.InputJsonValue } });
      }
    });

    let cursor: string | undefined;
    while (true) {
      const batch = await this.prisma.canvas.findMany({ select: { id: true }, orderBy: { id: 'asc' }, take: 100, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}) });
      if (!batch.length) break;
      for (const { id } of batch) await this.prisma.$transaction(async tx => {
        const canvas = await tx.canvas.findUnique({ where: { id } });
        if (!canvas) return;
        const parsed = canvasGraphSchema.safeParse(canvas.graph);
        if (!parsed.success) return;
        const before = parsed.data;
        const raw = canvas.graph as unknown as CanvasGraph;
        const next = { ...raw, nodes: raw.nodes.map(node => node.type === 'generate.image' && usesApiMart(node.config)
          ? { ...node, config: normalizeApiMartImageConfig(node.config) } : node) };
        const after = canvasGraphSchema.parse(next);
        const changes = diffCanvasGraphs(before, after);
        if (!changes.length) return;
        const claimed = await tx.canvas.updateMany({ where: { id, revision: canvas.revision }, data: { graph: next as Prisma.InputJsonValue, revision: { increment: 1 } } });
        if (claimed.count !== 1) return;
        await tx.canvasVersion.upsert({ where: { canvasId_version: { canvasId: id, version: canvas.revision } }, update: {},
          create: { canvasId: id, version: canvas.revision, graph: canvas.graph as Prisma.InputJsonValue, ...(canvas.productionContext ? { productionContext: canvas.productionContext as Prisma.InputJsonValue } : {}) } });
        const requestId = randomUUID();
        const result: CanvasChangeSet = { requestId, baseRevision: canvas.revision, revision: canvas.revision + 1, changes, idMap: {}, diagnostics: [] };
        await tx.canvasMutation.create({ data: { canvasId: id, requestId, inputHash: createHash('sha256').update(JSON.stringify(changes)).digest('hex'), baseRevision: canvas.revision, revision: result.revision, result: result as unknown as Prisma.InputJsonValue } });
      });
      cursor = batch.at(-1)!.id;
    }
  }
}
