import { describe, expect, it, vi } from 'vitest';
import { ProjectsService } from '../src/projects/projects.service.js';

describe('ProjectsService', () => {
  it('creates every project with a default scene and empty production settings', async () => {
    const now = new Date('2026-09-02T01:00:00.000Z');
    const prisma = {
      project: {
        create: vi.fn().mockImplementation(({ data }) => ({
          id: 'project-1',
          name: data.name,
          settingsRevision: 0,
          productionContext: data.productionContext,
          deletedAt: null,
          createdAt: now,
          updatedAt: now,
        })),
      },
    };

    const project = await new ProjectsService(prisma as never).create('user-1', { name: '短剧项目' });

    expect(prisma.project.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      userId: 'user-1',
      name: '短剧项目',
      productionContext: expect.objectContaining({ visualStyle: '', characters: [] }),
      canvases: { create: expect.objectContaining({ name: '默认场景', sortOrder: 0, productionContext: {} }) },
    }) });
    expect(project).toMatchObject({ id: 'project-1', name: '短剧项目', settingsRevision: 0 });
  });

  it('rejects a stale project settings revision', async () => {
    const transaction = {
      agentProjectLock: { findUnique: vi.fn().mockResolvedValue(null) },
      project: { updateMany: vi.fn().mockResolvedValue({ count: 0 }), findUniqueOrThrow: vi.fn() },
    };
    const prisma = {
      project: { findFirst: vi.fn().mockResolvedValue({ id: 'project-1' }) },
      $transaction: vi.fn((callback: (client: typeof transaction) => unknown) => callback(transaction)),
    };

    await expect(new ProjectsService(prisma as never).updateSettings('user-1', 'project-1', {
      settingsRevision: 3,
      name: '新名称',
    })).rejects.toMatchObject({ code: 'PROJECT_SETTINGS_REVISION_CONFLICT', status: 409 });
  });
});
