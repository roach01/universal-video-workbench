import { afterEach, describe, expect, it } from 'vitest';
import { canvasGraphSchema } from '@uvb/contracts';
import { RunsService } from '../src/runs/runs.service.js';
import { RunExecutorService } from '../src/worker/run-executor.service.js';
import { canvasDatabase } from './helpers/canvas-database.js';

describe('group execution with SQLite', () => {
  let db: Awaited<ReturnType<typeof canvasDatabase>> | undefined;
  afterEach(async () => { await db?.close(); db = undefined; });

  it('executes a frozen group and external input without running unrelated drafts', async () => {
    db = await canvasDatabase(canvasGraphSchema.parse({
      nodes: [
        { id: 'source', type: 'input.text', name: '组外输入', position: { x: 0, y: 0 }, config: { text: '供组内引用的正文' } },
        { id: 'output', type: 'output', name: '组内输出', groupId: 'shots', position: { x: 0, y: 0 }, config: {} },
        { id: 'draft', type: 'generate.image', name: '其他草稿', position: { x: 0, y: 0 }, config: { prompt: '' } },
      ],
      groups: [{ id: 'shots', name: '镜头组', position: { x: 0, y: 0 }, width: 600, height: 400 }],
      edges: [{ id: 'source-output', source: 'source', target: 'output' }],
      viewport: { x: 0, y: 0, zoom: 1 },
    }));
    const service = new RunsService(db.prisma, {} as never);
    const request = { projectId: db.projectId, canvasId: db.canvasId, mode: 'GROUP' as const, targetGroupId: 'shots' };
    const run = await service.create(db.userId, request);
    await expect(service.create(db.userId, request)).rejects.toMatchObject({ code: 'RUN_ALREADY_ACTIVE' });
    await db.prisma.run.update({ where: { id: run.id }, data: { status: 'RUNNING', workerId: 'test-worker' } });
    const executor = new RunExecutorService(db.prisma, {} as never, {} as never, {} as never, { getOrThrow: () => 1000 } as never, {} as never);
    await executor.execute(run.id, 'test-worker');
    const completed = await db.prisma.run.findUniqueOrThrow({ where: { id: run.id }, include: { nodeRuns: true } });
    expect(completed).toMatchObject({ mode: 'GROUP', targetGroupId: 'shots', status: 'SUCCEEDED', progress: 100 });
    expect(completed.nodeRuns.map(node => node.nodeId).sort()).toEqual(['output', 'source']);
    expect(completed.nodeRuns.find(node => node.nodeId === 'output')?.output).toMatchObject({ values: [{ kind: 'text', text: '供组内引用的正文' }] });
    const again = await service.create(db.userId, request);
    const reused = await db.prisma.nodeRun.findMany({ where: { runId: again.id } });
    expect(reused.find(node => node.nodeId === 'output')).toMatchObject({ status: 'SUCCEEDED', provider: 'cache' });
    expect(reused.find(node => node.nodeId === 'source')).toMatchObject({ status: 'WAITING' });
  });
});
