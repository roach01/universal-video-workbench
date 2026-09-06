import { describe, expect, it, vi } from 'vitest';
import { ProjectsService } from '../src/projects/projects.service.js';
import { projectProductionContextSchema } from '@uvb/contracts';

describe('ProjectsService', () => {
  it('lets the owner change only generation authorization while the Agent holds the project lock', async () => {
    const now = new Date('2026-09-06T00:00:00Z');
    const originalContext = projectProductionContextSchema.parse({ visualStyle: '保留导演最新风格', audioBaseline: '已确认的原曲', mvReviewMode: 'manual', mvLipSyncPilotNodeIds: ['first', 'second'], characters: [{ id: 'hero', name: '小伟' }] });
    const record = { id: 'project-1', userId: 'user-1', name: 'MV', settingsRevision: 7, createdAt: now, updatedAt: now, deletedAt: null, productionContext: originalContext };
    const transaction = { agentProjectLock: { findUnique: vi.fn().mockResolvedValue({ sessionId: 'running-agent' }) }, project: {
      findUniqueOrThrow: vi.fn().mockImplementation(async () => record),
      updateMany: vi.fn().mockImplementation(async ({ data }) => { record.productionContext = data.productionContext; record.settingsRevision++; return { count: 1 }; }),
    } };
    const prisma = { project: { findFirst: vi.fn().mockResolvedValue(record) }, $transaction: (work: (client: typeof transaction) => unknown) => work(transaction) };
    const budget = { enabled: true, maxVideoSeconds: 400, maxImageCount: 12 };
    const result = await new ProjectsService(prisma as never).updateMvExecution('user-1', 'project-1', { settingsRevision: 7, mvExecution: budget });
    expect(result.productionContext).toEqual({ ...originalContext, mvExecution: budget });
    expect(result.settingsRevision).toBe(8);
    expect(transaction.project.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'project-1', userId: 'user-1', deletedAt: null, settingsRevision: 7, updatedAt: now } }));
    await expect(new ProjectsService(prisma as never).updateSettings('user-1', 'project-1', { settingsRevision: 8, name: '绕开制作锁' })).rejects.toMatchObject({ code: 'AGENT_SESSION_ACTIVE' });
  });

  it('rejects a competing budget or creative-context write without overwriting it', async () => {
    const now = new Date('2026-09-06T00:00:00Z');
    const transaction = { project: { findUniqueOrThrow: vi.fn().mockResolvedValue({ updatedAt: now, productionContext: {} }), updateMany: vi.fn().mockResolvedValue({ count: 0 }) } };
    const prisma = { project: { findFirst: vi.fn().mockResolvedValue({ id: 'project-1' }) }, $transaction: (work: (client: typeof transaction) => unknown) => work(transaction) };
    await expect(new ProjectsService(prisma as never).updateMvExecution('user-1', 'project-1', { settingsRevision: 3, mvExecution: { enabled: false, maxVideoSeconds: 0, maxImageCount: 0 } })).rejects.toMatchObject({ code: 'PROJECT_SETTINGS_REVISION_CONFLICT', status: 409 });
    expect(transaction.project.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ settingsRevision: 3, updatedAt: now }) }));
  });

  it('does not allow another user to authorize the project budget', async () => {
    const prisma = { project: { findFirst: vi.fn().mockResolvedValue(null) }, $transaction: vi.fn() };
    await expect(new ProjectsService(prisma as never).updateMvExecution('another-user', 'project-1', { settingsRevision: 0, mvExecution: { enabled: true, maxVideoSeconds: 400, maxImageCount: 12 } })).rejects.toMatchObject({ code: 'PROJECT_NOT_FOUND' });
    expect(prisma.project.findFirst).toHaveBeenCalledWith({ where: { id: 'project-1', userId: 'another-user', deletedAt: null } });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it.each([false, true])('does not let settings clients overwrite the server-owned pilot IDs (existing=%s)', async existing => {
    const now = new Date('2026-09-06T00:00:00Z');
    const record = { id: 'project-1', userId: 'user-1', name: 'MV', settingsRevision: 1, createdAt: now, updatedAt: now, deletedAt: null,
      productionContext: projectProductionContextSchema.parse(existing ? { mvLipSyncPilotNodeIds: ['first', 'second'] } : {}) };
    const transaction = { agentProjectLock: { findUnique: vi.fn().mockResolvedValue(null) }, project: {
      findUniqueOrThrow: vi.fn().mockImplementation(async () => record),
      updateMany: vi.fn().mockImplementation(async ({ data }) => { record.productionContext = data.productionContext; record.settingsRevision++; return { count: 1 }; }),
    } };
    const prisma = { project: { findFirst: vi.fn().mockResolvedValue(record) }, $transaction: (work: (client: typeof transaction) => unknown) => work(transaction) };
    await new ProjectsService(prisma as never).updateSettings('user-1', 'project-1', { settingsRevision: 1, productionContext: projectProductionContextSchema.parse({ visualStyle: 'warm', mvLipSyncPilotNodeIds: ['bypass', 'review'] }) });
    expect(record.productionContext.mvLipSyncPilotNodeIds).toEqual(existing ? ['first', 'second'] : undefined);
    expect(record.productionContext.visualStyle).toBe('warm');
    expect(transaction.project.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ updatedAt: now }) }));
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
