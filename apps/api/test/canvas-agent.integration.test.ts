import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { generateCanvasAgentTitle } from '../src/canvas-agent/canvas-agent-title.js';
import { canvasAgentInstructions } from '../src/canvas-agent/canvas-agent-instructions.js';
import { CanvasAgentService } from '../src/canvas-agent/canvas-agent.service.js';
import { CanvasAgentToolsService } from '../src/canvas-agent/canvas-agent-tools.service.js';
import { MusicLookupService } from '../src/canvas-agent/music-lookup.service.js';
import { MusicCanvasService } from '../src/canvas-agent/music-canvas.service.js';
import { MINIMAX_H3_SYSTEM_SKILL, SYSTEM_SKILLS } from '../src/skills/system-skills.js';
import { canvasDatabase } from './helpers/canvas-database.js';
import type { CanvasAgentBrain } from '@uvb/contracts';

vi.mock('../src/canvas-agent/canvas-agent-title.js', () => ({ generateCanvasAgentTitle: vi.fn() }));
beforeEach(() => { vi.mocked(generateCanvasAgentTitle).mockReset().mockResolvedValue('参考图的三个方案'); });

class Harness {
  listeners: Array<(method: string, params: unknown) => void> = [];
  closeListeners: Array<(error: Error) => void> = [];
  handler!: (method: string, params: unknown, requestId: unknown) => Promise<unknown>;
  threads = new Map<string, { id: string; parentThreadId: string | null; model: string; modelProvider: string; reasoningEffort: string; turnId?: string }>();
  starts: Record<string, any>[] = [];
  turns: Record<string, any>[] = [];
  resumes: Record<string, any>[] = [];
  unsubscribed: string[] = [];
  interrupted: string[] = [];
  beforeTurnResponse?: () => Promise<void>;
  onNotification(listener: typeof this.listeners[number]) { this.listeners.push(listener); return () => {}; }
  onClose(listener: typeof this.closeListeners[number]) { this.closeListeners.push(listener); return () => {}; }
  setRequestHandler(handler: typeof this.handler) { this.handler = handler; }
  emit(method: string, params: unknown) { this.listeners.forEach(listener => listener(method, params)); }
  async request(method: string, params: Record<string, any>) {
    if (method === 'thread/start') {
      this.starts.push(params);
      const thread = { id: randomUUID(), parentThreadId: null, model: params.model, modelProvider: params.modelProvider, reasoningEffort: params.config.model_reasoning_effort };
      this.threads.set(thread.id, thread); return { thread };
    }
    if (method === 'thread/read' || method === 'thread/resume') {
      if (method === 'thread/resume') this.resumes.push(params);
      const thread = this.threads.get(params.threadId)!;
      return { thread, initialTurnsPage: params.initialTurnsPage && thread.turnId ? { data: [{ id: thread.turnId, status: 'inProgress', items: [] }] } : null };
    }
    if (method === 'thread/unsubscribe') { this.unsubscribed.push(params.threadId); return { status: 'unsubscribed' }; }
    if (method === 'turn/start') {
      this.turns.push(params);
      const thread = this.threads.get(params.threadId)!;
      thread.turnId = randomUUID();
      this.emit('turn/started', { threadId: thread.id, turn: { id: thread.turnId, status: 'inProgress' } });
      await this.beforeTurnResponse?.();
      return { turn: { id: thread.turnId } };
    }
    if (method === 'turn/interrupt') { this.interrupted.push(params.turnId); return {}; }
    throw new Error('Unexpected method ' + method);
  }
  spawn(parentThreadId: string) {
    const thread = { ...this.threads.get(parentThreadId)!, id: randomUUID(), parentThreadId, turnId: randomUUID() };
    this.threads.set(thread.id, thread);
    this.emit('thread/started', { thread });
    this.emit('turn/started', { threadId: thread.id, turn: { id: thread.turnId, status: 'inProgress' } });
    return thread;
  }
  call(threadId: string, tool: string, args: unknown, callId: string = randomUUID()) {
    return this.handler('item/tool/call', { threadId, turnId: this.threads.get(threadId)!.turnId, callId, tool, arguments: args }, callId);
  }
  ask(threadId: string, itemId: string = randomUUID()) {
    return this.handler('item/tool/requestUserInput', {
      threadId, turnId: this.threads.get(threadId)!.turnId, itemId,
      isBlocking: true, autoResolutionMs: 1,
      questions: [{ id: 'direction', header: '颗粒度', question: '三个方案指什么？', isOther: true, isSecret: false, options: [{ label: '三个风格', description: '改变视觉风格' }, { label: '三个构图', description: '改变画面构图' }] }],
    }, itemId);
  }
}

