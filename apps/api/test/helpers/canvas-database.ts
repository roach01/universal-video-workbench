import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { canvasGraphSchema, type CanvasGraph } from '@uvb/contracts';
import { PrismaService } from '../../src/prisma/prisma.service.js';
import { CanvasService } from '../../src/projects/canvas.service.js';

export async function canvasDatabase(graph?: CanvasGraph) {
  const directory = await mkdtemp(path.join(tmpdir(), 'uvb-canvas-test-'));
  const filename = path.join(directory, 'app.db');
  const database = new DatabaseSync(filename);
  const migrations = path.resolve('prisma/providers/sqlite/migrations');
  for (const entry of (await readdir(migrations, { withFileTypes: true })).filter(entry => entry.isDirectory()).sort((a, b) => a.name.localeCompare(b.name))) {
    database.exec(await readFile(path.join(migrations, entry.name, 'migration.sql'), 'utf8'));
  }
  database.close();
  const prisma = new PrismaService({
    load: async () => {}, getConfig: () => ({ database: { kind: 'sqlite' } }),
    databaseUrl: () => 'file:' + filename.replaceAll('\\', '/'), markReady: () => {}, markDegraded: () => {},
  } as never);
  await prisma.$connect();
  const user = await prisma.user.create({ data: { email: 'canvas-test@example.test', displayName: '测试', passwordHash: 'unused-test-hash' } });
  const project = await prisma.project.create({ data: { userId: user.id, name: '测试项目' } });
  const canvas = await prisma.canvas.create({ data: { projectId: project.id, name: '测试画布', graph: canvasGraphSchema.parse(graph ?? { nodes: [], edges: [], viewport: { x: 0, y: 0, zoom: 1 } }) as never } });
  const service = new CanvasService(prisma);
  return { prisma, service, userId: user.id, projectId: project.id, canvasId: canvas.id,
    close: async () => {
      await prisma.$disconnect();
      if (path.dirname(directory) !== path.resolve(tmpdir()) || !path.basename(directory).startsWith('uvb-canvas-test-')) throw new Error('Unexpected test directory');
      await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    },
  };
}
