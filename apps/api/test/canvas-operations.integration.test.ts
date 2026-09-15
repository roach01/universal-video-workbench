import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { applyCanvasOperations, canvasGraphSchema, diffCanvasGraphs, type CanvasOperation } from '@uvb/contracts';
import { canvasDatabase } from './helpers/canvas-database.js';

const graph = canvasGraphSchema.parse({
  nodes: [{ id: 'text', type: 'input.text', name: '文本', position: { x: 10, y: 20 }, config: { text: '原文' } }],
  edges: [], viewport: { x: 5, y: 6, zoom: 0.8 },
});
describe('durable canvas operations', () => {
  let database: Awaited<ReturnType<typeof canvasDatabase>> | undefined;
  afterEach(async () => { await database?.close(); database = undefined; });
  const setup = async () => {
    database = await canvasDatabase(graph);
    const { prisma, userId, canvasId } = database;
    const session = await prisma.canvasAgentSession.create({ data: { userId, canvasId, brain: { provider: 'codex', modelId: 'test-model', reasoningEffort: 'high' }, selection: [], status: 'RUNNING', epoch: 1 } });
    const apply = (operations: CanvasOperation[], requestId: string = randomUUID(), baseRevision = 0) => database!.service.applyOperations(userId, database!.projectId, canvasId, { operations, requestId, baseRevision }, { sessionId: session.id, epoch: 1 });
    return { ...database, session, apply };
  };
  it('merges simultaneous manual movement and two agent text edits on different fields, with replayable results', async () => {
    const { apply, service, userId, projectId, canvasId } = await setup();
    const moved = structuredClone(graph); moved.nodes[0]!.position.x = 150;
    const [movement, text, name] = await Promise.all([
      service.commit(userId, projectId, canvasId, { requestId: 'human', baseRevision: 0, changes: diffCanvasGraphs(graph, moved) }),
      apply([{ type: 'node.update', nodeId: 'text', content: [{ type: 'text', text: '新文案' }] }], 'agent-text'),
      apply([{ type: 'node.update', nodeId: 'text', name: '人物设定' }], 'agent-name'),
    ]);
    const saved = await service.getById(userId, projectId, canvasId);
    expect(saved.revision).toBe(3);
    expect(saved.graph.nodes[0]).toMatchObject({ name: '人物设定', position: { x: 150, y: 20 }, config: { text: '新文案', content: { template: '新文案' } } });
    expect(await apply([{ type: 'node.update', nodeId: 'text', content: [{ type: 'text', text: '新文案' }] }], 'agent-text')).toEqual(text);
    expect(await service.changes(userId, projectId, canvasId, 0)).toEqual([movement, text, name]);
  });
  it('reports exact conflicting fields and rolls back all operations and IDs in that batch', async () => {
    const { apply, service, userId, projectId, canvasId, prisma } = await setup();
    await apply([{ type: 'node.update', nodeId: 'text', content: [{ type: 'text', text: '先提交' }] }]);
    await expect(apply([{ type: 'node.create', ref: 'new', nodeType: 'generate.image' }, { type: 'node.update', nodeId: 'text', content: [{ type: 'text', text: '后提交' }] }], 'conflicting'))
      .rejects.toMatchObject({ code: 'CANVAS_FIELD_CONFLICT', details: { conflicts: expect.arrayContaining([expect.objectContaining({ id: 'text', path: ['config', 'text'], current: '先提交' })]) } });
    expect((await service.getById(userId, projectId, canvasId)).graph.nodes).toHaveLength(1);
    expect(await prisma.canvasMutation.findFirst({ where: { requestId: 'conflicting' } })).toBeNull();
  });
  it('keeps drafts, maps aliases in content/connections/groups and preserves the layout of existing nodes', async () => {
    const { apply, service, userId, projectId, canvasId } = await setup();
    const result = await apply([
      { type: 'node.create', ref: 'reference', nodeType: 'asset.reference' },
      { type: 'node.create', ref: 'image', nodeType: 'generate.image', content: [{ type: 'reference', nodeId: 'reference' }, { type: 'text', text: ' 暖色版' }] },
      { type: 'node.create', ref: 'draft', nodeType: 'generate.image', content: [{ type: 'text', text: '' }] },
      { type: 'group.create', ref: 'variants', name: '方案', nodeIds: ['image', 'draft'] },
    ]);
    const saved = await service.getById(userId, projectId, canvasId);
    expect(saved.graph.nodes[0]!.position).toEqual(graph.nodes[0]!.position);
    expect(saved.graph.nodes.find(node => node.id === result.idMap.image)).toMatchObject({ groupId: result.idMap.variants, config: { content: { mentions: [result.idMap.reference] } } });
    expect(result.diagnostics.length).toBeGreaterThan(0);
    await expect(apply([{ type: 'node.create', ref: 'bad', nodeType: 'generate.image', parameters: { generationCount: -1 } }], 'bad', result.revision)).rejects.toThrow();
    expect((await service.getById(userId, projectId, canvasId)).revision).toBe(result.revision);
  });
  it('serializes the team write gate with pending questions and stop, while manual edits remain available', async () => {
    const { apply, service, userId, projectId, canvasId, prisma, session } = await setup();
    await prisma.canvasAgentSession.update({ where: { id: session.id }, data: { status: 'WAITING' } });
    await expect(apply([{ type: 'node.delete', nodeIds: ['text'] }])).rejects.toMatchObject({ code: 'CANVAS_AGENT_PAUSED' });
    const changed = applyCanvasOperations(graph, [{ type: 'node.update', nodeId: 'text', name: '手工修改' }], randomUUID).graph;
    await service.commit(userId, projectId, canvasId, { requestId: 'manual-waiting', baseRevision: 0, changes: diffCanvasGraphs(graph, changed) });
    await prisma.canvasAgentSession.update({ where: { id: session.id }, data: { status: 'RUNNING', epoch: 2 } });
    await expect(apply([{ type: 'node.delete', nodeIds: ['text'] }], 'late-call', 1)).rejects.toMatchObject({ code: 'CANVAS_AGENT_PAUSED' });
    expect((await service.getById(userId, projectId, canvasId)).graph.nodes[0]!.name).toBe('手工修改');
  });
  it('retains revisions across settings and legacy full-graph saves', async () => {
    const { apply, service, userId, projectId, canvasId } = await setup();
    await service.updateSettings(userId, projectId, canvasId, { revision: 0, name: '新名称' });
    const result = await apply([{ type: 'node.update', nodeId: 'text', name: '旧版本的独立字段' }]);
    expect(result.revision).toBe(2);
    const current = await service.getById(userId, projectId, canvasId);
    const updated = structuredClone(current.graph); updated.nodes[0]!.position.y = 250;
    await service.save(userId, projectId, canvasId, { revision: 2, graph: updated });
    expect((await service.changes(userId, projectId, canvasId, 0)).map(change => change.revision)).toEqual([1, 2, 3]);
    await expect(service.save(userId, projectId, canvasId, { revision: 2, graph })).rejects.toMatchObject({ status: 409 });
  });
  it('cleans references and edges when a human deletes a node through incremental autosave', async () => {
    const { apply, service, userId, projectId, canvasId } = await setup();
    const created = await apply([{ type: 'node.create', ref: 'image', nodeType: 'generate.image', content: [{ type: 'reference', nodeId: 'text' }, { type: 'text', text: ' 暖色版' }] }]);
    const before = (await service.getById(userId, projectId, canvasId)).graph;
    const after = structuredClone(before); after.nodes = after.nodes.filter(node => node.id !== 'text');
    const result = await service.commit(userId, projectId, canvasId, { requestId: 'manual-delete', baseRevision: created.revision, changes: diffCanvasGraphs(before, after) });
    const saved = (await service.getById(userId, projectId, canvasId)).graph;
    expect(saved.edges).toEqual([]);
    expect(saved.nodes[0]).toMatchObject({ config: { prompt: '文本 暖色版', content: { template: '文本 暖色版', mentions: [] } } });
    expect(result.changes).toEqual(expect.arrayContaining([expect.objectContaining({ id: created.idMap.image, path: ['config', 'content'] })]));
  });
  it('reports a conflict when deletion cleanup would overwrite a concurrent prompt edit', async () => {
    const { apply, service, userId, projectId, canvasId } = await setup();
    const created = await apply([{ type: 'node.create', ref: 'image', nodeType: 'generate.image', content: [{ type: 'reference', nodeId: 'text' }, { type: 'text', text: ' 暖色版' }] }]);
    const before = (await service.getById(userId, projectId, canvasId)).graph;
    const after = structuredClone(before); after.nodes = after.nodes.filter(node => node.id !== 'text');
    await apply([{ type: 'node.update', nodeId: created.idMap.image!, content: [{ type: 'reference', nodeId: 'text' }, { type: 'text', text: ' 冷色版' }] }], 'new-prompt', created.revision);
    await expect(service.commit(userId, projectId, canvasId, { requestId: 'conflicting-delete', baseRevision: created.revision, changes: diffCanvasGraphs(before, after) }))
      .rejects.toMatchObject({ code: 'CANVAS_FIELD_CONFLICT', details: { conflicts: expect.arrayContaining([expect.objectContaining({ id: created.idMap.image, path: ['config', 'content'] })]) } });
    const saved = (await service.getById(userId, projectId, canvasId)).graph;
    expect(saved.nodes.some(node => node.id === 'text')).toBe(true);
    expect(saved.nodes.find(node => node.id === created.idMap.image)?.config.content?.template).toContain('冷色版');
  });
});
