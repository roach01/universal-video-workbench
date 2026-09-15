import { describe, expect, it, vi } from 'vitest';
import { ProjectsService } from '../src/projects/projects.service.js';
import { projectProductionContextSchema } from '@uvb/contracts';

describe('ProjectsService', () => {
  it('allows manual project settings despite a historical Agent lock', async () => {
    const now = new Date();
    const record = { id: 'project-1', userId: 'user-1', name: '旧项目', settingsRevision: 7,
      productionContext: projectProductionContextSchema.parse({ mvReviewMode: 'agent', mvExecution: { enabled: true, maxVideoSeconds: 0, maxImageCount: 0 } }),
      createdAt: now, updatedAt: now, deletedAt: null };
    const transaction = {
      agentProjectLock: { findUnique: vi.fn().mockResolvedValue({ sessionId: 'old-session' }) },
      project: {
        findUniqueOrThrow: vi.fn().mockImplementation(async () => record),
        updateMany: vi.fn().mockImplementation(async ({ data }) => { record.name = data.name; record.settingsRevision++; return { count: 1 }; }),
      },
    };
    const prisma = { project: { findFirst: vi.fn().mockResolvedValue(record) }, $transaction: (work: (client: typeof transaction) => unknown) => work(transaction) };
    await expect(new ProjectsService(prisma as never).updateSettings('user-1', 'project-1', { settingsRevision: 7, name: '手动编辑' }))
      .resolves.toMatchObject({ name: '手动编辑', settingsRevision: 8 });
    expect(transaction.agentProjectLock.findUnique).not.toHaveBeenCalled();
  });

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
