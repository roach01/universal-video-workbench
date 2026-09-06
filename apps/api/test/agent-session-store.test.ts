import { describe, expect, it, vi } from 'vitest';
import { productionUpdateInputSchema } from '@uvb/contracts';
import { AgentSessionStore } from '../src/agent-sessions/agent-session.store.js';

describe('AgentSessionStore', () => {
  it('marks orphaned specialist tasks interrupted even when a previous boot already closed their session', async () => {
    const prisma = {
      agentSession: { findMany: vi.fn().mockResolvedValue([]) },
      agentRoleAssignment: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    };
    expect(await new AgentSessionStore(prisma as never).recoverInterruptedSessions()).toBe(0);
    expect(prisma.agentRoleAssignment.updateMany).toHaveBeenCalledWith({
      where: { status: { in: ['PENDING', 'RUNNING'] }, session: { status: { in: ['STOPPED', 'FAILED', 'SUCCEEDED'] } } },
      data: expect.objectContaining({ status: 'INTERRUPTED', errorCode: 'SESSION_ENDED' }),
    });
  });

  it('lists only the current canvas conversations newest first', async () => {
    const now = new Date('2026-08-28T02:00:00.000Z');
    const sessions = [{
      id: 'session-2', userId: 'user-1', projectId: 'project-1', title: '产品片镜头重排', status: 'SUCCEEDED', prompt: '重排镜头',
      brainType: 'text', textProviderConfigId: 'provider-1', startRevision: 8, finalRevision: 10, lease: 1,
      modelId: 'deepseek-v4-pro', reasoningEffort: 'high', warnings: null, errorCode: null, errorMessage: null,
      startedAt: now, finishedAt: now, undoneAt: null, createdAt: now, updatedAt: now,
    }];
    const prisma = { agentSession: { findMany: vi.fn().mockResolvedValue(sessions) } };

    const result = await new AgentSessionStore(prisma as never).list('user-1', 'project-1');

    expect(prisma.agentSession.findMany).toHaveBeenCalledWith({
      where: { userId: 'user-1', projectId: 'project-1' }, orderBy: { createdAt: 'desc' }, take: 100,
    });
    expect(result).toMatchObject([{ id: 'session-2', title: '产品片镜头重排' }]);
  });

  it('atomically snapshots the canvas and claims the project lock', async () => {
    const graph = { nodes: [], edges: [], groups: [], viewport: { x: 0, y: 0, zoom: 1 } };
    const now = new Date('2026-08-28T02:00:00.000Z');
    const transaction = {
      canvas: { findFirst: vi.fn().mockResolvedValue({ id: 'canvas-1', projectId: 'project-1', name: '默认场景', productionContext: {}, revision: 7, graph, project: { name: '项目', productionContext: {}, settingsRevision: 0 } }) },
      agentSession: {
        create: vi.fn().mockResolvedValue({
          id: 'session-1', userId: 'user-1', projectId: 'project-1', canvasId: 'canvas-1', title: '白白1 制作30秒短剧', status: 'QUEUED', prompt: '@白白1.png 制作30s短剧',
          brainType: 'text', textProviderConfigId: 'provider-1',
          startRevision: 7, startSettingsRevision: 0, finalRevision: null, finalSettingsRevision: null, lease: 1, modelId: 'gpt-5.6-codex', reasoningEffort: 'medium',
          warnings: null, errorCode: null, errorMessage: null, undoneAt: null, createdAt: now, updatedAt: now,
          startedAt: null, finishedAt: null,
        }),
      },
      agentProjectLock: { create: vi.fn().mockResolvedValue({ projectId: 'project-1' }) },
      auditLog: { create: vi.fn().mockResolvedValue({ id: 'audit-1' }) },
    };
    const prisma = { $transaction: vi.fn((callback: (client: typeof transaction) => unknown) => callback(transaction)) };
    const store = new AgentSessionStore(prisma as never);

    const result = await store.create('user-1', 'project-1', 'canvas-1', {
      prompt: '@白白1.png 制作30s短剧', brainType: 'text', textProviderConfigId: 'provider-1', modelId: 'gpt-5.6-codex', reasoningEffort: 'medium',
    });

    expect(transaction.agentSession.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      userId: 'user-1', projectId: 'project-1', title: '白白1 制作30秒短剧', snapshotGraph: graph, startRevision: 7, lease: 1,
      brainType: 'text', textProviderConfigId: 'provider-1',
    }) });
    expect(transaction.agentProjectLock.create).toHaveBeenCalledWith({ data: { projectId: 'project-1', userId: 'user-1', sessionId: 'session-1', lease: 1 } });
    expect(result).toMatchObject({ id: 'session-1', title: '白白1 制作30秒短剧', status: 'QUEUED', startRevision: 7, brainType: 'text', textProviderConfigId: 'provider-1' });
  });

  it('invalidates the lease before returning threads to interrupt', async () => {
    const now = new Date('2026-08-28T02:00:00.000Z');
    const active = {
      id: 'session-1', userId: 'user-1', projectId: 'project-1', status: 'RUNNING', prompt: '编排',
      startRevision: 7, finalRevision: null, lease: 3, modelId: 'codex', reasoningEffort: 'medium', warnings: null,
      errorCode: null, errorMessage: null, startedAt: now, finishedAt: null, undoneAt: null, createdAt: now, updatedAt: now,
      directorThreadId: 'director', storyThreadId: 'story', architectThreadId: 'architect', reviewerThreadId: null,
    };
    const stopping = { ...active, status: 'STOPPING', lease: 4 };
    const transaction = {
      agentSession: {
        findFirst: vi.fn().mockResolvedValue(active),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        findUniqueOrThrow: vi.fn().mockResolvedValue(stopping),
        update: vi.fn().mockResolvedValue({ nextEventSeq: 2 }),
      },
      agentProjectLock: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      agentRoleAssignment: { updateMany: vi.fn().mockResolvedValue({ count: 2 }) },
      agentEvent: { create: vi.fn().mockResolvedValue({ id: 'event-2' }) },
      auditLog: { create: vi.fn().mockResolvedValue({ id: 'audit-stop' }) },
    };
    const prisma = { $transaction: vi.fn((callback: (client: typeof transaction) => unknown) => callback(transaction)) };

    const result = await new AgentSessionStore(prisma as never).beginStop('user-1', 'session-1');

    expect(transaction.agentSession.updateMany).toHaveBeenCalledWith({
      where: { id: 'session-1', userId: 'user-1', status: { in: ['QUEUED', 'PLANNING', 'RUNNING', 'REVIEWING'] } },
      data: { status: 'STOPPING', lease: { increment: 1 } },
    });
    expect(transaction.agentProjectLock.updateMany).toHaveBeenCalledWith({
      where: { sessionId: 'session-1', lease: 3 }, data: { lease: 4 },
    });
    expect(transaction.agentRoleAssignment.updateMany).toHaveBeenCalledWith({
      where: { sessionId: 'session-1', status: { in: ['PENDING', 'RUNNING'] } },
      data: expect.objectContaining({ status: 'INTERRUPTED', errorCode: 'SESSION_STOPPED' }),
    });
    expect(result).toMatchObject({ session: { status: 'STOPPING', lease: 4 }, threadIds: ['director', 'story', 'architect'] });
  });

  it('resumes a stopped conversation on the same unchanged canvas with a fresh lease and lock', async () => {
    const now = new Date('2026-08-31T04:00:00.000Z');
    const graph = { nodes: [], edges: [], groups: [], viewport: { x: 0, y: 0, zoom: 1 } };
    const stopped = {
      id: 'session-1', userId: 'user-1', projectId: 'project-1', canvasId: 'canvas-1', title: '短剧编排', status: 'STOPPED', prompt: '制作短剧',
      brainType: 'text', textProviderConfigId: 'provider-1', startRevision: 7, startSettingsRevision: 0, finalRevision: 9, finalSettingsRevision: 0, lease: 4,
      modelId: 'deepseek-v4-pro', reasoningEffort: 'high', warnings: ['旧提醒'], errorCode: null, errorMessage: null,
      directorThreadId: 'old-director', storyThreadId: null, architectThreadId: null, reviewerThreadId: null,
      startedAt: now, finishedAt: now, undoneAt: null, createdAt: now, updatedAt: now,
    };
    const resumed = {
      ...stopped, status: 'QUEUED', startRevision: 9, finalRevision: null, lease: 5, warnings: null,
      startedAt: null, finishedAt: null,
    };
    const transaction = {
      agentSession: {
        findFirst: vi.fn().mockResolvedValue(stopped),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        findUniqueOrThrow: vi.fn().mockResolvedValue(resumed),
        update: vi.fn().mockResolvedValue({ nextEventSeq: 8 }),
      },
      canvas: { findUnique: vi.fn().mockResolvedValue({ id: 'canvas-1', name: '默认场景', productionContext: {}, revision: 9, graph, project: { name: '项目', productionContext: {}, settingsRevision: 0 } }) },
      agentProjectLock: { create: vi.fn().mockResolvedValue({ projectId: 'project-1' }) },
      agentEvent: { create: vi.fn().mockResolvedValue({ id: 'event-8' }) },
      auditLog: { create: vi.fn().mockResolvedValue({ id: 'audit-resume' }) },
    };
    const prisma = { $transaction: vi.fn((callback: (client: typeof transaction) => unknown) => callback(transaction)) };

    const result = await new AgentSessionStore(prisma as never).resume('user-1', 'session-1');

    expect(transaction.agentProjectLock.create).toHaveBeenCalledWith({
      data: { projectId: 'project-1', userId: 'user-1', sessionId: 'session-1', lease: 5 },
    });
    expect(transaction.agentSession.updateMany).toHaveBeenCalledWith({
      where: { id: 'session-1', userId: 'user-1', lease: 4, status: { in: ['STOPPED', 'SUCCEEDED', 'FAILED'] }, undoneAt: null },
      data: expect.objectContaining({
        status: 'QUEUED', startRevision: 9, snapshotGraph: graph, lease: 5, finalRevision: null, finishedAt: null,
      }),
    });
    expect(transaction.agentSession.updateMany.mock.calls[0]?.[0].data).not.toHaveProperty('directorThreadId');
    expect(result).toMatchObject({ id: 'session-1', status: 'QUEUED', startRevision: 9, lease: 5, finalRevision: null });
  });

  it('loads workflow checkpoints without scanning streamed text deltas', async () => {
    const createdAt = new Date('2026-09-03T08:00:00.000Z');
    const prisma = {
      agentSession: { findFirst: vi.fn().mockResolvedValue({ id: 'session-1' }) },
      agentEvent: { findMany: vi.fn().mockResolvedValue([
        { seq: 4, type: 'agent.completed', payload: { role: 'subagent' }, createdAt },
      ]) },
    };

    const events = await new AgentSessionStore(prisma as never).listWorkflowEvents('user-1', 'session-1');

    expect(prisma.agentEvent.findMany).toHaveBeenCalledWith({
      where: {
        sessionId: 'session-1',
        type: { in: ['agent.completed', 'agent.question', 'user.answer', 'agent.message'] },
      },
      orderBy: { seq: 'asc' },
    });
    expect(events).toEqual([{
      seq: 4, type: 'agent.completed', payload: { role: 'subagent' }, createdAt: createdAt.toISOString(),
    }]);
  });

  it('restores paginated discovery checkpoints and legacy specialist asset IDs only from the owned session', async () => {
    const firstPage = Array.from({ length: 200 }, (_, index) => ({ seq: index + 1, type: 'assets.discovered', payload: { assetIds: ['original-x'] } }));
    const prisma = {
      agentSession: { findFirst: vi.fn().mockResolvedValue({ id: 'session' }) },
      agentEvent: { findMany: vi.fn().mockResolvedValueOnce(firstPage).mockResolvedValueOnce([
        { seq: 201, type: 'agent.started', payload: { role: 'subagent', input: { availableAssetIds: ['original-n', 'original-y'], taskPrompt: 'unrelated-asset' } } },
        { seq: 202, type: 'agent.started', payload: { role: 'director', input: { availableAssetIds: ['unrelated-global-list'] } } },
        { seq: 203, type: 'assets.discovered', payload: { assetIds: ['original-x', 'song', null, 'not an id'] } },
      ]) },
    };
    const store = new AgentSessionStore(prisma as never);
    expect([...(await store.restoreDiscoveredAssetIds('owner', 'session'))]).toEqual(['original-x', 'original-n', 'original-y', 'song']);
    expect(prisma.agentSession.findFirst).toHaveBeenCalledWith({ where: { id: 'session', userId: 'owner' }, select: { id: true } });
    expect(prisma.agentEvent.findMany).toHaveBeenNthCalledWith(2, expect.objectContaining({ where: { sessionId: 'session', type: { in: ['assets.discovered', 'agent.started'] }, seq: { gt: 200 } }, take: 200 }));
    prisma.agentSession.findFirst.mockResolvedValue(null as never);
    prisma.agentEvent.findMany.mockClear();
    await expect(store.restoreDiscoveredAssetIds('foreign', 'session')).rejects.toMatchObject({ code: 'AGENT_SESSION_NOT_FOUND' });
    expect(prisma.agentEvent.findMany).not.toHaveBeenCalled();
  });

  it('restores a completed lyrics lookup checkpoint without claiming aligned lyrics', async () => {
    const found = { seq: 11, type: 'tool.completed', payload: { name: 'lyrics.lookup', result: { status: 'plain_only', confidence: 'low', cueCount: 0, match: { duration: 213.45 } } } };
    const findMany = vi.fn().mockResolvedValue([
      { seq: 13, type: 'agent.message', payload: { role: 'user', text: '维护完成，保留原曲母版，只修共享图。' } },
      { seq: 12, type: 'tool.completed', payload: { name: 'canvas.inspect', result: { revision: 12 } } }, found,
    ]);
    const prisma = { agentSession: { findFirst: vi.fn().mockResolvedValue({ id: 's' }) }, agentEvent: { findMany } };
    const store = new AgentSessionStore(prisma as never);
    expect(await store.latestLyricsLookupEvidence('u', 's')).toMatchObject({ status: 'plain_only', confidence: 'low', sourceEventSeq: 11, restoredFromHistory: true, lyricsTextAvailable: false });
    findMany.mockResolvedValue([{ seq: 14, type: 'agent.message', payload: { role: 'user', text: '把原曲换成《另一首》。' } }, found]);
    expect(await store.latestLyricsLookupEvidence('u', 's')).toBeNull();
    findMany.mockResolvedValue([{ seq: 11, type: 'tool.completed', payload: { name: 'lyrics.lookup', result: { status: 'invalid' } } }]);
    expect(await store.latestLyricsLookupEvidence('u', 's')).toBeNull();
    prisma.agentSession.findFirst.mockResolvedValue(null as never);
    await expect(store.latestLyricsLookupEvidence('another-user', 's')).rejects.toMatchObject({ code: 'AGENT_SESSION_NOT_FOUND' });
  });

  it('pages through tool history until it finds a completed lyrics lookup', async () => {
    const findMany = vi.fn().mockResolvedValueOnce(Array.from({ length: 100 }, (_, i) => ({ seq: 200 - i, type: 'tool.completed', payload: { name: 'canvas.inspect' } })))
      .mockResolvedValueOnce([{ seq: 100, type: 'tool.completed', payload: { name: 'lyrics.lookup', result: { status: 'not_found' } } }]);
    const prisma = { agentSession: { findFirst: vi.fn().mockResolvedValue({ id: 's' }) }, agentEvent: { findMany } };
    expect(await new AgentSessionStore(prisma as never).latestLyricsLookupEvidence('u', 's')).toMatchObject({ status: 'not_found' });
    expect(findMany.mock.calls[1]?.[0].where).toMatchObject({ sessionId: 's', seq: { lt: 101 } });
  });

  it('reads the latest Director context usage for compaction decisions', async () => {
    const prisma = {
      agentSession: { findFirst: vi.fn().mockResolvedValue({ id: 'session-1' }) },
      agentEvent: { findMany: vi.fn().mockResolvedValue([{
        payload: { role: 'director', totalTokens: 96_000, modelContextWindow: 128_000 },
      }]) },
    };

    const usage = await new AgentSessionStore(prisma as never).latestContextUsage('user-1', 'session-1');

    expect(prisma.agentEvent.findMany).toHaveBeenCalledWith({
      where: { sessionId: 'session-1', type: 'agent.usage' },
      orderBy: { seq: 'desc' },
      select: { payload: true },
      take: 20,
    });
    expect(usage).toEqual({ totalTokens: 96_000, modelContextWindow: 128_000 });
  });

  it('continues after manual canvas edits and preserves them as the next undo baseline', async () => {
    const now = new Date('2026-09-01T02:00:00.000Z');
    const editedGraph = {
      nodes: [{ id: 'manual-node', type: 'input.text', name: '人工调整', position: { x: 0, y: 0 }, config: { text: '保留这次修改' } }],
      edges: [], groups: [], viewport: { x: 0, y: 0, zoom: 1 },
    };
    const stopped = {
      id: 'session-1', userId: 'user-1', projectId: 'project-1', canvasId: 'canvas-1', title: '短剧编排', status: 'STOPPED', prompt: '制作短剧',
      brainType: 'text', textProviderConfigId: 'provider-1', startRevision: 7, startSettingsRevision: 0, finalRevision: 9, finalSettingsRevision: 0, lease: 4,
      modelId: 'deepseek-v4-pro', reasoningEffort: 'high', warnings: null, errorCode: null, errorMessage: null,
      directorThreadId: null, storyThreadId: null, architectThreadId: null, reviewerThreadId: null,
      startedAt: now, finishedAt: now, undoneAt: null, createdAt: now, updatedAt: now,
    };
    const resumed = {
      ...stopped, status: 'QUEUED', startRevision: 12, finalRevision: null, lease: 5,
      startedAt: null, finishedAt: null,
    };
    const transaction = {
      agentSession: {
        findFirst: vi.fn().mockResolvedValue(stopped),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        findUniqueOrThrow: vi.fn().mockResolvedValue(resumed),
        update: vi.fn().mockResolvedValue({ nextEventSeq: 8 }),
      },
      canvas: { findUnique: vi.fn().mockResolvedValue({ id: 'canvas-1', name: '默认场景', productionContext: {}, revision: 12, graph: editedGraph, project: { name: '项目', productionContext: {}, settingsRevision: 0 } }) },
      agentProjectLock: { create: vi.fn().mockResolvedValue({ projectId: 'project-1' }) },
      agentEvent: { create: vi.fn().mockResolvedValue({ id: 'event-8' }) },
      auditLog: { create: vi.fn().mockResolvedValue({ id: 'audit-resume' }) },
    };
    const prisma = { $transaction: vi.fn((callback: (client: typeof transaction) => unknown) => callback(transaction)) };

    const result = await new AgentSessionStore(prisma as never).resume('user-1', 'session-1');

    expect(transaction.agentSession.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ startRevision: 12, snapshotGraph: editedGraph }),
    }));
    expect(result).toMatchObject({ id: 'session-1', status: 'QUEUED', startRevision: 12, lease: 5 });
  });

  it('rejects a canvas write carrying a lease invalidated by stop', async () => {
    const transaction = {
      agentSession: { findFirst: vi.fn().mockResolvedValue({
        id: 'session-1', userId: 'user-1', projectId: 'project-1', status: 'STOPPING', lease: 4, directorThreadId: 'director',
      }) },
      agentProjectLock: { findUnique: vi.fn() },
      canvas: { findUnique: vi.fn() },
    };
    const prisma = { $transaction: vi.fn((callback: (client: typeof transaction) => unknown) => callback(transaction)) };
    const store = new AgentSessionStore(prisma as never);

    await expect(store.applyOperations({ userId: 'user-1', sessionId: 'session-1', threadId: 'director', lease: 3 }, {
      requestId: 'late-request',
      operations: [{ type: 'node.add', node: { id: 'tmp', type: 'output', name: '迟到节点', position: { x: 0, y: 0 }, config: {} } }],
    })).rejects.toMatchObject({ code: 'AGENT_TOOL_LEASE_EXPIRED', status: 409 });
    expect(transaction.canvas.findUnique).not.toHaveBeenCalled();
  });

  it('never grants a read-only child agent the canvas write tool', async () => {
    const transaction = {
      agentSession: { findFirst: vi.fn().mockResolvedValue({
        id: 'session-1', userId: 'user-1', projectId: 'project-1', status: 'RUNNING', lease: 2, directorThreadId: 'director',
      }) },
    };
    const prisma = { $transaction: vi.fn((callback: (client: typeof transaction) => unknown) => callback(transaction)) };

    await expect(new AgentSessionStore(prisma as never).applyOperations({
      userId: 'user-1', sessionId: 'session-1', threadId: 'story-planner', lease: 2,
    }, {
      requestId: 'child-request',
      operations: [{ type: 'node.add', node: { id: 'tmp', type: 'output', name: '越权节点', position: { x: 0, y: 0 }, config: {} } }],
    })).rejects.toMatchObject({ code: 'AGENT_TOOL_FORBIDDEN', status: 403 });
  });

  it('atomically persists a normalized Director operation and increments the canvas revision', async () => {
    const graph = { nodes: [], edges: [], groups: [], viewport: { x: 0, y: 0, zoom: 1 } };
    const transaction = {
      agentSession: {
        findFirst: vi.fn().mockResolvedValue({ id: 'session-1', userId: 'user-1', projectId: 'project-1', status: 'RUNNING', lease: 2, directorThreadId: 'director' }),
        update: vi.fn().mockResolvedValue({ nextEventSeq: 2 }),
      },
      agentProjectLock: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      agentOperation: {
        findUnique: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockResolvedValue({ id: 'operation-1' }),
      },
      canvas: {
        findUnique: vi.fn().mockResolvedValue({ id: 'canvas-1', projectId: 'project-1', revision: 7, graph }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      asset: { findMany: vi.fn().mockResolvedValue([]) },
      assetReference: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }), createMany: vi.fn() },
      agentEvent: { create: vi.fn().mockResolvedValue({ id: 'event-2' }) },
    };
    const prisma = { $transaction: vi.fn((callback: (client: typeof transaction) => unknown) => callback(transaction)) };

    const result = await new AgentSessionStore(prisma as never).applyOperations({
      userId: 'user-1', sessionId: 'session-1', threadId: 'director', lease: 2,
    }, {
      requestId: 'request-apply',
      operations: [{ type: 'node.add', node: { id: 'tmp-node', type: 'output', name: '成片', position: { x: 0, y: 0 }, config: {} } }],
    });

    expect(result).toMatchObject({ applied: true, revision: 8, operations: [{ type: 'node.add' }] });
    expect(result.idMap['tmp-node']).toBeTruthy();
    expect(transaction.agentProjectLock.updateMany).toHaveBeenCalledWith({
      where: { projectId: 'project-1', sessionId: 'session-1', lease: 2 },
      data: { updatedAt: expect.any(Date) },
    });
    expect(transaction.canvas.updateMany).toHaveBeenCalledWith({
      where: { id: 'canvas-1', revision: 7 },
      data: { graph: expect.objectContaining({ nodes: [expect.objectContaining({ id: result.idMap['tmp-node'] })] }), revision: { increment: 1 } },
    });
    expect(transaction.agentOperation.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      sessionId: 'session-1', requestId: 'request-apply', baseRevision: 7, resultRevision: 8, lease: 2,
    }) });
  });

  it('persists a missing edge inferred from an Agent node reference', async () => {
    const graph = {
      nodes: [{
        id: 'keyframe', type: 'generate.image', name: '镜头关键帧', position: { x: 0, y: 0 },
        config: { prompt: '人物在车旁', productionRole: 'shot.keyframe' },
      }],
      edges: [], groups: [], viewport: { x: 0, y: 0, zoom: 1 },
    };
    const transaction = {
      agentSession: {
        findFirst: vi.fn().mockResolvedValue({ id: 'session-1', userId: 'user-1', projectId: 'project-1', status: 'RUNNING', lease: 2, directorThreadId: 'director' }),
        update: vi.fn().mockResolvedValue({ nextEventSeq: 2 }),
      },
      agentProjectLock: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      agentOperation: { findUnique: vi.fn().mockResolvedValue(null), create: vi.fn().mockResolvedValue({ id: 'operation-1' }) },
      canvas: {
        findUnique: vi.fn().mockResolvedValue({ id: 'canvas-1', projectId: 'project-1', revision: 7, graph }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      asset: { findMany: vi.fn().mockResolvedValue([]) },
      assetReference: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }), createMany: vi.fn() },
      agentEvent: { create: vi.fn().mockResolvedValue({ id: 'event-2' }) },
    };
    const prisma = { $transaction: vi.fn((callback: (client: typeof transaction) => unknown) => callback(transaction)) };

    const result = await new AgentSessionStore(prisma as never).applyOperations({
      userId: 'user-1', sessionId: 'session-1', threadId: 'director', lease: 2,
    }, {
      requestId: 'create-video-with-reference',
      operations: [{
        type: 'node.add',
        node: {
          id: 'tmp-video', type: 'generate.video', name: '镜头视频', position: { x: 320, y: 0 },
          config: { provider: 'autodl', libtvModel: 'seedance-2.5', prompt: '{{node:keyframe}} starts in the shown composition.', durationSeconds: 6, aspectRatio: '16:9', resolution: '768p' },
        },
      }],
    });

    expect(result.operations).toHaveLength(2);
    expect(result.operations[1]).toMatchObject({ type: 'edge.connect', edge: { source: 'keyframe', referenceRole: 'keyframe' } });
    expect(transaction.canvas.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({
      graph: expect.objectContaining({ edges: [expect.objectContaining({ source: 'keyframe', referenceRole: 'keyframe' })] }),
    }) }));
  });

  it('inspects a node with raw, effective and field-source production context', async () => {
    const graph = {
      groups: [{ id: 'group-1', name: '共享动作', position: { x: 0, y: 0 }, width: 640, height: 360, productionContext: { camera: '固定机位' } }],
      nodes: [{
        id: 'node-1', type: 'generate.image' as const, name: '关键帧', groupId: 'group-1', position: { x: 20, y: 20 },
        productionContext: { action: '突然回头' }, config: { prompt: '人物站在车库', productionRole: 'shot.keyframe' as const },
      }],
      edges: [], viewport: { x: 0, y: 0, zoom: 1 },
    };
    const prisma = {
      agentSession: { findFirst: vi.fn().mockResolvedValue({
        id: 'session-1', userId: 'user-1', canvasId: 'canvas-1', directorThreadId: 'director', lease: 2, status: 'RUNNING',
      }) },
      canvas: { findUnique: vi.fn().mockResolvedValue({
        id: 'canvas-1', name: '默认场景', revision: 7, productionContext: { location: '地下车库', characterIds: ['bai'] }, graph,
        project: {
          id: 'project-1', name: '项目', settingsRevision: 3, productionContext: {
            visualStyle: '写实', characters: [{ id: 'bai', name: '白一', visualDescription: '短发', behaviorProfile: '', voiceProfile: '' }],
          },
        },
      }) },
    };

    const store = new AgentSessionStore(prisma as never);
    const binding = {
      userId: 'user-1', sessionId: 'session-1', threadId: 'director', lease: 2,
    };
    const result = await store.inspectProduction(binding, { scope: 'node', targetId: 'node-1' });

    expect(result).toMatchObject({
      scope: 'node',
      project: { id: 'project-1', settingsRevision: 3 },
      scene: { id: 'canvas-1', revision: 7 },
      target: {
        id: 'node-1', groupId: 'group-1',
        raw: { action: '突然回头' },
        effective: { variables: { action: '突然回头', camera: '固定机位', characterIds: ['bai'] } },
        sources: {
          'project.visualStyle': 'project',
          'scene.location': 'scene',
          'variables.action': 'node',
          'variables.camera': 'group',
          'variables.characterIds': 'scene',
          'characters.bai': 'project',
        },
      },
    });
    await expect(store.inspectProduction(binding, { scope: 'project' })).resolves.toMatchObject({
      scope: 'project', raw: { visualStyle: '写实' }, effective: { visualStyle: '写实' }, sources: { 'project.visualStyle': 'project' },
    });
    await expect(store.inspectProduction(binding, { scope: 'scene' })).resolves.toMatchObject({
      scope: 'scene', scene: { raw: { location: '地下车库' } },
      effective: { project: { visualStyle: '写实' }, scene: { location: '地下车库' } },
      sources: { 'project.visualStyle': 'project', 'scene.location': 'scene' },
    });
  });

  it.each([
    { scope: 'project' as const, input: { name: '跨场景项目', productionContext: { visualStyle: '写实胶片' } }, targetId: 'project-1' },
    { scope: 'scene' as const, input: { name: '车库追逐', productionContext: {
      locations: [{ id: 'roof', name: '雨夜天台', location: '写字楼天台', geo: '楼梯间在左后方' }],
      defaultLocationId: 'roof',
    } }, targetId: 'canvas-1' },
    { scope: 'group' as const, input: { targetId: 'group-1', name: '共享奔跑', productionContext: { camera: '固定机位' } }, targetId: 'group-1' },
    { scope: 'node' as const, input: { targetId: 'node-1', name: '回头关键帧', productionContext: { action: '突然回头' } }, targetId: 'node-1' },
  ])('lets the registered Director update $scope production settings', async ({ scope, input, targetId }) => {
    const graph = {
      groups: [{ id: 'group-1', name: '组', position: { x: 0, y: 0 }, width: 640, height: 360 }],
      nodes: [{ id: 'node-1', type: 'generate.image' as const, name: '关键帧', groupId: 'group-1', position: { x: 20, y: 20 }, config: { prompt: '人物站立' } }],
      edges: [], viewport: { x: 0, y: 0, zoom: 1 },
    };
    const transaction = {
      agentSession: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'session-1', userId: 'user-1', projectId: 'project-1', canvasId: 'canvas-1', directorThreadId: 'director', lease: 2, status: 'RUNNING',
        }),
        update: vi.fn().mockResolvedValue({ nextEventSeq: 4 }),
      },
      agentProjectLock: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      agentOperation: { findUnique: vi.fn().mockResolvedValue(null), create: vi.fn().mockResolvedValue({ id: 'operation-1' }) },
      canvas: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'canvas-1', projectId: 'project-1', name: '默认场景', revision: 7, productionContext: {}, graph,
          project: { id: 'project-1', name: '项目', settingsRevision: 3, productionContext: {} },
        }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      project: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      agentEvent: { create: vi.fn().mockResolvedValue({ id: 'event-4' }) },
      auditLog: { create: vi.fn().mockResolvedValue({ id: 'audit-1' }) },
    };
    const prisma = { $transaction: vi.fn((callback: (client: typeof transaction) => unknown) => callback(transaction)) };

    const update = productionUpdateInputSchema.parse({ requestId: `update-${scope}`, scope, ...input });
    const result = await new AgentSessionStore(prisma as never).updateProduction({
      userId: 'user-1', sessionId: 'session-1', threadId: 'director', lease: 2,
    }, update);

    expect(result).toMatchObject({ applied: true, scope, targetId, revision: 8 });
    expect(transaction.agentOperation.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      canvasId: 'canvas-1', requestId: `update-${scope}`, baseRevision: 7, resultRevision: 8,
    }) });
    expect(transaction.auditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({ action: 'AGENT_PRODUCTION_UPDATED', entityType: scope, entityId: targetId }) });
    expect(transaction.agentEvent.create).toHaveBeenCalledWith({ data: expect.objectContaining({ type: 'production.updated' }) });
    if (scope === 'project') expect(transaction.project.updateMany).toHaveBeenCalledOnce();
    else expect(transaction.project.updateMany).not.toHaveBeenCalled();
    if (scope === 'scene') expect(result).toMatchObject({
      scene: { productionContext: { location: '写字楼天台', geo: '楼梯间在左后方', defaultLocationId: 'roof' } },
    });
  });

  it('replays a production request id once and rejects reuse by a canvas operation', async () => {
    const storedResult = { applied: true, scope: 'scene', targetId: 'canvas-1', revision: 8, settingsRevision: 3 };
    const transaction = {
      agentSession: { findFirst: vi.fn().mockResolvedValue({
        id: 'session-1', userId: 'user-1', projectId: 'project-1', canvasId: 'canvas-1', directorThreadId: 'director', lease: 2, status: 'RUNNING',
      }) },
      agentProjectLock: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      agentOperation: { findUnique: vi.fn().mockResolvedValue({
        operations: [{ requestId: 'same-request', scope: 'scene', name: '车库追逐' }],
        idMap: storedResult,
        resultRevision: 8,
      }) },
      canvas: { findUnique: vi.fn() },
    };
    const prisma = { $transaction: vi.fn((callback: (client: typeof transaction) => unknown) => callback(transaction)) };
    const store = new AgentSessionStore(prisma as never);
    const binding = { userId: 'user-1', sessionId: 'session-1', threadId: 'director', lease: 2 };

    await expect(store.updateProduction(binding, { requestId: 'same-request', scope: 'scene', name: '车库追逐' })).resolves.toMatchObject({
      applied: false, scope: 'scene', revision: 8,
    });
    await expect(store.applyOperations(binding, {
      requestId: 'same-request', operations: [{ type: 'node.update', node: { id: 'node-1', type: 'output', name: '输出', position: { x: 0, y: 0 }, config: {} } }],
    })).rejects.toMatchObject({ code: 'AGENT_REQUEST_ID_CONFLICT', status: 409 });
    expect(transaction.canvas.findUnique).not.toHaveBeenCalled();
  });

  it('rejects production writes from an unregistered child Agent', async () => {
    const transaction = {
      agentSession: { findFirst: vi.fn().mockResolvedValue({
        id: 'session-1', userId: 'user-1', projectId: 'project-1', canvasId: 'canvas-1', directorThreadId: 'director', lease: 2, status: 'RUNNING',
      }) },
    };
    const prisma = { $transaction: vi.fn((callback: (client: typeof transaction) => unknown) => callback(transaction)) };

    await expect(new AgentSessionStore(prisma as never).updateProduction({
      userId: 'user-1', sessionId: 'session-1', threadId: 'story', lease: 2,
    }, { requestId: 'forbidden-write', scope: 'node', targetId: 'node-1', productionContext: { action: '越权修改' } })).rejects.toMatchObject({
      code: 'AGENT_TOOL_FORBIDDEN', status: 403,
    });
  });

  it.each(['STOPPED', 'FAILED'] as const)('restores the startup snapshot after a %s session when the final revision still matches', async (status) => {
    const snapshot = { nodes: [], edges: [], groups: [], viewport: { x: 0, y: 0, zoom: 1 } };
    const now = new Date('2026-08-28T02:00:00.000Z');
    const session = {
      id: 'session-1', userId: 'user-1', projectId: 'project-1', canvasId: 'canvas-1', status, prompt: '编排', snapshotGraph: snapshot,
      snapshotProjectContext: { name: '项目', productionContext: {} }, snapshotSceneContext: { name: '默认场景', productionContext: {} },
      startRevision: 7, startSettingsRevision: 0, finalRevision: 9, finalSettingsRevision: 0, lease: 4, modelId: 'codex', reasoningEffort: 'medium', warnings: null,
      errorCode: null, errorMessage: null, startedAt: now, finishedAt: now, undoneAt: null, createdAt: now, updatedAt: now,
    };
    const undone = { ...session, undoneAt: now };
    const transaction = {
      agentSession: {
        findFirst: vi.fn().mockResolvedValue(session),
        update: vi.fn()
          .mockResolvedValueOnce(undone)
          .mockResolvedValueOnce({ nextEventSeq: 5 }),
      },
      canvas: {
        findUnique: vi.fn().mockResolvedValue({ id: 'canvas-1', projectId: 'project-1', name: '默认场景', productionContext: {}, revision: 9, graph: { ...snapshot, nodes: [{ id: 'changed' }] }, project: { name: '项目', productionContext: {}, settingsRevision: 0 } }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      project: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      asset: { findMany: vi.fn().mockResolvedValue([]) },
      assetReference: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }), createMany: vi.fn() },
      agentEvent: { create: vi.fn().mockResolvedValue({ id: 'event-5' }) },
      auditLog: { create: vi.fn().mockResolvedValue({ id: 'audit-undo' }) },
    };
    const prisma = { $transaction: vi.fn((callback: (client: typeof transaction) => unknown) => callback(transaction)) };

    const result = await new AgentSessionStore(prisma as never).undo('user-1', 'session-1');

    expect(transaction.canvas.updateMany).toHaveBeenCalledWith({
      where: { id: 'canvas-1', revision: 9 },
      data: { graph: snapshot, name: '默认场景', productionContext: expect.any(Object), revision: { increment: 1 } },
    });
    expect(result).toMatchObject({ session: { id: 'session-1', undoneAt: now.toISOString() }, canvas: { revision: 10, graph: snapshot } });
  });

  it('refuses whole-session undo after a later canvas revision', async () => {
    const now = new Date('2026-08-28T02:00:00.000Z');
    const transaction = {
      agentSession: { findFirst: vi.fn().mockResolvedValue({
        id: 'session-1', userId: 'user-1', projectId: 'project-1', status: 'FAILED', finalRevision: 9, undoneAt: null,
      }) },
      canvas: { findUnique: vi.fn().mockResolvedValue({ id: 'canvas-1', projectId: 'project-1', revision: 10, graph: {}, updatedAt: now }) },
    };
    const prisma = { $transaction: vi.fn((callback: (client: typeof transaction) => unknown) => callback(transaction)) };

    await expect(new AgentSessionStore(prisma as never).undo('user-1', 'session-1')).rejects.toMatchObject({
      code: 'AGENT_UNDO_REVISION_CONFLICT', status: 409, details: { expectedRevision: 9, currentRevision: 10 },
    });
  });

  it('finalizes stop with the last committed canvas revision and releases the project lock', async () => {
    const now = new Date('2026-08-28T02:00:00.000Z');
    const stopping = {
      id: 'session-1', userId: 'user-1', projectId: 'project-1', canvasId: 'canvas-1', status: 'STOPPING', prompt: '编排', startRevision: 7,
      startSettingsRevision: 0, finalRevision: null, finalSettingsRevision: null, lease: 4, modelId: 'codex', reasoningEffort: 'medium', warnings: null, errorCode: null,
      errorMessage: null, startedAt: now, finishedAt: null, undoneAt: null, createdAt: now, updatedAt: now,
    };
    const stopped = { ...stopping, status: 'STOPPED', finalRevision: 9, finishedAt: now };
    const transaction = {
      agentSession: {
        findFirst: vi.fn().mockResolvedValue(stopping),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        findUniqueOrThrow: vi.fn().mockResolvedValue(stopped),
        update: vi.fn().mockResolvedValue({ nextEventSeq: 6 }),
      },
      canvas: { findUnique: vi.fn().mockResolvedValue({ revision: 9, project: { settingsRevision: 0 } }) },
      agentProjectLock: { deleteMany: vi.fn().mockResolvedValue({ count: 1 }) },
      agentEvent: { create: vi.fn().mockResolvedValue({ id: 'event-6' }) },
      auditLog: { create: vi.fn().mockResolvedValue({ id: 'audit-stopped' }) },
    };
    const prisma = { $transaction: vi.fn((callback: (client: typeof transaction) => unknown) => callback(transaction)) };

    const result = await new AgentSessionStore(prisma as never).finishStop('user-1', 'session-1');

    expect(transaction.agentSession.updateMany).toHaveBeenCalledWith({
      where: { id: 'session-1', userId: 'user-1', status: 'STOPPING', lease: 4 },
      data: { status: 'STOPPED', finalRevision: 9, finalSettingsRevision: 0, finishedAt: expect.any(Date) },
    });
    expect(transaction.agentProjectLock.deleteMany).toHaveBeenCalledWith({ where: { sessionId: 'session-1', lease: 4 } });
    expect(result).toMatchObject({ status: 'STOPPED', finalRevision: 9 });
  });

  it('returns the existing terminal state when another stop call finalized first', async () => {
    const now = new Date('2026-08-28T02:00:00.000Z');
    const stopping = {
      id: 'session-1', userId: 'user-1', projectId: 'project-1', canvasId: 'canvas-1', status: 'STOPPING', prompt: '编排', startRevision: 7,
      startSettingsRevision: 0, finalRevision: null, finalSettingsRevision: null, lease: 4, modelId: 'codex', reasoningEffort: 'medium', warnings: null, errorCode: null,
      errorMessage: null, startedAt: now, finishedAt: null, undoneAt: null, createdAt: now, updatedAt: now,
    };
    const stopped = { ...stopping, status: 'STOPPED', finalRevision: 9, finishedAt: now };
    const transaction = {
      agentSession: {
        findFirst: vi.fn().mockResolvedValueOnce(stopping).mockResolvedValueOnce(stopped),
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
        findUniqueOrThrow: vi.fn(),
      },
      canvas: { findUnique: vi.fn().mockResolvedValue({ revision: 9, project: { settingsRevision: 0 } }) },
      agentProjectLock: { deleteMany: vi.fn() },
      agentEvent: { create: vi.fn() },
      auditLog: { create: vi.fn() },
    };
    const prisma = { $transaction: vi.fn((callback: (client: typeof transaction) => unknown) => callback(transaction)) };

    const result = await new AgentSessionStore(prisma as never).finishStop('user-1', 'session-1');

    expect(result).toMatchObject({ status: 'STOPPED', finalRevision: 9 });
    expect(transaction.agentSession.findUniqueOrThrow).not.toHaveBeenCalled();
    expect(transaction.agentProjectLock.deleteMany).not.toHaveBeenCalled();
    expect(transaction.agentEvent.create).not.toHaveBeenCalled();
    expect(transaction.auditLog.create).not.toHaveBeenCalled();
  });

  it('advances workflow state and registers threads only while the original lease is valid', async () => {
    const now = new Date('2026-08-28T02:00:00.000Z');
    const planning = {
      id: 'session-1', userId: 'user-1', projectId: 'project-1', status: 'PLANNING', prompt: '编排', startRevision: 7,
      finalRevision: null, lease: 1, modelId: 'codex', reasoningEffort: 'medium', warnings: null, errorCode: null,
      errorMessage: null, startedAt: now, finishedAt: null, undoneAt: null, createdAt: now, updatedAt: now,
    };
    const transaction = {
      agentSession: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        findUniqueOrThrow: vi.fn().mockResolvedValue(planning),
        update: vi.fn().mockResolvedValue({ nextEventSeq: 3 }),
      },
      agentEvent: { create: vi.fn().mockResolvedValue({ id: 'event-3' }) },
    };
    const prisma = { $transaction: vi.fn((callback: (client: typeof transaction) => unknown) => callback(transaction)) };
    const store = new AgentSessionStore(prisma as never);

    const result = await store.transition('user-1', 'session-1', 1, ['QUEUED'], 'PLANNING');
    await store.registerThread('user-1', 'session-1', 1, 'story', 'thread-story');

    expect(transaction.agentSession.updateMany).toHaveBeenNthCalledWith(1, {
      where: { id: 'session-1', userId: 'user-1', lease: 1, status: { in: ['QUEUED'] } },
      data: { status: 'PLANNING', startedAt: expect.any(Date) },
    });
    expect(transaction.agentSession.updateMany).toHaveBeenNthCalledWith(2, {
      where: { id: 'session-1', userId: 'user-1', lease: 1, status: { in: ['QUEUED', 'PLANNING', 'RUNNING', 'REVIEWING'] } },
      data: { storyThreadId: 'thread-story' },
    });
    expect(result.status).toBe('PLANNING');
  });
});