describe('canvas Agent lifecycle with durable questions and team state', () => {
  let db: Awaited<ReturnType<typeof canvasDatabase>> | undefined;
  const services: CanvasAgentService[] = [];
  afterEach(async () => { await Promise.all(services.map(service => service.onModuleDestroy())); services.length = 0; await db?.close(); db = undefined; });
  async function setup(provider: 'codex' | 'deepseek' = 'codex') {
    db = await canvasDatabase();
    const harness = new Harness();
    const runtime = { retain: async () => () => {}, withClient: async (_user: string, work: (client: Harness) => unknown) => work(harness) };
    const codex = { getStatus: async () => ({ state: 'CONNECTED' }), models: async () => [{ id: 'test-model', supportedReasoningEfforts: [{ effort: 'high' }], inputModalities: ['text'] }] };
    const textProviders = { connection: () => ({ baseUrl: 'https://api.deepseek.com/v1', apiKey: 'not-used' }) };
    const music = new MusicLookupService();
    const musicCanvas = new MusicCanvasService(db.prisma, db.service, music, { search: async () => [] } as never);
    const audio = { analyze: vi.fn().mockResolvedValue({ analysis: '有稳定鼓点和钢琴声', startMs: 0, endMs: 4000, complete: true }) };
    const tools = new CanvasAgentToolsService(db.service, db.prisma, {} as never, { get: async () => ({}) } as never, { list: async () => [] } as never, { list: async () => [] } as never, music, musicCanvas, audio as never);
    const makeService = () => {
      const service = new CanvasAgentService(db!.prisma, db!.service, runtime as never, codex as never, textProviders as never, tools);
      services.push(service); return service;
    };
    const agent = makeService();
    const brain: CanvasAgentBrain = { provider, modelId: 'test-model', reasoningEffort: 'high' };
    if (provider === 'deepseek') {
      const config = await db.prisma.textProviderConfig.create({ data: { userId: db.userId, kind: 'deepseek', name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', apiKeyCiphertext: 'not-used', apiKeyIv: 'not-used', apiKeyAuthTag: 'not-used', apiKeyHint: 'test', discoveredModels: ['test-model'], manualModels: [], visionModelIds: [] } });
      brain.providerConfigId = config.id;
    }
    const session = await agent.create(db.userId, { projectId: db.projectId, canvasId: db.canvasId, brain });
    await agent.message(db.userId, session.id, { text: '基于参考做三个方案', selectedNodeIds: [] });
    const root = (await agent.get(db.userId, session.id)).threads.find(thread => !thread.parentThreadId)!;
    return { ...db, agent, makeService, harness, codex, brain, music, audio, sessionId: session.id, root };
  }
  it.each(['codex', 'deepseek'] as const)('%s can analyze referenced audio without vision, but cannot read other canvas or user assets', async provider => {
    const { prisma, userId, projectId, canvasId, service, audio, harness, root, agent, sessionId } = await setup(provider);
    const source = await prisma.asset.create({ data: { userId, kind: 'AUDIO', status: 'READY', originalName: 'take.wav', mimeType: 'audio/wav', size: 4000n, r2Key: randomUUID() } });
    const input = { assetId: source.id };
    expect(await harness.call(root.id, 'canvas_analyze_audio', input)).toMatchObject({ success: false });
    expect(audio.analyze).not.toHaveBeenCalled();
    await service.commit(userId, projectId, canvasId, { baseRevision: 0, requestId: randomUUID(), operations: [
      { type: 'node.create', ref: 'audio', nodeType: 'asset.reference', name: '声音参考', parameters: { assetIds: [source.id] } },
    ] });
    const before = await service.getById(userId, projectId, canvasId);
    const result = await harness.call(root.id, 'canvas_analyze_audio', input);
    expect(result).toMatchObject({ success: true, contentItems: [expect.objectContaining({ text: expect.stringContaining('钢琴声') })] });
    expect(audio.analyze).toHaveBeenCalledWith(userId, { assetId: source.id, startMs: 0 });
    expect(await service.getById(userId, projectId, canvasId)).toEqual(before);
    expect((await agent.events(userId, sessionId)).filter(event => event.type === 'tool.completed' && event.data.tool === 'canvas_analyze_audio').every(event => !event.data.changeSet)).toBe(true);
    const stranger = await prisma.user.create({ data: { email: 'audio-stranger@example.test', displayName: 'Other', passwordHash: 'unused' } });
    await prisma.asset.update({ where: { id: source.id }, data: { userId: stranger.id } });
    expect(await harness.call(root.id, 'canvas_analyze_audio', input)).toMatchObject({ success: false });
    expect(audio.analyze).toHaveBeenCalledTimes(1);
  });
  it.each(['codex', 'deepseek'] as const)('%s reloads the existing thread with current base instructions before continuing', async provider => {
    const { harness, root, agent, userId, sessionId } = await setup(provider);
    const request = vi.spyOn(harness, 'request');
    harness.emit('turn/completed', { threadId: root.id, turn: { id: harness.threads.get(root.id)!.turnId, status: 'completed' } });
    await vi.waitFor(async () => expect((await agent.get(userId, sessionId)).status).toBe('IDLE'));
    await agent.message(userId, sessionId, { text: '按最新约束修正人物设定图', selectedNodeIds: [] });
    expect((await agent.get(userId, sessionId)).threads.find(thread => !thread.parentThreadId)?.id).toBe(root.id);
    expect(harness.starts).toHaveLength(1);
    expect(harness.unsubscribed).toContain(root.id);
    expect(harness.resumes.at(-1)).toMatchObject({ threadId: root.id, baseInstructions: canvasAgentInstructions });
    const methods = request.mock.calls.map(([method]) => method);
    expect(methods.indexOf('thread/unsubscribe')).toBeLessThan(methods.indexOf('thread/resume'));
    expect(methods.indexOf('thread/resume')).toBeLessThan(methods.indexOf('turn/start'));
    expect(harness.turns.at(-1)?.input[0].text).toContain('按最新约束修正人物设定图');
  });
  it('keeps lyric lookup read-only and publishes only explicit materialization as a canvas change', async () => {
    const { harness, root, music, agent, userId, sessionId, service, projectId, canvasId } = await setup();
    vi.spyOn(music, 'lyrics').mockResolvedValue({ source: 'LRCLIB', recordId: 42, title: '测试歌曲', artist: '测试歌手', album: '', durationSeconds: 30,
      instrumental: false, hasLyrics: true, hasTimedLyrics: true, sourceUrl: 'https://example.test/42', plainLyrics: '测试文字', syncedLyrics: '[00:01.00]测试文字', timing: 'recording-specific-lyric-timestamps', note: '' });
    expect(await harness.call(root.id, 'music_lyrics', { recordId: 42 })).toMatchObject({ success: true });
    expect((await service.getById(userId, projectId, canvasId)).graph.nodes).toHaveLength(0);
    expect((await agent.events(userId, sessionId)).find(event => event.type === 'tool.completed')?.data.changeSet).toBeUndefined();
    expect(await harness.call(root.id, 'music_add_to_canvas', { recordId: 42 })).toMatchObject({ success: true });
    const completed = (await agent.events(userId, sessionId)).find(event => event.type === 'tool.completed' && event.data.tool === 'music_add_to_canvas');
    expect(completed?.data.changeSet).toMatchObject({ revision: 1, changes: expect.arrayContaining([expect.objectContaining({ entity: 'node' })]) });
  });
  it.each(['codex', 'deepseek'] as const)('%s persists global defaults independently of Codex login', async provider => {
    const { agent, codex, brain, userId, projectId, canvasId, sessionId } = await setup(provider);
    codex.getStatus = async () => ({ state: 'DISCONNECTED' });
    expect(await agent.saveSettings(userId, brain)).toEqual({ brain });
    expect(await agent.settings(userId)).toEqual({ brain });
    await agent.stop(userId, sessionId);
    if (provider === 'codex') await expect(agent.create(userId, { projectId, canvasId, brain })).rejects.toMatchObject({ code: 'CODEX_LOGIN_REQUIRED' });
    else expect((await agent.create(userId, { projectId, canvasId, brain })).brain).toEqual(brain);
    await expect(agent.saveSettings(userId, { ...brain, modelId: 'removed-model' })).rejects.toThrow();
    expect(await agent.settings(userId)).toEqual({ brain });
  });
  it.each(['codex', 'deepseek'] as const)('%s automatically names from the first question, persists the title, and does not rename on follow-up or restart', async provider => {
    const { agent, makeService, userId, sessionId, brain } = await setup(provider);
    await vi.waitFor(async () => expect((await agent.get(userId, sessionId)).title).toBe('参考图的三个方案'));
    expect(generateCanvasAgentTitle).toHaveBeenCalledExactlyOnceWith(expect.anything(), brain, '基于参考做三个方案', expect.any(AbortSignal));
    await agent.stop(userId, sessionId);
    await agent.message(userId, sessionId, { text: '再加一个方案', selectedNodeIds: [] });
    expect(generateCanvasAgentTitle).toHaveBeenCalledTimes(1);
    expect((await makeService().get(userId, sessionId)).title).toBe('参考图的三个方案');
    expect((await agent.events(userId, sessionId)).filter(event => event.type === 'session.named')).toHaveLength(1);
  });
  it('keeps the conversation usable after naming fails and retries with the original question', async () => {
    vi.mocked(generateCanvasAgentTitle).mockRejectedValueOnce(new Error('provider unavailable'));
    const { agent, userId, sessionId } = await setup();
    await vi.waitFor(() => expect(generateCanvasAgentTitle).toHaveBeenCalledTimes(1));
    expect(await agent.get(userId, sessionId)).toMatchObject({ status: 'RUNNING', title: '基于参考做三个方案' });
    await agent.stop(userId, sessionId);
    await agent.message(userId, sessionId, { text: '完全不同的后续问题', selectedNodeIds: [] });
    await vi.waitFor(async () => expect((await agent.get(userId, sessionId)).title).toBe('参考图的三个方案'));
    expect(vi.mocked(generateCanvasAgentTitle).mock.calls[1]?.[2]).toBe('基于参考做三个方案');
  });
  it('resolves explicit node mentions and records tool arguments and results for replay', async () => {
    const { harness, root, agent, userId, sessionId } = await setup();
    const args = { baseRevision: 0, operations: [{ type: 'node.create', ref: 'reference', nodeType: 'input.text', name: '风格参考' }] };
    await harness.call(root.id, 'canvas_apply', args, 'create-reference');
    const events = await agent.events(userId, sessionId);
    expect(events.find(event => event.type === 'tool.started')?.data).toMatchObject({ callId: 'create-reference', arguments: args });
    const result = events.find(event => event.type === 'tool.completed')!.data;
    expect(result).toMatchObject({ success: true, durationMs: expect.any(Number), output: [expect.objectContaining({ type: 'text' })] });
    const id = (result.changeSet as { idMap: Record<string, string> }).idMap.reference!;
    await agent.stop(userId, sessionId);
    await agent.message(userId, sessionId, { text: '根据 {{node:' + id + '}} 创建方案', selectedNodeIds: [] });
    const replay = await agent.events(userId, sessionId);
    expect(replay.filter(event => event.type === 'user.message').at(-1)?.data).toMatchObject({ references: [{ nodeId: id, name: '风格参考' }] });
    expect(JSON.stringify(harness.turns.at(-1))).toContain(id);
    expect(JSON.parse(JSON.stringify(harness.turns.at(-1))).input[0].text).toContain('{{node:' + id + '}}');
    expect(await harness.call(root.id, 'canvas_inspect', {})).toMatchObject({ success: true });
    await agent.stop(userId, sessionId);
    const count = harness.turns.length;
    await expect(agent.message(userId, sessionId, { text: '{{node:deleted}}', selectedNodeIds: [] })).rejects.toMatchObject({ code: 'CANVAS_REFERENCE_NOT_FOUND' });
    expect(harness.turns).toHaveLength(count);
  });
  it('preserves a child’s inline references through storage and inspection, with dependencies kept out of the body', async () => {
    const { harness, root, service, userId, projectId, canvasId } = await setup();
    const child = harness.spawn(root.id);
    const content = [
      { type: 'text', text: 'subject_definitions:\nMan: ' }, { type: 'reference', nodeId: 'person' },
      { type: 'text', text: '\nScene: ' }, { type: 'reference', nodeId: 'scene' },
      { type: 'text', text: '\ndetailed_description:\nThe man returns to ' }, { type: 'reference', nodeId: 'scene' },
      { type: 'text', text: '.\nnon_diegetic_music:\nN/A' },
    ];
    const applied = await harness.call(child.id, 'canvas_apply', { baseRevision: 0, operations: [
      ...['person', 'scene', 'plan'].map(ref => ({ type: 'node.create', ref, nodeType: 'input.text', name: ref })),
      { type: 'node.create', ref: 'video', nodeType: 'generate.video', content },
      { type: 'edge.connect', source: 'plan', target: 'video', referenceRole: 'context' },
    ] }) as { success: boolean; contentItems: Array<{ text: string }> };
    expect(applied.success).toBe(true);
    const { idMap } = JSON.parse(applied.contentItems[0]!.text) as { idMap: Record<string, string> };
    const { graph } = await service.getById(userId, projectId, canvasId);
    const video = graph.nodes.find(node => node.id === idMap.video)!;
    expect(video.config.content?.template).toBe('subject_definitions:\nMan: {{node:' + idMap.person + '}}\nScene: {{node:' + idMap.scene + '}}\ndetailed_description:\nThe man returns to {{node:' + idMap.scene + '}}.\nnon_diegetic_music:\nN/A');
    expect(video.config.content?.mentions).toEqual([idMap.person, idMap.scene]);
    expect(graph.edges.filter(edge => edge.target === video.id).map(edge => edge.source).sort()).toEqual([idMap.person, idMap.scene, idMap.plan].sort());
    const inspected = await harness.call(root.id, 'canvas_inspect', { nodeIds: [video.id] }) as { contentItems: Array<{ text: string }> };
    expect(JSON.parse(inspected.contentItems[0]!.text).nodes.find((node: { id: string }) => node.id === video.id).content)
      .toEqual(content.map(part => part.type === 'reference' ? { ...part, nodeId: idMap[part.nodeId!] } : part));
  });
  it.each(['codex', 'deepseek'] as const)('%s uses the same canvas and music tools and native answers, including child writes', async provider => {
    const { harness, root, agent, userId, sessionId, service, projectId, canvasId } = await setup(provider);
    expect(harness.starts[0]!.dynamicTools.map((tool: { name: string }) => tool.name)).toEqual(['canvas_inspect', 'canvas_capabilities', 'canvas_inspect_asset', 'canvas_analyze_audio', 'canvas_apply', 'music_search', 'music_lyrics', 'music_add_to_canvas', 'skill_read']);
    expect(harness.starts[0]!.config['agents.default_subagent_model']).toBe('test-model');
    expect(harness.starts[0]!.config['features.multi_agent_v2.multi_agent_mode_hint_text']).toContain('允许自主分工');
    expect(await harness.call(root.id, 'canvas_capabilities', { nodeTypes: ['generate.image'] })).toMatchObject({ success: true });
    const child = harness.spawn(root.id);
    const questionPromise = harness.ask(child.id).catch(error => error);
    await expect.poll(async () => (await agent.get(userId, sessionId)).status).toBe('WAITING');
    const pending = (await agent.get(userId, sessionId)).questions[0]!;
    const operation = { baseRevision: 0, operations: [{ type: 'node.create', ref: 'image', nodeType: 'generate.image', content: [{ type: 'text', text: '第一种风格' }] }] };
    expect(await harness.call(root.id, 'canvas_apply', operation)).toMatchObject({ success: false });
    expect(await harness.call(child.id, 'canvas_apply', operation)).toMatchObject({ success: false });
    await new Promise(resolve => setTimeout(resolve, 20));
    expect((await agent.get(userId, sessionId)).questions).toHaveLength(1);
    await expect(agent.answer(userId, sessionId, pending.id, { answers: {} })).rejects.toMatchObject({ code: 'CANVAS_ANSWER_REQUIRED' });
    const answer = { answers: { direction: { answers: ['三个风格'] } } };
    await agent.answer(userId, sessionId, pending.id, answer);
    expect(await questionPromise).toEqual(answer);
    const first = await harness.call(child.id, 'canvas_apply', operation, 'create-image');
    expect(first).toMatchObject({ success: true });
    expect(await harness.call(child.id, 'canvas_apply', operation, 'create-image')).toEqual(first);
    expect((await service.getById(userId, projectId, canvasId)).graph.nodes).toHaveLength(1);
    expect((await agent.get(userId, sessionId)).threads.map(thread => thread.id)).toContain(child.id);
  });
  it('keeps multiple pending questions blocking the team until every real answer arrives', async () => {
    const { harness, root, agent, userId, sessionId } = await setup();
    const child = harness.spawn(root.id);
    const one = harness.ask(root.id).catch(error => error), two = harness.ask(child.id).catch(error => error);
    await expect.poll(async () => (await agent.get(userId, sessionId)).questions.length).toBe(2);
    const pending = (await agent.get(userId, sessionId)).questions;
    await agent.answer(userId, sessionId, pending[0]!.id, { answers: { direction: { answers: ['用户自定义方向'] } } });
    expect((await agent.get(userId, sessionId)).status).toBe('WAITING');
    await agent.answer(userId, sessionId, pending[1]!.id, { answers: { direction: { answers: ['三个构图'] } } });
    await Promise.all([one, two]);
    expect((await agent.get(userId, sessionId)).status).toBe('RUNNING');
  });
  it('attaches the AI-named native plan step to each thread without leaking stages across threads or turns', async () => {
    const { harness, root, agent, userId, sessionId } = await setup();
    const rootTurn = harness.threads.get(root.id)!.turnId;
    harness.emit('turn/plan/updated', { threadId: root.id, turnId: rootTurn, explanation: null, plan: [{ step: '调研歌曲', status: 'inProgress' }, { step: '写入内容', status: 'pending' }] });
    await harness.call(root.id, 'canvas_inspect', {}, 'root-research');
    const child = harness.spawn(root.id);
    await harness.call(child.id, 'canvas_inspect', {}, 'child-no-plan');
    harness.emit('turn/plan/updated', { threadId: child.id, turnId: child.turnId, explanation: null, plan: [{ step: '整理人物', status: 'inProgress' }] });
    await harness.call(child.id, 'canvas_inspect', {}, 'child-research');
    harness.emit('turn/plan/updated', { threadId: root.id, turnId: rootTurn, explanation: null, plan: [{ step: '调研歌曲', status: 'completed' }, { step: '写入内容', status: 'inProgress' }] });
    harness.emit('item/started', { threadId: root.id, turnId: rootTurn, item: { id: 'send-child-task', type: 'collabAgentToolCall', tool: 'sendInput', receiverThreadIds: [child.id], prompt: '补充人物描述' } });
    await harness.call(root.id, 'canvas_inspect', {}, 'root-write');
    harness.emit('turn/plan/updated', { threadId: root.id, turnId: rootTurn, explanation: null, plan: [{ step: '调研歌曲', status: 'completed' }, { step: '写入内容', status: 'completed' }] });
    await harness.call(root.id, 'canvas_inspect', {}, 'completed-plan');
    await agent.stop(userId, sessionId);
    await agent.message(userId, sessionId, { text: '再检查一下', selectedNodeIds: [] });
    await harness.call(root.id, 'canvas_inspect', {}, 'next-turn');
    const events = await agent.events(userId, sessionId);
    const started = (id: string) => events.find(event => event.type === 'tool.started' && event.data.callId === id)!.data;
    expect(started('root-research').stage).toEqual({ id: rootTurn + ':0', name: '调研歌曲' });
    expect(started('root-write').stage).toEqual({ id: rootTurn + ':1', name: '写入内容' });
    expect(started('child-research').stage).toEqual({ id: child.turnId + ':0', name: '整理人物' });
    expect(started('child-no-plan')).not.toHaveProperty('stage');
    expect(started('completed-plan')).not.toHaveProperty('stage');
    expect(started('next-turn')).not.toHaveProperty('stage');
    expect(events.find(event => event.type === 'collaboration' && event.data.itemId === 'send-child-task')?.data.stage).toEqual({ id: rootTurn + ':1', name: '写入内容' });
  });
  it('loads the existing MiniMax skill only on request and advertises the enabled AutoDL 768p preference', async () => {
    const { harness, root, prisma, userId } = await setup();
    await prisma.autoDlConfig.create({ data: { userId, apiTokenCiphertext: 'unused', apiTokenIv: 'unused', apiTokenAuthTag: 'unused', apiTokenHint: 'test' } });
    const decoded = async (args: unknown) => {
      const result = await harness.call(root.id, 'canvas_capabilities', args) as { contentItems: Array<{ text: string }> };
      return JSON.parse(result.contentItems[0]!.text);
    };
    const summary = await decoded({ nodeTypes: ['generate.video'] });
    expect(summary).not.toHaveProperty('promptGuidance');
    expect(summary.video.preferred).toEqual({ provider: 'autodl', autoDlModel: 'minimax_h3_lightx2v_v5_15s', resolution: '768p' });
    expect(summary.video.promptSkill.name).toBe('h3-prompt-writing');
    const guidance = await decoded({ nodeTypes: ['generate.video'], guide: 'minimax-h3' });
    expect(guidance.promptGuidance).toEqual(MINIMAX_H3_SYSTEM_SKILL.version);
    await prisma.autoDlConfig.update({ where: { userId }, data: { enabled: false } });
    expect((await decoded({ nodeTypes: ['generate.video'] })).video.preferred).toBeNull();
  });
  it.each(['codex', 'deepseek'] as const)('%s discovers skills without loading their bodies and reads only the requested resource in parent and child threads', async provider => {
    const { harness, root, agent, userId, sessionId, service, projectId, canvasId } = await setup(provider);
    const instructions = harness.starts[0]!.baseInstructions as string;
    for (const skill of SYSTEM_SKILLS) {
      expect(instructions).toContain(skill.description);
      expect(instructions).not.toContain(skill.version.promptTemplate);
      for (const resource of Object.values(skill.version.resources)) expect(instructions).not.toContain(resource);
    }
    const read = async (threadId: string, tool: string, args: unknown) => {
      const result = await harness.call(threadId, tool, args) as { success: boolean; contentItems: Array<{ text: string }> };
      expect(result.success).toBe(true);
      return JSON.parse(result.contentItems[0]!.text);
    };
    const catalog = await read(root.id, 'canvas_capabilities', { nodeTypes: ['input.text'] });
    const child = harness.spawn(root.id);
    let reads = 0;
    for (const skill of SYSTEM_SKILLS) {
      expect(catalog.skills).toContainEqual(expect.objectContaining({ name: skill.name, description: skill.description }));
      expect(JSON.stringify(catalog)).not.toContain(JSON.stringify(skill.version.promptTemplate));
      const body = await read(root.id, 'skill_read', { name: skill.name });
      reads++;
      expect(body).toEqual({ name: skill.name, version: skill.version.version, instructions: skill.version.promptTemplate, resources: Object.keys(skill.version.resources) });
      expect(body).not.toHaveProperty('content');
      for (const [path, content] of Object.entries(skill.version.resources)) {
        expect(JSON.stringify(catalog)).not.toContain(JSON.stringify(content));
        const resource = await read(child.id, 'skill_read', { name: skill.name, resource: path });
        reads++;
        expect(resource).toEqual({ name: skill.name, version: skill.version.version, resource: path, content });
        expect(resource).not.toHaveProperty('instructions');
      }
    }
    expect((await service.getById(userId, projectId, canvasId)).revision).toBe(0);
    const completed = (await agent.events(userId, sessionId)).filter(event => event.type === 'tool.completed' && event.data.tool === 'skill_read');
    expect(completed).toHaveLength(reads);
    expect(completed.every(event => !event.data.changeSet)).toBe(true);
  });

  it('reads only enabled skills owned by the current user and rejects unknown resource paths', async () => {
    const { harness, root, prisma, userId } = await setup();
    const other = await prisma.user.create({ data: { email: 'other@example.test', displayName: 'Other', passwordHash: 'unused' } });
    const add = (owner: string, name: string, enabled: boolean) => prisma.skill.create({ data: {
      userId: owner, name, enabled, description: 'Task-specific instructions',
      versions: { create: { version: '1.0.0', sourceType: 'ZIP', manifest: {}, checksum: name, promptTemplate: 'Only the requested workflow', resources: { 'references/detail.md': 'Requested detail', 'references/unrelated.md': 'Unrequested detail' } } },
    } });
    await add(userId, 'enabled-workflow', true);
    await add(userId, 'disabled-workflow', false);
    await add(other.id, 'private-workflow', true);
    const read = async (args: unknown) => harness.call(root.id, 'skill_read', args) as Promise<{ success: boolean; contentItems: Array<{ text: string }> }>;
    const available = await read({ name: 'enabled-workflow' });
    expect(available.success).toBe(true);
    expect(JSON.parse(available.contentItems[0]!.text)).toMatchObject({ instructions: 'Only the requested workflow', resources: ['references/detail.md', 'references/unrelated.md'] });
    const detail = await read({ name: 'enabled-workflow', resource: 'references/detail.md' });
    expect(JSON.parse(detail.contentItems[0]!.text)).toMatchObject({ content: 'Requested detail' });
    expect(detail.contentItems[0]!.text).not.toContain('Unrequested detail');
    for (const name of ['disabled-workflow', 'private-workflow', 'missing-workflow']) {
      const denied = await read({ name });
      expect(denied.success).toBe(false);
      expect(JSON.parse(denied.contentItems[0]!.text).code).toBe('SKILL_NOT_FOUND');
    }
    for (const resource of ['../SKILL.md', 'toString', 'references/missing.md']) {
      const denied = await read({ name: 'mv-production', resource });
      expect(denied.success).toBe(false);
      expect(JSON.parse(denied.contentItems[0]!.text).code).toBe('SKILL_RESOURCE_NOT_FOUND');
    }
  });

  it('records native child assignments and collaboration prompts for the child detail view', async () => {
    const { harness, root, agent, userId, sessionId } = await setup();
    const child = harness.spawn(root.id);
    harness.emit('item/completed', { threadId: root.id, item: { id: 'spawn', type: 'collabAgentToolCall', tool: 'spawnAgent', status: 'completed', receiverThreadIds: [child.id], prompt: '设计三个构图方案' } });
    harness.emit('item/completed', { threadId: child.id, item: { id: 'task', type: 'userMessage', content: [{ type: 'text', text: '设计三个构图方案', text_elements: [] }] } });
    await expect.poll(async () => (await agent.events(userId, sessionId)).find(event => event.type === 'thread.task')?.data.text).toBe('设计三个构图方案');
    expect((await agent.events(userId, sessionId)).find(event => event.type === 'collaboration')?.data).toMatchObject({ itemId: 'spawn', prompt: '设计三个构图方案', receiverThreadIds: [child.id] });
  });
  it('does not resume stopped work merely because its pending question is answered', async () => {
    const { harness, root, agent, userId, sessionId, service, projectId, canvasId } = await setup();
    const question = harness.ask(root.id).catch(error => error);
    await expect.poll(async () => (await agent.get(userId, sessionId)).questions.length).toBe(1);
    const pending = (await agent.get(userId, sessionId)).questions[0]!;
    await agent.stop(userId, sessionId);
    expect(await question).toBeInstanceOf(Error);
    await agent.answer(userId, sessionId, pending.id, { answers: { direction: { answers: ['三个构图'] } } });
    expect((await agent.get(userId, sessionId)).status).toBe('STOPPED');
    await expect(harness.call(root.id, 'canvas_apply', { baseRevision: 0, operations: [{ type: 'node.create', ref: 'late', nodeType: 'input.text' }] })).rejects.toThrow();
    expect((await service.getById(userId, projectId, canvasId)).revision).toBe(0);
  });
  it('restores a persisted pending question after process restart and continues with its actual answer', async () => {
    const { harness, root, agent, makeService, userId, sessionId } = await setup();
    const native = harness.ask(root.id).catch(error => error);
    await expect.poll(async () => (await agent.get(userId, sessionId)).questions.length).toBe(1);
    const pending = (await agent.get(userId, sessionId)).questions[0]!;
    agent.onModuleDestroy();
    expect(await native).toBeInstanceOf(Error);
    const restored = makeService(); await restored.onModuleInit();
    expect((await restored.get(userId, sessionId)).questions[0]!.id).toBe(pending.id);
    await restored.resume(userId, sessionId);
    expect((await restored.get(userId, sessionId)).status).toBe('WAITING');
    await restored.answer(userId, sessionId, pending.id, { answers: { direction: { answers: ['三个风格'] } } });
    expect((await restored.get(userId, sessionId)).status).toBe('RUNNING');
    expect(harness.starts).toHaveLength(1);
  });
  it('handles the native server clearing a question without inventing an answer', async () => {
    const { harness, root, agent, userId, sessionId } = await setup();
    const native = harness.ask(root.id, 'native-question').catch(error => error);
    await expect.poll(async () => (await agent.get(userId, sessionId)).questions.length).toBe(1);
    harness.emit('serverRequest/resolved', { threadId: root.id, requestId: 'native-question' });
    expect(await native).toBeInstanceOf(Error);
    const pending = (await agent.get(userId, sessionId)).questions[0]!;
    expect((await agent.get(userId, sessionId)).status).toBe('WAITING');
    await agent.answer(userId, sessionId, pending.id, { answers: { direction: { answers: ['三个构图'] } } });
    expect((await agent.get(userId, sessionId)).status).toBe('RUNNING');
  });
  it('rejects a child that overrides the selected model before any canvas mutation', async () => {
    const { harness, root, service, userId, projectId, canvasId } = await setup();
    const child = harness.spawn(root.id); child.model = 'different-model';
    await expect(harness.call(child.id, 'canvas_apply', { baseRevision: 0, operations: [{ type: 'node.create', ref: 'bad', nodeType: 'input.text' }] })).rejects.toThrow('继承');
    expect((await service.getById(userId, projectId, canvasId)).revision).toBe(0);
    expect(harness.interrupted).toContain(child.turnId);
  });
  it('attaches native v2 subAgentActivity children before their first official question', async () => {
    const { harness, root, agent, userId, sessionId } = await setup();
    const child = { ...harness.threads.get(root.id)!, id: randomUUID(), parentThreadId: root.id, turnId: randomUUID() };
    harness.threads.set(child.id, child);
    harness.emit('item/started', { threadId: root.id, item: { type: 'subAgentActivity', kind: 'started', agentThreadId: child.id, agentPath: '/root/方案设计' } });
    const question = harness.ask(child.id).catch(error => error);
    await expect.poll(async () => (await agent.get(userId, sessionId)).questions.length).toBe(1);
    const pending = (await agent.get(userId, sessionId)).questions[0]!;
    await agent.answer(userId, sessionId, pending.id, { answers: { direction: { answers: ['三个风格'] } } });
    expect(await question).toEqual({ answers: { direction: { answers: ['三个风格'] } } });
    expect((await agent.get(userId, sessionId)).threads).toContainEqual(expect.objectContaining({ id: child.id, name: '方案设计' }));
  });
  it('interrupts a turn whose start response arrives after Stop', async () => {
    const { harness, agent, userId, sessionId, root } = await setup();
    await agent.stop(userId, sessionId);
    harness.beforeTurnResponse = async () => { await agent.stop(userId, sessionId); };
    await agent.message(userId, sessionId, { text: '再来一次', selectedNodeIds: [] });
    expect((await agent.get(userId, sessionId)).status).toBe('STOPPED');
    expect((await agent.get(userId, sessionId)).threads.find(thread => thread.id === root.id)?.status).toBe('INTERRUPTED');
    expect(harness.interrupted).toContain(harness.threads.get(root.id)!.turnId);
  });

  it('keeps the actual thread ancestry when a child sends a message back to its parent', async () => {
    const { harness, root, agent, userId, sessionId } = await setup();
    const child = harness.spawn(root.id);
    harness.emit('item/started', { threadId: child.id, item: { type: 'subAgentActivity', kind: 'interacted', agentThreadId: root.id, agentPath: '/root' } });
    await harness.call(root.id, 'canvas_inspect', {});
    const threads = (await agent.get(userId, sessionId)).threads;
    expect(threads.find(thread => thread.id === root.id)).toMatchObject({ parentThreadId: null, name: '主智能体' });
    expect(threads.find(thread => thread.id === child.id)?.parentThreadId).toBe(root.id);
  });
});
