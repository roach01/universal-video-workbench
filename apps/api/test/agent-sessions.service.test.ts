import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyCanvasOperationBatch, type CanvasGraph } from '@uvb/contracts';
import { productionCommitToolInputSchema } from '../src/agent-production/production-orchestration.service.js';
import { AgentSessionsService, canvasWorkflowKind } from '../src/agent-sessions/agent-sessions.service.js';
import { hashProductionValue } from '../src/agent-production/production-hash.js';

const storyProposal = {
  title: '神秘快递',
  logline: '白白误以为快递里藏着危险，最后发现是朋友准备的减脂玩笑。',
  durationSeconds: 30,
  aspectRatio: '9:16',
  characters: [{ name: '白白', role: '主角', goal: '安全打开来历不明的快递' }],
  conflict: '白白越谨慎，快递盒表现得越像危险物。',
  stakes: '判断错误就会当众出糗。',
  beats: [
    { timecode: '0–5s', action: '发现可疑快递', purpose: '建立悬念' },
    { timecode: '5–22s', action: '全副武装拆箱', purpose: '升级冲突' },
    { timecode: '22–30s', action: '胡萝卜弹出并揭示玩笑', purpose: '完成反转' },
  ],
  ending: '白白藏起薯片时，胡萝卜发出警报声。',
  dialogueNotes: '以动作喜剧为主。',
  productionNotes: ['单一客厅主场景', '快递盒跨镜一致'],
} as const;

const visualStyleBaseline = '真人实拍写实短剧；真实皮肤与布料纹理，自然柔光，统一暖中性色彩与电影成像；禁用 CG、卡通和动漫质感，非 style 参考不继承原图画风';
const cameraLanguageBaseline = '9:16 竖屏；遵守 180 度轴线，固定人物屏幕方向、空间关系与右前方主光；使用稳定机位和克制的单一主运镜';
const visualStyleLine = `视觉风格基线：${visualStyleBaseline}`;
const cameraLanguageLine = `镜头语言基线：${cameraLanguageBaseline}`;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('AgentSessionsService', () => {
  it('exposes a layout-only tool in production mode without allowing content mutations', async () => {
    const store = { appendSessionEvent: vi.fn().mockResolvedValue(undefined), applyOperations: vi.fn().mockResolvedValue({ revision: 7, applied: true, operations: [] }) };
    const service = new AgentSessionsService(store as never, {} as never, {} as never, {} as never, {} as never);
    const internal = service as unknown as { handleDirectorTool: (...args: unknown[]) => Promise<unknown>; directorTools: (...args: unknown[]) => { type: string; name: string; tools?: { name: string }[] }[] };
    const control = { productionPlanMode: 'on', productionPlan: { routing: { profile: 'MULTI_SHOT' } }, workflowKind: 'music-video', lyricsLookupRequired: true, lyricsLookupAttempted: false };
    const binding = { userId: 'owner', sessionId: 'session', threadId: 'director', lease: 3 };
    const call = (name: string, args: unknown) => internal.handleDirectorTool(binding, name, args, { threadId: 'director', callId: 'layout' }, control);
    await expect(call('canvas.layout', { requestId: 'layout-1' })).resolves.toMatchObject({ revision: 7 });
    expect(store.applyOperations).toHaveBeenCalledWith(binding, { requestId: 'layout-1', operations: [{ type: 'canvas.layout', direction: 'RIGHT', origin: { x: 80, y: 80 }, layerGap: 360, nodeGap: 220 }] });
    await expect(call('canvas.layout', { requestId: 'layout-2', operations: [{ type: 'node.delete', nodeId: 'paid-video' }] })).rejects.toThrow();
    await expect(call('canvas.apply', { requestId: 'edit', operations: [] })).rejects.toThrow();
    expect(store.applyOperations).toHaveBeenCalledTimes(1);
    const flat = internal.directorTools('responses', false, control.productionPlan);
    expect(flat.some(tool => tool.name === 'canvas_layout')).toBe(true);
    expect(flat.some(tool => tool.name === 'canvas_apply')).toBe(false);
    const namespaced = internal.directorTools('codex', false, control.productionPlan).find(tool => tool.name === 'canvas')!;
    expect(namespaced.tools?.some(tool => tool.name === 'layout')).toBe(true);
    expect(namespaced.tools?.some(tool => tool.name === 'apply')).toBe(false);
  });

  it('checkpoints named searches and caps oversized search requests without granting broad library results', async () => {
    const store = { appendSessionEvent: vi.fn().mockResolvedValue(undefined) };
    const asset = { id: 'original', originalName: '小伟1.png', kind: 'IMAGE', mimeType: 'image/png', size: 100, metadata: null, createdAt: new Date() };
    const prisma = { asset: { findMany: vi.fn().mockResolvedValue([asset]) } };
    const service = new AgentSessionsService(store as never, {} as never, {} as never, {} as never, prisma as never);
    const internal = service as unknown as { handleDirectorTool: (...args: unknown[]) => Promise<unknown> };
    const control = { warnings: [], focusMode: false, focusNodeIds: new Set(), discoveredAssetIds: new Set<string>() };
    const call = (args: unknown) => internal.handleDirectorTool({ userId: 'owner', sessionId: 'session', threadId: 'director', lease: 1 }, 'assets.search', args, { threadId: 'director', callId: 'search' }, control);
    await call({ kind: 'image', limit: 30 });
    expect(prisma.asset.findMany).toHaveBeenCalledWith(expect.objectContaining({ take: 20, where: expect.objectContaining({ sourceType: 'UPLOAD', userId: 'owner', status: 'READY', deletedAt: null }) }));
    expect(control.discoveredAssetIds.size).toBe(0);
    await call({ query: '小伟', kind: 'image', limit: 30 });
    expect([...control.discoveredAssetIds]).toEqual(['original']);
    expect(store.appendSessionEvent).toHaveBeenCalledWith('owner', 'session', 1, 'assets.discovered', { assetIds: ['original'] });
    await call({ query: '小伟', kind: 'image', limit: 20 });
    expect(store.appendSessionEvent.mock.calls.filter(call => call[3] === 'assets.discovered')).toHaveLength(1);
    await expect(call({ limit: -1 })).rejects.toThrow();
    await expect(call({ limit: 20.5 })).rejects.toThrow();
  });
  it('persists an exact server-rendered story card from an artifact without treating creation as approval', async () => {
    const store = { appendSessionEvent: vi.fn().mockResolvedValue(undefined) };
    const proposal = { ...storyProposal, durationSeconds: 217.574 };
    const production = { storyApprovalProposal: vi.fn().mockResolvedValue(proposal), assertStoryApprovalReady: vi.fn().mockResolvedValue({ id: 'story-1' }) };
    const service = new AgentSessionsService(store as never, {} as never, {} as never, {} as never, {} as never, undefined, production as never);
    const internal = service as unknown as { handleDirectorTool: (...args: unknown[]) => Promise<unknown> };
    const control = { warnings: [], focusMode: false, focusNodeIds: new Set(), productionPlanMode: 'on', workflowKind: 'music-video', storyApprovalRequired: true, storyApproved: false, completedSubagentIds: new Set(['story-editor']) };
    await internal.handleDirectorTool({ userId: 'owner', sessionId: 'session', threadId: 'director', lease: 1 }, 'user.ask', {
      purpose: 'story-approval', storyArtifactId: 'story-1', header: '确认故事', question: '继续制作？',
      options: [{ label: '确认', description: '进入制作', action: 'approve' }, { label: '修改', description: '调整故事', action: 'revise' }],
    }, { threadId: 'director', turnId: 'turn', callId: 'ask-story' }, control);
    expect(production.storyApprovalProposal).toHaveBeenCalledWith('owner', 'session', 'story-1');
    expect(production.assertStoryApprovalReady).toHaveBeenCalledWith('owner', 'session', proposal);
    const question = store.appendSessionEvent.mock.calls.find(call => call[3] === 'agent.question')?.[4];
    expect(question).toMatchObject({ purpose: 'story-approval', proposal });
    expect(question).not.toHaveProperty('storyArtifactId');
    expect(control.storyApproved).toBe(false);
  });
  it('keeps authorized MV generation and export available after a typed-plan continuation', () => {
    const service = new AgentSessionsService({} as never, {} as never, {} as never, {} as never, {} as never);
    const internal = service as unknown as { directorContinuationPrompt: (...args: unknown[]) => string };
    const prompt = JSON.parse(internal.directorContinuationPrompt('继续当前完整 MV', {
      canvas: { revision: 13 }, production: { project: { settingsRevision: 1 }, scene: { id: 'scene', revision: 13 } },
    }, [], 'music-video', false, true, undefined, { routing: { profile: 'STORY_PRODUCTION', assignments: [] }, state: 'COMMITTED' }));
    expect(prompt.instruction).toContain('已授权的制作目标');
    expect(prompt.instruction).toContain('mv_generate');
    expect(prompt.instruction).toContain('mv_export');
    expect(prompt.instruction).not.toContain('不得使用低层画布写入或运行生成节点');
    expect(prompt.instruction).toContain('其他任务只编排画布');
  });
  it('does not finish a full MV request at the committed-node milestone', async () => {
    const deliveryStatus = vi.fn().mockResolvedValue({ complete: false, message: 'MV export missing' });
    const service = new AgentSessionsService({} as never, {} as never, {} as never, {} as never, {} as never, undefined, undefined, { deliveryStatus } as never);
    const internal = service as unknown as { validateCanvas: () => Promise<unknown>; finishCanvas: (binding: unknown, control: unknown) => Promise<{ approved: boolean }> };
    internal.validateCanvas = vi.fn().mockResolvedValue({ valid: true, warnings: [] });
    const control = { mvDeliveryRequired: true, finishRequested: false, warnings: [], productionPlanMode: 'on', productionPlan: { state: 'COMMITTED' } };
    expect((await internal.finishCanvas({ userId: 'u', sessionId: 's' }, control)).approved).toBe(false);
    expect(control.finishRequested).toBe(false);
    deliveryStatus.mockResolvedValue({ complete: true, message: 'export verified' });
    expect((await internal.finishCanvas({ userId: 'u', sessionId: 's' }, control)).approved).toBe(true);
  });
  it('limits specialist facts to the assets actually selected on the canvas', () => {
    const service = new AgentSessionsService({} as never, {} as never, {} as never, {} as never, {} as never);
    const scope = (service as unknown as { productionAssets: (context: unknown) => Array<{ id: string }> }).productionAssets.bind(service);
    const graph = { nodes: [{ type: 'asset.reference', config: { assetIds: ['cast', 'song'] } }, { type: 'generate.image', mediaReview: { assetId: 'rejected-current-candidate' } }] };
    expect(scope({ canvas: { graph }, assets: [{ id: 'old-project-frame' }, { id: 'cast' }, { id: 'song' }, { id: 'rejected-current-candidate' }] })).toEqual([{ id: 'cast' }, { id: 'song' }, { id: 'rejected-current-candidate' }]);
  });

  it('keeps an empty canvas specialist scoped to requested or discovered library assets', () => {
    const service = new AgentSessionsService({} as never, {} as never, {} as never, {} as never, {} as never);
    const scope = (service as unknown as { productionAssets: (...args: unknown[]) => Array<{ id: string }> }).productionAssets.bind(service);
    const context = { canvas: { graph: { nodes: [] } }, assets: [{ id: 'x', name: '小伟1.png' }, { id: 'n', name: 'nanka2.png' }, { id: 'audio', name: '十一年 (原唱).mp3' }, { id: 'old', name: '旧项目舞台.png' }, { id: 'inspected', name: 'IMG001.png' }] };
    expect(scope(context, new Set(['inspected']), '小伟与nanka出演《十一年》MV').map(asset => asset.id)).toEqual(['x', 'n', 'audio', 'inspected']);
    expect(scope(context)).toEqual([]);
  });

  it('classifies MV requests as production-video workflows without enabling story approval', () => {
    expect(canvasWorkflowKind('制作个只是个传说的 MV')).toBe('music-video');
    expect(canvasWorkflowKind('继续完善顶级mv3.0')).toBe('music-video');
    expect(canvasWorkflowKind('做一支音乐视频 music video')).toBe('music-video');
    expect(canvasWorkflowKind('制作 30 秒剧情短片')).toBe('story-video');
    expect(canvasWorkflowKind('把图片放大一点')).toBe('general');
  });

  it('injects the built-in MV production Skill only for music-video workflows', () => {
    const service = new AgentSessionsService({} as never, {} as never, {} as never, {} as never, {} as never);
    const directorPrompt = (service as unknown as {
      directorPrompt: (...args: unknown[]) => string;
    }).directorPrompt.bind(service);
    const context = {
      canvas: { revision: 1, graph: { nodes: [], edges: [], groups: [], viewport: { x: 0, y: 0, zoom: 1 } } },
      production: {
        project: { id: 'project-1', name: 'MV', settingsRevision: 0, context: {} },
        scene: { id: 'scene-1', name: '默认场景', revision: 1, context: {} },
      },
      assets: [], skills: [], generationDefaults: { text: null, image: null, video: null },
      textProviders: [], comfyUiConfigs: [], autoDl: { enabled: true, models: [] },
    };

    const mv = JSON.parse(directorPrompt('制作一支剧情与演唱交错的 MV', context, [], 'codex', 'music-video', false, true, undefined));
    const general = JSON.parse(directorPrompt('整理画布', context, [], 'codex', 'general', false, true, undefined));

    expect(mv.productionSkill).toMatchObject({ name: 'mv-production-directing', version: '2.5.0' });
    expect(mv.productionSkill.instructions).toContain('编辑镜头');
    expect(mv.productionSkill.instructions).toContain('剧情 × 表演穿插型');
    expect(mv.productionSkill.instructions).toContain('purpose=lyrics-lookup');
    expect(mv.productionSkill.instructions).toContain('逐行歌词起唱点');
    expect(mv.productionSkill.instructions).toContain('动作主导、走位变化或运镜主导');
    expect(mv.productionSkill.instructions).toContain('默认只使用 1–3 张图片输入');
    expect(general.productionSkill).toBeUndefined();
  });

  it('exposes lyrics lookup only to MV Directors and treats supplied track metadata as lookup authorization', () => {
    const service = new AgentSessionsService({} as never, {} as never, {} as never, {} as never, {} as never);
    const directorTools = (service as unknown as {
      directorTools: (...args: unknown[]) => Array<{ type: string; name: string; tools?: Array<{ name: string }> }>;
    }).directorTools.bind(service);
    const directorInstructions = (service as unknown as {
      directorInstructions: (...args: unknown[]) => string;
    }).directorInstructions.bind(service);
    const userRequestedLyricsLookup = (service as unknown as {
      userRequestedLyricsLookup: (message: string) => boolean;
    }).userRequestedLyricsLookup.bind(service);
    const mvLyricsLookupRequired = (service as unknown as {
      mvLyricsLookupRequired: (message: string, workflowKind: string) => boolean;
    }).mvLyricsLookupRequired.bind(service);
    const assertLyricsLookupBeforeProduction = (service as unknown as {
      assertLyricsLookupBeforeProduction: (name: string, control: Record<string, unknown>) => void;
    }).assertLyricsLookupBeforeProduction.bind(service);

    expect(directorTools('responses', false, undefined, 'general').map((tool) => tool.name)).not.toContain('lyrics_lookup');
    expect(directorTools('responses', false, undefined, 'music-video').map((tool) => tool.name)).toContain('lyrics_lookup');
    expect(directorTools('codex', false, undefined, 'music-video').find((tool) => tool.name === 'lyrics')?.tools).toEqual([
      expect.objectContaining({ name: 'lookup' }),
    ]);
    expect(directorInstructions('codex', false, undefined, 'music-video')).toContain('purpose=lyrics-lookup');
    expect(directorInstructions('codex', false, undefined, 'music-video')).toContain('lyrics.lookup');
    expect(directorInstructions('codex', false, undefined, 'music-video')).toContain('歌曲元数据视为本次检索授权');
    expect(userRequestedLyricsLookup('请帮我搜索这首歌的同步歌词')).toBe(true);
    expect(userRequestedLyricsLookup('没有歌词时，是否要去搜索歌词？')).toBe(false);
    expect(userRequestedLyricsLookup('不要联网搜索歌词，先做预案')).toBe(false);
    expect(mvLyricsLookupRequired('为《十一年》制作一支世界级 MV', 'music-video')).toBe(true);
    expect(mvLyricsLookupRequired('曲名：十一年\n[00:01.00]第一句', 'music-video')).toBe(false);
    expect(mvLyricsLookupRequired('为《十一年》伴奏版制作 MV', 'music-video')).toBe(false);
    expect(mvLyricsLookupRequired('完整制作《十一年》的 MV，禁止编造歌词秒点或把波形当作已核验鼓点。', 'music-video')).toBe(true);
    expect(mvLyricsLookupRequired('为《十一年》做 MV，不要猜测歌词，先检索歌词。', 'music-video')).toBe(true);
    expect(mvLyricsLookupRequired('为《十一年》做 MV，不要联网搜索歌词，先做预案。', 'music-video')).toBe(false);
    expect(mvLyricsLookupRequired('为《十一年》做 MV，禁止检索同步歌词。', 'music-video')).toBe(false);

    const control = {
      workflowKind: 'music-video', lyricsLookupRequired: true, lyricsLookupAttempted: false, lyricsLookupDeclined: false,
    };
    expect(() => assertLyricsLookupBeforeProduction('canvas.inspect', control)).not.toThrow();
    expect(() => assertLyricsLookupBeforeProduction('production.update', control)).toThrowError(expect.objectContaining({
      code: 'AGENT_LYRICS_LOOKUP_REQUIRED',
    }));
    control.lyricsLookupAttempted = true;
    expect(() => assertLyricsLookupBeforeProduction('production.update', control)).not.toThrow();
  });

  it('enforces lyrics lookup approval server-side and only persists a metadata summary', async () => {
    const store = { appendSessionEvent: vi.fn().mockResolvedValue(undefined) };
    const service = new AgentSessionsService(store as never, {} as never, {} as never, {} as never, {} as never);
    const handleDirectorTool = (service as unknown as {
      handleDirectorTool: (...args: unknown[]) => Promise<unknown>;
    }).handleDirectorTool.bind(service);
    const binding = { userId: 'user-1', sessionId: 'session-1', threadId: 'director-1', lease: 1 };
    const toolContext = { threadId: 'director-1', turnId: 'turn-1', callId: 'lyrics-1' };
    const control = {
      finishRequested: false, warnings: [], focusMode: false, focusNodeIds: new Set(), workflowKind: 'music-video',
      lyricsLookupApproved: false, productionPlanMode: 'off', activeProductionWorkerThreadIds: new Set(),
    };

    await expect(handleDirectorTool(binding, 'lyrics.lookup', { trackName: '测试歌' }, toolContext, control)).rejects.toMatchObject({
      code: 'AGENT_LYRICS_LOOKUP_APPROVAL_REQUIRED',
    });

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify([{
      id: 1, trackName: '测试歌', artistName: '测试歌手', albumName: '测试专辑', duration: 10,
      instrumental: false, plainLyrics: '第一句', syncedLyrics: '[00:01.00]第一句',
    }]), { status: 200, headers: { 'Content-Type': 'application/json' } })));
    control.lyricsLookupApproved = true;
    const result = await handleDirectorTool(binding, 'lyrics.lookup', { trackName: '测试歌' }, { ...toolContext, callId: 'lyrics-2' }, control) as { status: string; lrc?: string };

    expect(result).toMatchObject({ status: 'found', lrc: '[00:01.00]第一句' });
    const completed = store.appendSessionEvent.mock.calls.find((call) => call[3] === 'tool.completed' && call[4]?.callId === 'lyrics-2')?.[4];
    expect(completed).toMatchObject({ result: { status: 'found', cueCount: 1 } });
    expect(JSON.stringify(completed)).not.toContain('第一句');
  });

  it('keeps MV review evidence for continuation-only messages and clears it for plan changes', () => {
    const service = new AgentSessionsService({} as never, {} as never, {} as never, {} as never, {} as never);
    const messageChangesProductionPlan = (service as unknown as {
      messageChangesProductionPlan: (message: string) => boolean;
    }).messageChangesProductionPlan.bind(service);

    expect(messageChangesProductionPlan('继续生成剩下的镜头')).toBe(false);
    expect(messageChangesProductionPlan('继续当前《十一年》完整 MV 制作。保留已保存的 Story v2 和 Edit v1即可。请重试 EDITOR 修订，增加有行动依据的人物反应，不重建整个故事。')).toBe(false);
    expect(messageChangesProductionPlan('继续完成当前计划，不修改原始需求。请根据最新 Review 和 GateIssue 修正问题并完成预览与提交，不要从头新建计划。')).toBe(false);
    expect(messageChangesProductionPlan('继续当前已保存的 ProductionPlan，不改变也不重做原始需求。必须修复 Critic 指出的 sceneIds 与 sourceRange 问题。')).toBe(false);
    expect(messageChangesProductionPlan('继续当前计划，但把第 2 镜头的运镜改成固定机位')).toBe(true);
    expect(messageChangesProductionPlan('把第 3 镜头的运镜改成固定机位')).toBe(true);
    expect(messageChangesProductionPlan('新增屋顶钥匙这个道具锚点')).toBe(true);
    expect(messageChangesProductionPlan('继续当前已保存的 ProductionPlan，不改变也不重做原始需求。ShotPlan v3 的六个地点字段已经验证，不要重跑 STORY_EDITOR、EDITOR、CONTINUITY_DESIGNER 或 CINEMATOGRAPHER。仅重新运行 PROMPT_AUTHOR。')).toBe(false);
    expect(messageChangesProductionPlan('继续当前计划，但不要这个道具，改成一片红叶')).toBe(true);
    expect(messageChangesProductionPlan('维护已完成并解除暂停，继续同一计划，保留 Story v2、Edit v2、AssetBible v1 和已成功的摄影产物。请先让 Critic 定向审查 S021→S022 取垫缺口及 S026→S027 置刀连续性；若需要修订，只由对应专业角色修订确实有问题的镜头，保留其他成功上游。不要因维护重做故事或全量摄影。')).toBe(false);
    expect(messageChangesProductionPlan('保留 Story v2 和现有素材。只修订 Critic 指出的手位衔接问题。')).toBe(false);
    expect(messageChangesProductionPlan('不要保留原有 Story，请重新创作整个故事')).toBe(true);
    expect(messageChangesProductionPlan('保留 Story v2 作为参考，定向检查后重写整个故事')).toBe(true);
    expect(messageChangesProductionPlan('上下文裁剪修复已部署，解除维护暂停，继续原试拍制作。保留当前Story v2、Edit v2、AssetBible、全部45份已采纳摄影和S022 v3 PASS，不重做成功上游。先重新调用 PROMPT_AUTHOR，显式 shotIds=[S022,S033,S034]；若范围仍被体积门禁拒绝，查看新增componentCharacters诊断后可以逐镜推进，不改变镜头方案或略过关键证据。不要只交提示词或节点，完整MV目标保持。')).toBe(false);
    expect(messageChangesProductionPlan('维护部署已完成，保留 Story v2。把第2镜头运镜改成固定机位。')).toBe(true);
    expect(messageChangesProductionPlan('程序已修复，恢复制作，先核验人物原图。')).toBe(false);
    expect(messageChangesProductionPlan('程序更新好了，继续制作。人物只跟原曲对嘴型，成片保留原曲；请检查并解除旧稿里等待程序修复的暂停，保留已有素材，先把剩余规划和节点补齐，再按原预算试做。第11镜提交超时，远端是否创建任务还不确定，先保留，不要重复提交；其他镜头继续。')).toBe(false);
    expect(messageChangesProductionPlan('程序更新好了，保留已有素材。把人物服装换成黑色。')).toBe(true);
    expect(messageChangesProductionPlan('上下文问题已修复，继续补齐视频提示词。按工具给出的可执行批次推进，已有成果保留，生成质量仍交给我初审。')).toBe(false);
    expect(messageChangesProductionPlan('上下文压缩失败已修复，继续补齐分镜。')).toBe(false);
    expect(messageChangesProductionPlan('智能体压缩修复完成，继续补齐视频提示词。')).toBe(false);
    expect(messageChangesProductionPlan('上下文问题已修复，把人物服装换成黑色。')).toBe(true);
    expect(messageChangesProductionPlan('修复故事上下文，重写分镜。')).toBe(true);
    expect(messageChangesProductionPlan('接口已经恢复。继续检查资产图和分镜。')).toBe(false);
    expect(messageChangesProductionPlan('程序已修复，继续制作，把人物服装换成黑色。')).toBe(true);
    expect(messageChangesProductionPlan('程序已修复，重写整个故事。')).toBe(true);
    expect(messageChangesProductionPlan('请修复人物左右手穿帮。')).toBe(true);

    const messageRequestsProductionRetry = (service as unknown as {
      messageRequestsProductionRetry: (message: string) => boolean;
    }).messageRequestsProductionRetry.bind(service);
    expect(messageRequestsProductionRetry('继续当前已保存的 ProductionPlan，不改变原始需求。修复 Critic 指出的问题。')).toBe(true);
    expect(messageRequestsProductionRetry('继续当前已保存的 ProductionPlan，不改变原始需求。仅重新运行 PROMPT_AUTHOR。')).toBe(true);
    expect(messageRequestsProductionRetry('继续生成剩下的镜头')).toBe(false);
    expect(messageRequestsProductionRetry('把第 2 镜头改成固定机位')).toBe(false);
  });

  it('tells the typed-plan Director to follow server dependency order', () => {
    const service = new AgentSessionsService({} as never, {} as never, {} as never, {} as never, {} as never);
    const directorInstructions = (service as unknown as {
      directorInstructions: (...args: unknown[]) => string;
    }).directorInstructions.bind(service);

    const instructions = directorInstructions('codex', false, {
      id: 'plan-1',
      routing: {
        profile: 'MULTI_SHOT',
        assignments: [
          { role: 'STORY_EDITOR' },
          { role: 'EDITOR' },
          { role: 'CONTINUITY_DESIGNER' },
        ],
      },
    });

    expect(instructions).toContain('routing.assignments 已按服务端依赖顺序排列');
    expect(instructions).toContain('STORY_EDITOR、EDITOR、CONTINUITY_DESIGNER');
  });

  it('keeps the session lease out of the model tool schema and injects it server-side', async () => {
    const graph = { nodes: [], edges: [], groups: [], viewport: { x: 0, y: 0, zoom: 1 } };
    const gateResult = { valid: true, issues: [] };
    const mutation = { planId: 'plan-1', planHash: 'a'.repeat(64), compileHash: 'b'.repeat(64), baseRevision: 0 };
    const store = {
      appendSessionEvent: vi.fn().mockResolvedValue(undefined),
      inspectProductionCompilation: vi.fn().mockResolvedValue({
        canvasRevision: 0, settingsRevision: 0, graph, projectContext: {}, sceneContext: {},
      }),
      saveProductionPreview: vi.fn().mockResolvedValue({
        receipt: {
          requestId: 'preview-1', sessionId: 'session-1', planId: 'plan-1',
          planHash: 'a'.repeat(64), compileHash: 'b'.repeat(64), baseRevision: 0,
          expiresAt: '2026-09-04T00:10:00.000Z',
        },
        gateResult, summary: {}, stableKeyMap: {}, warnings: [], requiresApproval: false,
      }),
    };
    const production = {
      prepareCanvasMutation: vi.fn().mockResolvedValue({ gateResult, mutation, graph }),
    };
    const service = new AgentSessionsService(
      store as never, {} as never, {} as never, {} as never, {} as never, undefined, production as never,
    );
    const invokeTool = (service as unknown as {
      handleDirectorTool: (...args: unknown[]) => Promise<unknown>;
    }).handleDirectorTool.bind(service);
    const binding = { userId: 'user-1', sessionId: 'session-1', threadId: 'director', lease: 3 };
    const toolInput = {
      mode: 'preview', requestId: 'preview-1', planId: 'plan-1', planHash: 'a'.repeat(64), baseRevision: 0,
    };

    expect(productionCommitToolInputSchema.safeParse(toolInput).success).toBe(true);
    expect(productionCommitToolInputSchema.safeParse({ ...toolInput, lease: 3 }).success).toBe(false);
    await invokeTool(
      binding,
      'canvas.commitProductionPlan',
      toolInput,
      { threadId: 'director', turnId: 'turn-1', callId: 'preview-1' },
      {
        finishRequested: false, warnings: [], focusMode: false, focusNodeIds: new Set<string>(),
        productionPlanMode: 'on', productionPlan: { id: 'plan-1', routing: { profile: 'MULTI_SHOT' } },
      },
    );

    expect(store.saveProductionPreview).toHaveBeenCalledWith(
      binding,
      { ...toolInput, lease: 3 },
      mutation,
      gateResult,
    );
  });

  it('stores model token usage with the matching Director turn', async () => {
    const store = { appendSessionEvent: vi.fn().mockResolvedValue(undefined) };
    const runtime = {
      runTurn: vi.fn(async ({ onDelta, onUsage }: {
        onDelta?: (delta: string, channel: 'message', context: { turnId: string }) => Promise<void>;
        onUsage?: (usage: { turnId: string } & Record<string, string | number>) => Promise<void>;
      }) => {
        await onDelta?.('正在整理画布。', 'message', { turnId: 'turn-usage-1' });
        await onUsage?.({
          turnId: 'turn-usage-1', totalTokens: 1_250, inputTokens: 1_000, cachedInputTokens: 200,
          outputTokens: 250, reasoningOutputTokens: 50, cumulativeTotalTokens: 4_500, modelContextWindow: 128_000,
        });
        return { turnId: 'turn-usage-1', status: 'completed', text: '正在整理画布。', error: null };
      }),
    };
    const service = new AgentSessionsService(store as never, runtime as never, {} as never, {} as never, {} as never);
    const runAgentTurn = (service as unknown as {
      runAgentTurn: (...args: unknown[]) => Promise<unknown>;
    }).runAgentTurn.bind(service);

    await runAgentTurn('user-1', 'session-1', 2, 'director', 'thread-1', '开始');

    expect(store.appendSessionEvent).toHaveBeenCalledWith('user-1', 'session-1', 2, 'agent.text.delta', {
      role: 'director', turnId: 'turn-usage-1', delta: '正在整理画布。', channel: 'message',
    });
    expect(store.appendSessionEvent).toHaveBeenCalledWith('user-1', 'session-1', 2, 'agent.usage', {
      role: 'director', turnId: 'turn-usage-1', totalTokens: 1_250, inputTokens: 1_000, cachedInputTokens: 200,
      outputTokens: 250, reasoningOutputTokens: 50, cumulativeTotalTokens: 4_500, modelContextWindow: 128_000,
    });
  });

  it('does not impose an absolute deadline on standard or production Director turns', async () => {
    const store = { appendSessionEvent: vi.fn().mockResolvedValue(undefined) };
    const runtime = {
      runTurn: vi.fn().mockResolvedValue({ turnId: 'turn-production-1', status: 'completed', text: '', error: null }),
    };
    const service = new AgentSessionsService(store as never, runtime as never, {} as never, {} as never, {} as never);
    const runAgentTurn = (service as unknown as {
      runAgentTurn: (...args: unknown[]) => Promise<unknown>;
    }).runAgentTurn.bind(service);

    await runAgentTurn('user-1', 'session-1', 2, 'director', 'thread-1', '普通任务');
    await runAgentTurn('user-1', 'session-2', 3, 'director', 'thread-2', '制片任务', {
      productionPlanMode: 'on',
      productionPlan: { routing: { profile: 'MULTI_SHOT' } },
    });

    expect(runtime.runTurn).toHaveBeenNthCalledWith(1, expect.objectContaining({ timeoutMs: null }));
    expect(runtime.runTurn).toHaveBeenNthCalledWith(2, expect.objectContaining({ timeoutMs: null }));
  });

  it('compacts production Directors at an absolute token cap even with a very large model window', () => {
    const service = new AgentSessionsService({} as never, {} as never, {} as never, {} as never, {} as never);
    const shouldCompact = (service as unknown as {
      shouldCompactDirectorContext: (
        usage: { totalTokens: number; modelContextWindow: number },
        mode: 'off' | 'shadow' | 'on',
      ) => boolean;
    }).shouldCompactDirectorContext.bind(service);

    expect(shouldCompact({ totalTokens: 147_774, modelContextWindow: 996_147 }, 'on')).toBe(true);
    expect(shouldCompact({ totalTokens: 147_774, modelContextWindow: 996_147 }, 'off')).toBe(false);
    expect(shouldCompact({ totalTokens: 96_000, modelContextWindow: 128_000 }, 'off')).toBe(true);
  });

  it('runs typed production roles in an app-owned leaf thread and returns only validated artifact ids', async () => {
    const store = { appendSessionEvent: vi.fn().mockResolvedValue(undefined) };
    const runtime = {
      startThread: vi.fn((_input: unknown) => Promise.resolve('worker-story-1')),
      runTurn: vi.fn(async ({ onUsage, onDelta }: { onUsage?: (usage: Record<string, number | string>) => Promise<void>; onDelta?: (text: string, channel: string, context: { turnId: string }) => Promise<void> }) => {
        await onDelta?.('私有推理不可展示', 'reasoning', { turnId: 'worker-turn-1' });
        await onDelta?.('{"artifacts":', 'message', { turnId: 'worker-turn-1' });
        for (let i = 0; i < 10; i++) await onDelta?.('a', 'message', { turnId: 'worker-turn-1' });
        await onUsage?.({ turnId: 'worker-turn-1', totalTokens: 900, inputTokens: 700, cachedInputTokens: 0, outputTokens: 200, reasoningOutputTokens: 0, cumulativeTotalTokens: 900, modelContextWindow: 128_000 });
        return { turnId: 'worker-turn-1', status: 'completed', text: '{"artifacts":[{"content":{}}]}', error: null };
      }),
      detachThreadTree: vi.fn().mockResolvedValue(undefined),
    };
    const production = {
      bindAssignmentWorker: vi.fn().mockResolvedValue(undefined),
      completeAssignmentWorker: vi.fn().mockResolvedValue({ handled: true, status: 'SUCCEEDED', artifactIds: ['artifact-story-1'], reviewIds: [] }),
      failAssignmentWorker: vi.fn(),
    };
    const service = new AgentSessionsService(
      store as never, runtime as never, {} as never, {} as never, {} as never, undefined, production as never,
    );
    const runProductionAssignment = (service as unknown as {
      runProductionAssignment: (...args: unknown[]) => Promise<Record<string, unknown>>;
    }).runProductionAssignment.bind(service);
    const assignment = {
      assignmentId: 'assignment-story-1', role: 'STORY_EDITOR', visibleName: '剧本编辑', attempt: 1,
      taskPrompt: '[UVB_ASSIGNMENT:assignment-story-1]\n只返回 JSON。',
      outputJsonSchema: { type: 'object', properties: { artifacts: { type: 'array' } }, required: ['artifacts'] },
      generationTargets: { image: null, video: null, aspectRatio: null },
      instruction: 'app-owned',
    };
    const control = { activeProductionWorkerThreadIds: new Set<string>() };
    const selection = {
      brainType: 'text', textProviderConfigId: 'provider-1', modelId: 'deepseek-v4-flash', reasoningEffort: 'high', supportsVision: false,
      runtimeProfile: {
        type: 'responses', id: 'provider-1', name: 'DeepSeek', baseUrl: 'https://api.deepseek.com', apiKey: 'secret',
        models: [{ id: 'deepseek-v4-flash', displayName: 'DeepSeek V4 Flash', efforts: ['low', 'high'] }],
      },
    };

    const result = await runProductionAssignment(
      { userId: 'user-1', sessionId: 'session-1', threadId: 'director-1', lease: 2 },
      selection,
      control,
      assignment,
    );

    expect(runtime.startThread).toHaveBeenCalledWith(expect.objectContaining({
      threadMode: 'production-leaf', modelId: 'deepseek-v4-flash', reasoningEffort: 'high',
    }));
    expect(runtime.runTurn).toHaveBeenCalledWith(expect.objectContaining({
      threadId: 'worker-story-1', message: assignment.taskPrompt,
      outputSchema: expect.objectContaining({ type: 'object' }),
    }));
    expect(production.bindAssignmentWorker).toHaveBeenCalledWith('user-1', 'session-1', assignment, 'worker-story-1');
    expect(production.completeAssignmentWorker).toHaveBeenCalledWith(
      'user-1', 'session-1', assignment, 'worker-story-1', expect.stringContaining('content'),
    );
    expect(result).toMatchObject({ status: 'SUCCEEDED', artifactIds: ['artifact-story-1'] });
    expect(result).not.toHaveProperty('taskPrompt');
    const workerConfig = runtime.startThread.mock.calls[0]![0] as unknown as { dynamicTools: Array<{ name: string }>; toolHandler: (...args: unknown[]) => Promise<unknown> };
    expect(workerConfig.dynamicTools.map(tool => tool.name)).toContain('mv_audio_inspect');
    expect(workerConfig.dynamicTools.map(tool => tool.name)).not.toContain('mv_generate');
    await expect(workerConfig.toolHandler('assets_inspect', { assetId: 'foreign', view: 'facts' }, { threadId: 'worker-story-1', callId: 'bad-asset' })).rejects.toMatchObject({ code: 'PRODUCTION_ASSET_OUT_OF_SCOPE' });
    await expect(workerConfig.toolHandler('production_progress', { message: '已核查' }, { threadId: 'another-worker' })).rejects.toMatchObject({ code: 'PRODUCTION_TOOL_FORBIDDEN' });
    const events = store.appendSessionEvent.mock.calls.map(call => ({ type: call[3], payload: call[4] }));
    expect(events.find(event => event.type === 'agent.started')?.payload.input.taskPrompt).toBe(assignment.taskPrompt);
    expect(events.find(event => event.type === 'agent.completed')?.payload.output).toContain('artifacts');
    expect(events.filter(event => event.type === 'agent.text.delta').map(event => event.payload.delta)).toEqual(['{"artifacts":aaaaaaaaaa']);

    expect(runtime.detachThreadTree).toHaveBeenCalledWith('user-1', 'worker-story-1');
    expect(control.activeProductionWorkerThreadIds.size).toBe(0);
  });

  it('submits a validated worker draft by receipt and still runs final artifact validation', async () => {
    const raw = '{"artifacts":[{"content":{"title":"工具中完成的原稿"}}]}';
    const store = { appendSessionEvent: vi.fn().mockResolvedValue(undefined) };
    let handler: (name: string, args: unknown, context: unknown) => Promise<unknown>;
    const runtime = {
      startThread: vi.fn(async (input: { toolHandler: typeof handler }) => { handler = input.toolHandler; return 'worker-receipt'; }),
      runTurn: vi.fn(async () => {
        const result = await handler('production_validate_output', { outputJson: JSON.stringify({ ...JSON.parse(raw), validatedDraftId: null }) }, { threadId: 'worker-receipt', callId: 'validate' }) as { finalResponse: unknown };
        return { status: 'completed', text: JSON.stringify(result.finalResponse), error: null };
      }),
      detachThreadTree: vi.fn().mockResolvedValue(undefined),
    };
    const production = {
      bindAssignmentWorker: vi.fn().mockResolvedValue(undefined),
      validateAssignmentDraft: vi.fn().mockResolvedValue({ valid: true }),
      completeAssignmentWorker: vi.fn().mockResolvedValue({ status: 'SUCCEEDED', artifactIds: ['saved'], reviewIds: [] }),
      failAssignmentWorker: vi.fn(),
    };
    const service = new AgentSessionsService(store as never, runtime as never, {} as never, {} as never, {} as never, undefined, production as never);
    const assignment = { assignmentId: 'a', role: 'STORY_EDITOR', visibleName: '剧本编辑', attempt: 1, taskPrompt: '专业任务', outputJsonSchema: { type: 'object', properties: { artifacts: { type: 'array' } } } };
    const result = await (service as unknown as { runProductionAssignment: (...args: unknown[]) => Promise<unknown> }).runProductionAssignment(
      { userId: 'u', sessionId: 's', threadId: 'root', lease: 1 },
      { modelId: 'gpt-6-astra', reasoningEffort: 'high', supportsVision: true },
      { activeProductionWorkerThreadIds: new Set() }, assignment,
    );
    expect(production.validateAssignmentDraft).toHaveBeenCalledWith('u', 's', assignment, raw);
    expect(production.completeAssignmentWorker).toHaveBeenCalledWith('u', 's', assignment, 'worker-receipt', raw);
    expect(result).toMatchObject({ status: 'SUCCEEDED', artifactIds: ['saved'] });
    const completed = store.appendSessionEvent.mock.calls.find(call => call[3] === 'agent.completed');
    expect(completed?.[4].output).toBe(raw);
    expect(store.appendSessionEvent.mock.calls.some(call => call[3] === 'agent.progress' && call[4].message.includes('结构校验通过'))).toBe(true);
  });

  it('drops model text emitted after a blocking user question begins', async () => {
    const store = { appendSessionEvent: vi.fn().mockResolvedValue(undefined) };
    const control = { finishRequested: false, warnings: [] } as Record<string, unknown>;
    const runtime = {
      runTurn: vi.fn(async ({ onDelta }: { onDelta?: (delta: string, channel: 'message', context: { turnId: string }) => Promise<void> }) => {
        await onDelta?.('提问前说明', 'message', { turnId: 'turn-1' });
        control.waitingForAnswer = new Promise(() => undefined);
        await onDelta?.('这段等待期间文字不应出现', 'message', { turnId: 'turn-1' });
        return { turnId: 'turn-1', status: 'interrupted', text: '', error: null };
      }),
    };
    const service = new AgentSessionsService(store as never, runtime as never, {} as never, {} as never, {} as never);
    const runAgentTurn = (service as unknown as {
      runAgentTurn: (...args: unknown[]) => Promise<unknown>;
    }).runAgentTurn.bind(service);

    await runAgentTurn('user-1', 'session-1', 2, 'director', 'thread-1', '开始', control);

    const deltas = store.appendSessionEvent.mock.calls
      .filter((call) => call[3] === 'agent.text.delta')
      .map((call) => (call[4] as { delta: string }).delta);
    expect(deltas).toEqual(['提问前说明']);
  });

  it('supports sequential user.ask rounds until the Director has aligned the request', async () => {
    const store = { appendSessionEvent: vi.fn().mockResolvedValue(undefined), listWorkflowEvents: vi.fn() };
    const runtime = { interrupt: vi.fn().mockResolvedValue(true) };
    const service = new AgentSessionsService(store as never, runtime as never, {} as never, {} as never, {} as never);
    const invokeTool = (service as unknown as {
      handleDirectorTool: (...args: unknown[]) => Promise<unknown>;
    }).handleDirectorTool.bind(service);
    const productionScopedContext = { userFeedback: ['原始制作要求'] };
    const control = { finishRequested: false, reviewCount: 0, reviewerThreadId: null, warnings: [], productionScopedContext } as Record<string, unknown>;
    const resultPromise = invokeTool(
      { userId: 'user-1', sessionId: 'session-1', threadId: 'director', lease: 3 },
      'user.ask',
      {
        header: '粒度对齐',
        question: '你希望画布拆到什么粒度？',
        options: [
          { label: '精简', description: '只保留主干节点' },
          { label: '细致', description: '每个镜头单独成节点' },
        ],
      },
      { threadId: 'director', turnId: 'turn-1', callId: 'ask-1' },
      control,
      {}, '', {}, {}, new Set(),
    );

    await vi.waitFor(() => expect(store.appendSessionEvent).toHaveBeenCalledWith(
      'user-1', 'session-1', 3, 'agent.question', expect.objectContaining({ question: '你希望画布拆到什么粒度？' }),
    ));
    const questionPayload = store.appendSessionEvent.mock.calls.find((call) => call[3] === 'agent.question')?.[4] as {
      id: string;
      options: Array<{ id: string }>;
    };
    const earlyState = await Promise.race([
      resultPromise.then(() => 'returned'),
      new Promise<'waiting'>((resolve) => setTimeout(() => resolve('waiting'), 20)),
    ]);
    const eventsBeforeAnswer = store.appendSessionEvent.mock.calls.map((call) => call[3]);

    await expect(service.answer('user-2', 'session-1', {
      questionId: questionPayload.id, kind: 'option', optionId: questionPayload.options[0]!.id,
    })).rejects.toMatchObject({ code: 'AGENT_QUESTION_NOT_PENDING' });
    await service.answer('user-1', 'session-1', {
      questionId: questionPayload.id, kind: 'option', optionId: questionPayload.options[1]!.id,
    });

    expect(productionScopedContext.userFeedback.at(-1)).toBe('问题：你希望画布拆到什么粒度？\n用户回答：细致\n所选方案说明：每个镜头单独成节点');
    expect(productionScopedContext.userFeedback.at(-1)).not.toContain('只保留主干节点');
    expect(store.appendSessionEvent.mock.calls.find(call => call[3] === 'user.answer')?.[4]).toMatchObject({
      question: '你希望画布拆到什么粒度？', selectedOption: { label: '细致', description: '每个镜头单独成节点' },
    });

    expect(earlyState).toBe('returned');
    await expect(resultPromise).resolves.toMatchObject({ status: 'waiting_for_user', questionId: questionPayload.id });
    expect(eventsBeforeAnswer).toEqual(['tool.started', 'agent.question']);
    expect(runtime.interrupt).toHaveBeenCalledWith('user-1', 'director');
    delete control.waitingForAnswer;

    const followUpPromise = invokeTool(
      { userId: 'user-1', sessionId: 'session-1', threadId: 'director', lease: 3 },
      'user.ask',
      {
        header: '时长对齐',
        question: '每个镜头大约多长？',
        options: [{ label: '5 秒', description: '节奏更舒展' }],
      },
      { threadId: 'director', turnId: 'turn-1', callId: 'ask-2' },
      control,
    );
    await vi.waitFor(() => expect(store.appendSessionEvent.mock.calls.filter((call) => call[3] === 'agent.question')).toHaveLength(2));
    const followUpQuestion = store.appendSessionEvent.mock.calls.filter((call) => call[3] === 'agent.question')[1]?.[4] as { id: string };
    await service.answer('user-1', 'session-1', {
      questionId: followUpQuestion.id, kind: 'text', text: '每镜 4 到 6 秒，按内容调整',
    });

    await expect(followUpPromise).resolves.toMatchObject({ status: 'waiting_for_user', questionId: followUpQuestion.id });
    expect(store.appendSessionEvent.mock.calls.map((call) => call[3])).toEqual([
      'tool.started', 'agent.question', 'user.answer', 'tool.completed',
      'tool.started', 'agent.question', 'user.answer', 'tool.completed',
    ]);
    expect(productionScopedContext.userFeedback.at(-1)).toBe('问题：每个镜头大约多长？\n用户回答：每镜 4 到 6 秒，按内容调整');
    store.listWorkflowEvents.mockResolvedValue(store.appendSessionEvent.mock.calls.map((call, index) => ({
      seq: index + 1, type: call[3], payload: call[4], createdAt: new Date().toISOString(),
    })));
    const restored = await (service as unknown as {
      restoreStoryWorkflowState: (userId: string, sessionId: string) => Promise<{ userDirectives: string[] }>;
    }).restoreStoryWorkflowState('user-1', 'session-1');
    expect(restored.userDirectives).toEqual(productionScopedContext.userFeedback.slice(1));
  });

  it('restores the selected legacy option with its question context and preserves long freeform corrections', async () => {
    const correction = `${'补充说明。'.repeat(230)}最终决定沿用素材原图人物与原服装。`;
    const events = [
      { seq: 1, type: 'agent.question', payload: { id: 'costume-question', header: '人物输入', question: '补新照片还是沿用原图？', options: [
        { id: 'new', label: '补照片', description: '继续制作换装图' },
        { id: 'keep', label: '沿用原图', description: '保留原图人物与原服装，不再制作换装图' },
      ] } },
      { seq: 2, type: 'user.answer', payload: { questionId: 'costume-question', kind: 'option', optionId: 'keep', answer: '沿用原图' } },
      { seq: 3, type: 'user.answer', payload: { questionId: 'older-question', kind: 'text', answer: correction } },
    ];
    const service = new AgentSessionsService({ listWorkflowEvents: vi.fn().mockResolvedValue(events) } as never, {} as never, {} as never, {} as never, {} as never);
    const restored = await (service as unknown as {
      restoreStoryWorkflowState: (userId: string, sessionId: string) => Promise<{ userDirectives: string[] }>;
    }).restoreStoryWorkflowState('user-1', 'session-1');
    expect(restored.userDirectives).toEqual([
      '问题：补新照片还是沿用原图？\n用户回答：沿用原图\n所选方案说明：保留原图人物与原服装，不再制作换装图',
      `用户回答：${correction}`,
    ]);
    expect(restored.userDirectives[0]).not.toContain('继续制作换装图');
  });

  it('rejects ordinary Director messages while a user question is pending', async () => {
    const store = {
      appendSessionEvent: vi.fn().mockResolvedValue(undefined),
      getRecord: vi.fn().mockResolvedValue({ id: 'session-1', status: 'RUNNING', directorThreadId: 'director', lease: 3 }),
    };
    const runtime = { interrupt: vi.fn().mockResolvedValue(true), steer: vi.fn().mockResolvedValue(true) };
    const service = new AgentSessionsService(store as never, runtime as never, {} as never, {} as never, {} as never);
    const invokeTool = (service as unknown as {
      handleDirectorTool: (...args: unknown[]) => Promise<unknown>;
    }).handleDirectorTool.bind(service);
    const questionCall = invokeTool(
      { userId: 'user-1', sessionId: 'session-1', threadId: 'director', lease: 3 },
      'user.ask',
      { header: '体量', question: '首季做几集？', options: [{ label: '6 集', description: '先完成一个短季' }] },
      { threadId: 'director', turnId: 'turn-1', callId: 'ask-1' },
      { finishRequested: false, warnings: [] },
    );
    await vi.waitFor(() => expect(store.appendSessionEvent).toHaveBeenCalledWith(
      'user-1', 'session-1', 3, 'agent.question', expect.any(Object),
    ));
    const question = store.appendSessionEvent.mock.calls.find((call) => call[3] === 'agent.question')?.[4] as {
      id: string;
      options: Array<{ id: string }>;
    };

    await expect(service.message('user-1', 'session-1', { message: '先继续做', referencedNodeIds: [] }))
      .rejects.toMatchObject({ code: 'AGENT_QUESTION_PENDING', status: 409 });
    expect(runtime.steer).not.toHaveBeenCalled();

    await service.answer('user-1', 'session-1', {
      questionId: question.id, kind: 'option', optionId: question.options[0]!.id,
    });
    await questionCall;
  });

  it('does not let a collaborative story workflow write production nodes before story approval', async () => {
    const store = {
      appendSessionEvent: vi.fn().mockResolvedValue(undefined),
      applyOperations: vi.fn(),
    };
    const runtime = { interrupt: vi.fn().mockResolvedValue(true) };
    const service = new AgentSessionsService(store as never, runtime as never, {} as never, {} as never, {} as never);
    const invokeTool = (service as unknown as {
      handleDirectorTool: (...args: unknown[]) => Promise<unknown>;
    }).handleDirectorTool.bind(service);
    const control = {
      finishRequested: false,
      warnings: [],
      focusMode: false,
      focusNodeIds: new Set<string>(),
      workflowKind: 'story-video',
      storyApprovalRequired: true,
      storyApproved: false,
    } as Record<string, unknown> & { blockingError?: { code?: string } };

    await expect(invokeTool(
      { userId: 'user-1', sessionId: 'session-1', threadId: 'director', lease: 3 },
      'canvas.create',
      {
        requestId: 'write-before-approval',
        nodes: [{
          id: 'tmp-overview', type: 'input.text', name: '剧本概览', position: { x: 0, y: 0 },
          config: { text: '一个尚未获得用户确认的故事方案。' },
        }],
      },
      { threadId: 'director', turnId: 'turn-1', callId: 'create-before-approval' },
      control,
    )).rejects.toMatchObject({ code: 'AGENT_STORY_APPROVAL_REQUIRED' });

    expect(store.applyOperations).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(runtime.interrupt).toHaveBeenCalledWith('user-1', 'director'));
    expect(control.blockingError?.code).toBe('AGENT_STORY_APPROVAL_REQUIRED');
  });

  it('keeps every production mutation and finish action behind the same story approval gate', async () => {
    const store = {
      appendSessionEvent: vi.fn().mockResolvedValue(undefined),
      applyOperations: vi.fn(),
    };
    const service = new AgentSessionsService(store as never, {} as never, {} as never, {} as never, {} as never);
    const invokeTool = (service as unknown as {
      handleDirectorTool: (...args: unknown[]) => Promise<unknown>;
    }).handleDirectorTool.bind(service);
    const control = {
      finishRequested: false,
      warnings: [],
      focusMode: false,
      focusNodeIds: new Set<string>(),
      workflowKind: 'story-video',
      storyApprovalRequired: true,
      storyApproved: false,
    };

    for (const name of ['canvas.group', 'canvas.apply', 'canvas.finish']) {
      await expect(invokeTool(
        { userId: 'user-1', sessionId: 'session-1', threadId: 'director', lease: 3 },
        name,
        {},
        { threadId: 'director', turnId: 'turn-1', callId: `blocked-${name}` },
        control,
      )).rejects.toMatchObject({ code: 'AGENT_STORY_APPROVAL_REQUIRED' });
    }

    expect(store.applyOperations).not.toHaveBeenCalled();
  });

  it('unlocks story production only after the user approves the structured proposal', async () => {
    const store = {
      appendSessionEvent: vi.fn().mockResolvedValue(undefined),
      applyOperations: vi.fn().mockResolvedValue({ applied: true, revision: 2, operations: [], idMap: {} }),
    };
    const service = new AgentSessionsService(store as never, {} as never, {} as never, {} as never, {} as never);
    const invokeTool = (service as unknown as {
      handleDirectorTool: (...args: unknown[]) => Promise<unknown>;
    }).handleDirectorTool.bind(service);
    const control = {
      finishRequested: false,
      warnings: [],
      focusMode: false,
      focusNodeIds: new Set<string>(),
      workflowKind: 'story-video',
      storyApprovalRequired: true,
      storyApproved: false,
      completedSubagentIds: new Set(['story-planner-1']),
    };

    const approval = invokeTool(
      { userId: 'user-1', sessionId: 'session-1', threadId: 'director', lease: 3 },
      'user.ask',
      {
        purpose: 'story-approval',
        header: '确认剧本方案',
        question: '这个故事是否可以进入制作？',
        proposal: storyProposal,
        options: [
          { label: '确认制作', description: '按此方案进入画布制作', action: 'approve' },
          { label: '继续修改', description: '继续打磨故事', action: 'revise' },
        ],
      },
      { threadId: 'director', turnId: 'turn-1', callId: 'approve-story' },
      control,
    );
    await vi.waitFor(() => expect(store.appendSessionEvent).toHaveBeenCalledWith(
      'user-1', 'session-1', 3, 'agent.question', expect.objectContaining({ purpose: 'story-approval' }),
    ));
    const question = store.appendSessionEvent.mock.calls.find((call) => call[3] === 'agent.question')?.[4] as {
      id: string;
      options: Array<{ id: string; action?: string }>;
    };
    const approveOption = question.options.find((option) => option.action === 'approve')!;

    await service.answer('user-1', 'session-1', {
      questionId: question.id, kind: 'option', optionId: approveOption.id,
    });
    await expect(approval).resolves.toMatchObject({ status: 'waiting_for_user', questionId: question.id });
    const waitingControl = control as typeof control & { waitingForAnswer?: Promise<unknown> };
    await expect(waitingControl.waitingForAnswer).resolves.toMatchObject({ result: { selectedOption: { action: 'approve' } } });
    delete waitingControl.waitingForAnswer;
    expect(control.storyApproved).toBe(true);

    await invokeTool(
      { userId: 'user-1', sessionId: 'session-1', threadId: 'director', lease: 3 },
      'canvas.create',
      {
        requestId: 'write-after-approval',
        nodes: [{
          id: 'tmp-overview', type: 'input.text', name: '剧本概览', position: { x: 0, y: 0 },
          config: { text: '确认后的神秘快递故事。' },
        }],
      },
      { threadId: 'director', turnId: 'turn-1', callId: 'create-after-approval' },
      control,
    );

    expect(store.applyOperations).toHaveBeenCalledOnce();
  });

  it('requires a completed Director-authored subagent review before presenting a story for approval', async () => {
    const store = { appendSessionEvent: vi.fn().mockResolvedValue(undefined) };
    const service = new AgentSessionsService(store as never, {} as never, {} as never, {} as never, {} as never);
    const invokeTool = (service as unknown as {
      handleDirectorTool: (...args: unknown[]) => Promise<unknown>;
    }).handleDirectorTool.bind(service);

    await expect(invokeTool(
      { userId: 'user-1', sessionId: 'session-1', threadId: 'director', lease: 3 },
      'user.ask',
      {
        purpose: 'story-approval',
        header: '确认剧本方案',
        question: '这个故事是否可以进入制作？',
        proposal: storyProposal,
        options: [
          { label: '确认制作', description: '按此方案进入画布制作', action: 'approve' },
          { label: '继续修改', description: '继续打磨故事', action: 'revise' },
        ],
      },
      { threadId: 'director', turnId: 'turn-1', callId: 'approve-without-review' },
      {
        finishRequested: false,
        warnings: [],
        focusMode: false,
        focusNodeIds: new Set<string>(),
        workflowKind: 'story-video',
        storyApprovalRequired: true,
        storyApproved: false,
        completedSubagentIds: new Set<string>(),
      },
    )).rejects.toMatchObject({ code: 'AGENT_STORY_REVIEW_REQUIRED' });
  });

  it('uses native child completion events as story-review evidence', () => {
    const service = new AgentSessionsService({} as never, {} as never, {} as never, {} as never, {} as never);
    const recordCollaborationEvent = (service as unknown as {
      recordCollaborationEvent: (control: unknown, event: unknown) => void;
    }).recordCollaborationEvent.bind(service);
    const control = { completedSubagentIds: new Set<string>() };

    recordCollaborationEvent(control, {
      type: 'agent.completed',
      payload: { role: 'subagent', agentId: 'unrelated-1', name: '节点统计', task: '统计当前画布节点数量' },
    });
    recordCollaborationEvent(control, {
      type: 'agent.completed',
      payload: { role: 'subagent', agentId: 'story-planner-1', name: 'script_analysis', task: '/root/script_analysis' },
    });
    recordCollaborationEvent(control, {
      type: 'agent.completed',
      payload: { role: 'director', agentId: 'director', name: '主对话' },
    });

    expect([...control.completedSubagentIds]).toEqual(['story-planner-1']);
  });

  it('records separate read-only asset and shot reviews for MV production', () => {
    const service = new AgentSessionsService({} as never, {} as never, {} as never, {} as never, {} as never);
    const recordCollaborationEvent = (service as unknown as {
      recordCollaborationEvent: (control: unknown, event: unknown) => void;
    }).recordCollaborationEvent.bind(service);
    const control = {
      completedSubagentIds: new Set<string>(),
      completedAssetReviewSubagentIds: new Set<string>(),
      completedShotReviewSubagentIds: new Set<string>(),
    };

    recordCollaborationEvent(control, {
      type: 'agent.completed',
      payload: { role: 'subagent', agentId: 'asset-auditor', task: '审查人物、场景、剧情道具和状态锚点资产清单' },
    });
    recordCollaborationEvent(control, {
      type: 'agent.completed',
      payload: { role: 'subagent', agentId: 'h3-reviewer', task: '逐镜检查 MiniMax H3 提示词、动作预算和段间连续性' },
    });

    expect([...control.completedAssetReviewSubagentIds]).toEqual(['asset-auditor']);
    expect([...control.completedShotReviewSubagentIds]).toEqual(['h3-reviewer']);
  });

  it('restores an approved story and its review evidence when a stopped run simply continues', async () => {
    const events = [
      {
        seq: 6, type: 'agent.message', createdAt: new Date().toISOString(),
        payload: { role: 'user', text: '后续视频统一使用 AutoDL。' },
      },
      {
        seq: 8, type: 'agent.completed', createdAt: new Date().toISOString(),
        payload: { role: 'subagent', agentId: 'story-planner-1', task: '检查剧本冲突、节拍与反转' },
      },
      {
        seq: 9, type: 'agent.question', createdAt: new Date().toISOString(),
        payload: {
          id: 'story-question', purpose: 'story-approval', header: '确认剧本方案', question: '是否进入制作？', proposal: storyProposal,
          options: [
            { id: 'approve', label: '确认制作', description: '按此方案制作', action: 'approve' },
            { id: 'revise', label: '继续修改', description: '继续打磨', action: 'revise' },
          ],
        },
      },
      {
        seq: 10, type: 'user.answer', createdAt: new Date().toISOString(),
        payload: { questionId: 'story-question', purpose: 'story-approval', action: 'approve', answer: '确认制作' },
      },
    ];
    const store = { listWorkflowEvents: vi.fn().mockResolvedValue(events) };
    const service = new AgentSessionsService(store as never, {} as never, {} as never, {} as never, {} as never);
    const restoreStoryWorkflowState = (service as unknown as {
      restoreStoryWorkflowState: (userId: string, sessionId: string) => Promise<{
        approvedStoryProposal?: unknown;
        completedSubagentIds: Set<string>;
        userDirectives: string[];
      }>;
    }).restoreStoryWorkflowState.bind(service);

    const restored = await restoreStoryWorkflowState('user-1', 'session-1');

    expect(restored.approvedStoryProposal).toEqual(storyProposal);
    expect([...restored.completedSubagentIds]).toEqual(['story-planner-1']);
    expect(restored.userDirectives).toContain('后续视频统一使用 AutoDL。');
  });

  it('restores only MV review evidence completed after the latest production-plan change', async () => {
    const events = [
      {
        seq: 1, type: 'agent.completed', createdAt: new Date().toISOString(),
        payload: { role: 'subagent', agentId: 'old-asset-reviewer', task: '审查 MV 人物、地点和道具资产锚点' },
      },
      {
        seq: 2, type: 'agent.completed', createdAt: new Date().toISOString(),
        payload: { role: 'subagent', agentId: 'old-shot-reviewer', task: '逐镜检查 H3 提示词和连续性' },
      },
      {
        seq: 3, type: 'agent.message', createdAt: new Date().toISOString(),
        payload: { role: 'user', text: '把第 3 镜头的运镜改成固定机位' },
      },
      {
        seq: 4, type: 'agent.completed', createdAt: new Date().toISOString(),
        payload: { role: 'subagent', agentId: 'new-asset-reviewer', task: '重新审查 MV 人物、地点和道具资产锚点' },
      },
    ];
    const store = { listWorkflowEvents: vi.fn().mockResolvedValue(events) };
    const service = new AgentSessionsService(store as never, {} as never, {} as never, {} as never, {} as never);
    const restoreStoryWorkflowState = (service as unknown as {
      restoreStoryWorkflowState: (userId: string, sessionId: string) => Promise<{
        completedAssetReviewSubagentIds: Set<string>;
        completedShotReviewSubagentIds: Set<string>;
      }>;
    }).restoreStoryWorkflowState.bind(service);

    const restored = await restoreStoryWorkflowState('user-1', 'session-1');

    expect([...restored.completedAssetReviewSubagentIds]).toEqual(['new-asset-reviewer']);
    expect([...restored.completedShotReviewSubagentIds]).toEqual([]);
  });

  it('defaults story requests to collaborative approval unless the user explicitly waives confirmation', () => {
    const service = new AgentSessionsService({} as never, {} as never, {} as never, {} as never, {} as never);
    const storyApprovalRequired = (service as unknown as {
      storyApprovalRequired: (prompt: string, workflowKind: string) => boolean;
    }).storyApprovalRequired.bind(service);

    expect(storyApprovalRequired('@白白1.png 30秒短剧', 'story-video')).toBe(true);
    expect(storyApprovalRequired('按这个完整剧本直接制作，无需确认', 'story-video')).toBe(false);
    expect(storyApprovalRequired('把图片放大一点', 'general')).toBe(false);
  });

  it('cancels a pending user question after the stop lease is invalidated', async () => {
    const store = {
      appendSessionEvent: vi.fn().mockResolvedValue(undefined),
      beginStop: vi.fn().mockResolvedValue({ session: { id: 'session-1', status: 'STOPPING' }, threadIds: ['director'] }),
      finishStop: vi.fn().mockResolvedValue({ id: 'session-1', status: 'STOPPED' }),
    };
    const runtime = { interrupt: vi.fn().mockResolvedValue(true), forgetThread: vi.fn().mockResolvedValue(undefined) };
    const service = new AgentSessionsService(store as never, runtime as never, {} as never, {} as never, {} as never);
    const invokeTool = (service as unknown as {
      handleDirectorTool: (...args: unknown[]) => Promise<unknown>;
    }).handleDirectorTool.bind(service);
    const control = { finishRequested: false, reviewCount: 0, reviewerThreadId: null, warnings: [] } as Record<string, unknown>;
    const questionResult = invokeTool(
      { userId: 'user-1', sessionId: 'session-1', threadId: 'director', lease: 3 },
      'user.ask',
      { header: '方向', question: '选哪个方向？', options: [{ label: 'A', description: '方向 A' }] },
      { threadId: 'director', turnId: 'turn-1', callId: 'ask-1' },
      control,
      {}, '', {}, {}, new Set(),
    );
    await vi.waitFor(() => expect(store.appendSessionEvent).toHaveBeenCalledWith(
      'user-1', 'session-1', 3, 'agent.question', expect.any(Object),
    ));
    await vi.waitFor(() => expect(runtime.interrupt).toHaveBeenCalledWith('user-1', 'director'));
    runtime.interrupt.mockClear();
    const rejected = expect(control.waitingForAnswer as Promise<unknown>).rejects.toMatchObject({ code: 'AGENT_QUESTION_CANCELLED' });

    await service.stop('user-1', 'session-1');

    await expect(questionResult).resolves.toMatchObject({ status: 'waiting_for_user' });
    await rejected;
    expect(store.beginStop).toHaveBeenCalledBefore(runtime.interrupt);
    expect(runtime.interrupt).toHaveBeenCalledWith('user-1', 'director');
  });

  it('automatically resolves an exact @ filename against the bound canvas before steering Director', async () => {
    const store = {
      getRecord: vi.fn().mockResolvedValue({ directorThreadId: 'director', status: 'RUNNING', lease: 2 }),
      get: vi.fn().mockResolvedValue({ id: 'session-1', status: 'RUNNING' }),
      inspectCanvas: vi.fn().mockResolvedValue({
        revision: 4,
        graph: {
          nodes: [{ id: 'node-1', type: 'asset.reference', name: '白白.png', position: { x: 0, y: 0 }, config: { assetIds: ['asset-1'] } }],
          edges: [], groups: [], viewport: { x: 0, y: 0, zoom: 1 },
        },
      }),
      appendSessionEvent: vi.fn().mockResolvedValue(undefined),
    };
    const runtime = { steer: vi.fn().mockResolvedValue(true) };
    const service = new AgentSessionsService(store as never, runtime as never, {} as never, {} as never, {} as never);
    const control = {
      finishRequested: false, warnings: [], focusMode: false, focusNodeIds: new Set<string>(),
      workflowKind: 'general', createdNodeIds: new Set<string>(), createdNodeTypes: new Map(), referenceAssetNodeIds: new Set<string>(),
    };
    (service as unknown as { directorControls: Map<string, typeof control> }).directorControls.set('session-1', control);

    await service.message('user-1', 'session-1', { message: '用 @白白.png 制作30秒短剧', referencedNodeIds: [] });

    expect(runtime.steer).toHaveBeenCalledWith('user-1', 'director', expect.stringContaining('"id":"node-1"'));
    expect(runtime.steer.mock.calls[0]?.[2]).toContain('"name":"白白.png"');
    expect(store.appendSessionEvent).toHaveBeenCalledWith('user-1', 'session-1', 2, 'agent.message', expect.objectContaining({
      text: '用 @白白.png 制作30秒短剧', referencedNodeIds: ['node-1'],
    }));
    expect(control.workflowKind).toBe('story-video');
    expect(control.referenceAssetNodeIds.has('node-1')).toBe(true);
  });

  it('automatically resolves exact @ filenames when starting a new Agent session', async () => {
    const graph: CanvasGraph = {
      nodes: [
        { id: 'male-lead', type: 'asset.reference', name: '白白1.png', position: { x: 0, y: 0 }, config: { assetIds: ['asset-1'] } },
        { id: 'villain', type: 'asset.reference', name: '姚昊2.png', position: { x: 200, y: 0 }, config: { assetIds: ['asset-2'] } },
      ],
      edges: [], groups: [], viewport: { x: 0, y: 0, zoom: 1 },
    };
    const store = { create: vi.fn().mockResolvedValue({ id: 'session-1' }) };
    const textProviders = { resolveAgentConnection: vi.fn().mockResolvedValue({
      connection: { name: 'DeepSeek', baseUrl: 'https://api.deepseek.com', apiKey: 'secret' },
      availableModels: ['deepseek-v4-pro'], supportsVision: true,
    }) };
    const prisma = {
      canvas: { findFirst: vi.fn().mockResolvedValue({ graph }) },
      agentProviderSetting: { findUnique: vi.fn().mockResolvedValue({ proxyUrl: null }) },
    };
    const service = new AgentSessionsService(store as never, {} as never, {} as never, textProviders as never, prisma as never);
    const execute = vi.fn().mockResolvedValue(undefined);
    Reflect.set(service, 'execute', execute);

    await service.start('user-1', 'project-1', 'canvas-1', {
      prompt: '@白白1.png 为男主，@姚昊2.png 为反派，制作古装武侠短剧',
      brain: { type: 'text', textProviderConfigId: 'provider-1', modelId: 'deepseek-v4-pro', reasoningEffort: 'high' },
      referencedNodeIds: [],
    });
    await vi.waitFor(() => expect(execute).toHaveBeenCalledOnce());

    expect(execute.mock.calls[0]?.[3]).toEqual([
      expect.objectContaining({ id: 'male-lead', name: '白白1.png' }),
      expect.objectContaining({ id: 'villain', name: '姚昊2.png' }),
    ]);
  });

  it('rejects an unknown @ image filename before steering Director', async () => {
    const store = {
      getRecord: vi.fn().mockResolvedValue({ directorThreadId: 'director', status: 'RUNNING', lease: 2 }),
      get: vi.fn().mockResolvedValue({ id: 'session-1', status: 'RUNNING' }),
      appendSessionEvent: vi.fn().mockResolvedValue(undefined),
      inspectCanvas: vi.fn().mockResolvedValue({
        revision: 4,
        graph: {
          nodes: [{ id: 'node-1', type: 'asset.reference', name: '白白1.png', position: { x: 0, y: 0 }, config: { assetIds: ['asset-1'] } }],
          edges: [], groups: [], viewport: { x: 0, y: 0, zoom: 1 },
        },
      }),
    };
    const runtime = { steer: vi.fn().mockResolvedValue(true) };
    const service = new AgentSessionsService(store as never, runtime as never, {} as never, {} as never, {} as never);

    await expect(service.message('user-1', 'session-1', {
      message: '@nanka2.png 为女主', referencedNodeIds: [],
    })).rejects.toMatchObject({ code: 'AGENT_NODE_REFERENCE_NAME_NOT_FOUND', status: 422 });
    expect(runtime.steer).not.toHaveBeenCalled();
  });

  it('requires an explicit @ selection when multiple canvas nodes have the same filename', async () => {
    const store = {
      getRecord: vi.fn().mockResolvedValue({ directorThreadId: 'director', status: 'RUNNING', lease: 2 }),
      get: vi.fn().mockResolvedValue({ id: 'session-1', status: 'RUNNING' }),
      appendSessionEvent: vi.fn().mockResolvedValue(undefined),
      inspectCanvas: vi.fn().mockResolvedValue({
        revision: 4,
        graph: {
          nodes: [
            { id: 'node-1', type: 'asset.reference', name: '白白1.png', position: { x: 0, y: 0 }, config: { assetIds: ['asset-1'] } },
            { id: 'node-2', type: 'asset.reference', name: '白白1.png', position: { x: 200, y: 0 }, config: { assetIds: ['asset-2'] } },
          ],
          edges: [], groups: [], viewport: { x: 0, y: 0, zoom: 1 },
        },
      }),
    };
    const runtime = { steer: vi.fn().mockResolvedValue(true) };
    const service = new AgentSessionsService(store as never, runtime as never, {} as never, {} as never, {} as never);

    await expect(service.message('user-1', 'session-1', {
      message: '@白白1.png 为男主', referencedNodeIds: [],
    })).rejects.toMatchObject({ code: 'AGENT_NODE_REFERENCE_AMBIGUOUS', status: 422 });
    expect(runtime.steer).not.toHaveBeenCalled();

    await service.message('user-1', 'session-1', {
      message: '@白白1.png 为男主', referencedNodeIds: ['node-2'],
    });
    expect(runtime.steer.mock.calls[0]?.[2]).toContain('"id":"node-2"');
    expect(runtime.steer.mock.calls[0]?.[2]).not.toContain('"id":"node-1"');
  });

  it('invalidates an approved story when an active steering message changes story structure', async () => {
    const store = {
      getRecord: vi.fn().mockResolvedValue({ directorThreadId: 'director', status: 'RUNNING', lease: 2 }),
      get: vi.fn().mockResolvedValue({ id: 'session-1', status: 'RUNNING' }),
      appendSessionEvent: vi.fn().mockResolvedValue(undefined),
    };
    const runtime = { steer: vi.fn().mockResolvedValue(true) };
    const service = new AgentSessionsService(store as never, runtime as never, {} as never, {} as never, {} as never);
    const control = {
      finishRequested: false, warnings: [], focusMode: false, focusNodeIds: new Set<string>(),
      workflowKind: 'story-video' as const, storyApprovalRequired: true, storyApproved: true,
      approvedStoryProposal: storyProposal, completedSubagentIds: new Set(['story-planner-1']),
      createdNodeIds: new Set<string>(), createdNodeTypes: new Map(), referenceAssetNodeIds: new Set<string>(),
    };
    (service as unknown as { directorControls: Map<string, typeof control> }).directorControls.set('session-1', control);

    await service.message('user-1', 'session-1', { message: '把结局改成白白真的拆出一个危险装置。', referencedNodeIds: [] });

    expect(control.storyApproved).toBe(false);
    expect(control.approvedStoryProposal).toBeUndefined();
    expect([...control.completedSubagentIds]).toEqual([]);
  });

  it('continues a stopped conversation in the same session with a fresh Director turn', async () => {
    const now = new Date('2026-08-31T04:00:00.000Z');
    const stopped = {
      id: 'session-1', userId: 'user-1', projectId: 'project-1', title: '短剧编排', status: 'STOPPED', prompt: '制作短剧',
      brainType: 'text', textProviderConfigId: 'provider-1', startRevision: 1, finalRevision: 3, lease: 2,
      modelId: 'deepseek-v4-pro', reasoningEffort: 'high', warnings: null, errorCode: null, errorMessage: null,
      directorThreadId: null, storyThreadId: null, architectThreadId: null, reviewerThreadId: null,
      startedAt: now, finishedAt: now, undoneAt: null, createdAt: now, updatedAt: now,
    };
    const resumed = { ...stopped, status: 'QUEUED', finalRevision: null, lease: 3, startedAt: null, finishedAt: null };
    const store = {
      getRecord: vi.fn().mockResolvedValue(stopped),
      resume: vi.fn().mockResolvedValue(resumed),
      appendSessionEvent: vi.fn().mockResolvedValue(undefined),
    };
    const textProviders = { resolveAgentConnection: vi.fn().mockResolvedValue({
      connection: { kind: 'deepseek', name: 'DeepSeek', baseUrl: 'https://api.deepseek.com', apiKey: 'secret' },
      availableModels: ['deepseek-v4-pro'], supportsVision: true,
    }) };
    const prisma = { agentProviderSetting: { findUnique: vi.fn().mockResolvedValue({ proxyUrl: null }) } };
    const service = new AgentSessionsService(store as never, {} as never, {} as never, textProviders as never, prisma as never);
    const execute = vi.fn(async (..._args: unknown[]) => undefined);
    Reflect.set(service, 'execute', execute);

    await expect(service.message('user-1', 'session-1', {
      message: '刚才方向跑偏了，保留人物锚点，重新做镜头组。', referencedNodeIds: [],
    })).resolves.toMatchObject({ id: 'session-1', status: 'QUEUED', lease: 3 });
    await vi.waitFor(() => expect(execute).toHaveBeenCalled());

    expect(store.resume).toHaveBeenCalledWith('user-1', 'session-1');
    expect(store.appendSessionEvent).toHaveBeenCalledWith('user-1', 'session-1', 3, 'agent.message', expect.objectContaining({
      role: 'user', text: '刚才方向跑偏了，保留人物锚点，重新做镜头组。', continued: true,
    }));
    expect(execute).toHaveBeenCalledWith(
      'user-1', 'session-1', expect.objectContaining({ supportsVision: true }), [],
      expect.objectContaining({ message: '刚才方向跑偏了，保留人物锚点，重新做镜头组。' }),
    );
  });

  it.each([
    { toolsChanged: false, compactionFails: false, productionMode: false },
    { toolsChanged: true, compactionFails: false, productionMode: false },
    { toolsChanged: false, compactionFails: true, productionMode: false },
    { toolsChanged: false, compactionFails: true, productionMode: true },
  ])('continues without stale tools, busy compact turns or replaying UI deltas ($toolsChanged, $compactionFails)', async ({ toolsChanged, compactionFails, productionMode }) => {
    const graph: CanvasGraph = { nodes: [], edges: [], groups: [], viewport: { x: 0, y: 0, zoom: 1 } };
    const now = new Date('2026-09-03T08:00:00.000Z');
    const stopped = {
      id: 'session-native-resume', userId: 'user-1', projectId: 'project-1', canvasId: 'canvas-1', title: '整理画布',
      status: 'STOPPED', prompt: '整理画布', brainType: 'text', textProviderConfigId: 'provider-1',
      startRevision: 2, startSettingsRevision: 0, finalRevision: 3, finalSettingsRevision: 0, lease: 1,
      modelId: 'deepseek-v4-pro', reasoningEffort: 'high', warnings: null, errorCode: null, errorMessage: null,
      directorThreadId: 'durable-director', storyThreadId: null, architectThreadId: null, reviewerThreadId: null,
      startedAt: now, finishedAt: now, undoneAt: null, createdAt: now, updatedAt: now,
    };
    const resumed = { ...stopped, status: 'QUEUED', finalRevision: null, lease: 2, startedAt: null, finishedAt: null };
    let recordCalls = 0;
    let settle!: (status: 'completed' | 'failed') => void;
    const settled = new Promise<'completed' | 'failed'>((resolve) => { settle = resolve; });
    const store = {
      restoreDiscoveredAssetIds: vi.fn().mockResolvedValue(new Set(['previous-original'])),
      getRecord: vi.fn(async () => (++recordCalls === 1 ? stopped : resumed)),
      resume: vi.fn().mockResolvedValue(resumed),
      transition: vi.fn().mockResolvedValue(resumed),
      registerThread: vi.fn().mockResolvedValue(undefined),
      appendSessionEvent: vi.fn().mockResolvedValue(undefined),
      listEvents: vi.fn().mockResolvedValue([{
        seq: 1, type: 'agent.text.delta', createdAt: now.toISOString(),
        payload: { role: 'director', delta: '不应重新注入模型的旧 UI delta' },
      }]),
      latestContextUsage: vi.fn().mockResolvedValue({ totalTokens: 96_000, modelContextWindow: 128_000 }),
      inspectCanvas: vi.fn().mockResolvedValue({ revision: 3, graph }),
      complete: vi.fn(async () => { settle('completed'); return resumed; }),
      fail: vi.fn(async () => { settle('failed'); return resumed; }),
    };
    let toolHandler!: (name: string, args: unknown, context: { threadId: string; turnId: string; callId: string }) => Promise<unknown>;
    const runtime = {
      startThread: vi.fn(async (input: { toolHandler: typeof toolHandler }) => {
        toolHandler = input.toolHandler;
        return 'replacement-director';
      }),
      resumeThread: vi.fn(async (input: { toolHandler: typeof toolHandler; threadId: string }) => {
        toolHandler = input.toolHandler;
        return input.threadId;
      }),
      retainThread: vi.fn().mockResolvedValue(vi.fn()),
      runTurn: vi.fn(async ({ threadId, message }: { threadId: string; message: string }) => {
        await toolHandler('canvas_finish', {}, { threadId, turnId: 'turn-2', callId: 'finish-2' });
        return { turnId: 'turn-2', status: 'completed', text: message, error: null };
      }),
      flushCollaborationEvents: vi.fn().mockResolvedValue(undefined),
      compactThread: compactionFails
        ? vi.fn().mockRejectedValue(new Error('Codex context compaction timed out'))
        : vi.fn().mockResolvedValue(undefined),
      interrupt: vi.fn().mockResolvedValue(true),
      detachThreadTree: vi.fn().mockResolvedValue(undefined),
      forgetThreadTree: vi.fn().mockResolvedValue(undefined),
    };
    const textProviders = { resolveAgentConnection: vi.fn().mockResolvedValue({
      connection: { name: 'DeepSeek', baseUrl: 'https://api.deepseek.com', apiKey: 'secret' },
      availableModels: ['deepseek-v4-pro'], supportsVision: true,
    }) };
    const prisma = {
      auditLog: { findFirst: vi.fn(), create: vi.fn().mockResolvedValue({}) },
      agentSession: { findFirst: vi.fn().mockResolvedValue({
        canvas: { id: 'canvas-1', name: '默认场景', revision: 3, productionContext: {}, project: { id: 'project-1', name: '项目', settingsRevision: 0, productionContext: {} } },
      }) },
      agentProviderSetting: { findUnique: vi.fn().mockResolvedValue({ proxyUrl: null }) },
      asset: { findMany: vi.fn().mockResolvedValue([]) },
      skill: { findMany: vi.fn().mockResolvedValue([]) },
      user: { findUnique: vi.fn().mockResolvedValue({ generationDefaults: null }) },
      textProviderConfig: { findMany: vi.fn().mockResolvedValue([]) },
      comfyUiConfig: { findMany: vi.fn().mockResolvedValue([]) },
      autoDlConfig: { findUnique: vi.fn().mockResolvedValue({ enabled: true }) },
    };
    const production = productionMode ? { featureMode: () => 'on', begin: vi.fn().mockResolvedValue(null) } : undefined;
    const service = new AgentSessionsService(store as never, runtime as never, {} as never, textProviders as never, prisma as never, undefined, production as never);

    const toolset = (service as unknown as { directorTools: (...args: unknown[]) => unknown }).directorTools('responses', true, undefined, 'general');
    prisma.auditLog.findFirst.mockResolvedValue({ data: { toolsetHash: toolsChanged ? 'old-tools' : hashProductionValue(toolset) } });

    await service.message('user-1', stopped.id, { message: '继续完成剩余节点', referencedNodeIds: [] });
    await expect(settled).resolves.toBe('completed');
    expect(store.restoreDiscoveredAssetIds).toHaveBeenCalledWith('user-1', stopped.id);
    expect(prisma.asset.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: { in: ['previous-original'] }, userId: 'user-1', status: 'READY', deletedAt: null } }));

    if (toolsChanged) {
      expect(runtime.resumeThread).not.toHaveBeenCalled();
      expect(runtime.startThread).toHaveBeenCalledWith(expect.objectContaining({ dynamicTools: toolset }));
    } else {
      expect(runtime.resumeThread).toHaveBeenCalledWith(expect.objectContaining({ threadId: 'durable-director' }));
      if (compactionFails) {
        if (productionMode) expect(runtime.interrupt).not.toHaveBeenCalled();
        else expect(runtime.interrupt).toHaveBeenCalledWith('user-1', 'durable-director');
        expect(runtime.detachThreadTree).toHaveBeenCalledWith('user-1', 'durable-director');
        expect(runtime.detachThreadTree).toHaveBeenCalledBefore(runtime.startThread);
        expect(runtime.startThread).toHaveBeenCalledWith(expect.objectContaining({ dynamicTools: toolset, reasoningEffort: 'high' }));
        expect(runtime.runTurn).toHaveBeenCalledTimes(1);
        expect(runtime.runTurn.mock.calls[0]?.[0].threadId).toBe('replacement-director');
        expect(store.registerThread).toHaveBeenCalledWith('user-1', stopped.id, 2, 'director', 'replacement-director', expect.anything());
        expect(JSON.parse(runtime.runTurn.mock.calls[0]?.[0].message ?? '{}')).toMatchObject({ recoveryContext: { priorUserDirectives: ['整理画布'] } });
      } else {
        expect(runtime.startThread).not.toHaveBeenCalled();
      }
    }
    expect(store.listEvents).not.toHaveBeenCalled();
    if (productionMode) {
      expect(runtime.compactThread).not.toHaveBeenCalled();
      expect(store.appendSessionEvent).toHaveBeenCalledWith('user-1', stopped.id, 2, 'agent.progress', expect.objectContaining({ state: 'context_checkpoint_restored' }));
    }
    if (!toolsChanged && !productionMode) {
      expect(runtime.compactThread).toHaveBeenCalledWith('user-1', 'durable-director');
      expect(runtime.compactThread).toHaveBeenCalledBefore(runtime.runTurn);
    }
    expect(runtime.runTurn.mock.calls[0]?.[0].message).not.toContain('conversationHistory');
    expect(runtime.runTurn.mock.calls[0]?.[0].message).not.toContain('不应重新注入模型的旧 UI delta');
    const continuation = JSON.parse(runtime.runTurn.mock.calls[0]?.[0].message ?? '{}') as {
      generation?: { autoDl?: { enabled?: boolean; models?: Array<{ id?: string }> } };
    };
    if (!toolsChanged && !compactionFails) {
    expect(continuation.generation?.autoDl?.enabled).toBe(true);
    expect(continuation.generation?.autoDl?.models?.map((model) => model.id)).toEqual(expect.arrayContaining([
      'minimax_h3_image_audio_to_video_v2_15s',
      'minimax_h3_lightx2v_v5_15s',
      'minimax_h3_lightx2v_v5',
    ]));
    }
    expect(runtime.detachThreadTree).toHaveBeenCalledWith('user-1', toolsChanged ? 'replacement-director' : 'durable-director');
    expect(runtime.forgetThreadTree).not.toHaveBeenCalled();
  });

  it.each([false, true])('retains older referenced originals outside the latest 100 assets (focused=%s)', async (focused) => {
    const graph: CanvasGraph = {
      nodes: ['cast-x', 'cast-n', 'cast-y'].map(id => ({
        id, type: 'asset.reference', name: id, position: { x: 0, y: 0 }, config: { assetIds: [`original-${id}`] },
      })),
      edges: [], groups: [], viewport: { x: 0, y: 0, zoom: 1 },
    };
    const asset = (id: string) => ({ id, originalName: `${id}.png`, kind: 'IMAGE', mimeType: 'image/png', metadata: null });
    const recent = Array.from({ length: 100 }, (_, i) => asset(`recent-${i}`));
    const expectedOldIds = focused ? ['original-cast-x'] : ['discovered-old', 'original-cast-x', 'original-cast-n', 'original-cast-y'];
    const findMany = vi.fn().mockResolvedValueOnce(recent).mockResolvedValueOnce(expectedOldIds.map(asset));
    const store = { inspectCanvas: vi.fn().mockResolvedValue({ revision: 9, graph }) };
    const prisma = {
      agentSession: { findFirst: vi.fn().mockResolvedValue({ canvas: { id: 'canvas-1', name: '场景', revision: 9, productionContext: {}, project: { id: 'project-1', name: '项目', settingsRevision: 0, productionContext: {} } } }) },
      asset: { findMany },
      skill: { findMany: vi.fn().mockResolvedValue([]) },
      user: { findUnique: vi.fn().mockResolvedValue({ generationDefaults: { text: null, image: null, video: null } }) },
      textProviderConfig: { findMany: vi.fn().mockResolvedValue([]) },
      comfyUiConfig: { findMany: vi.fn().mockResolvedValue([]) },
      autoDlConfig: { findUnique: vi.fn().mockResolvedValue({ enabled: true }) },
    };
    const service = new AgentSessionsService(store as never, {} as never, {} as never, {} as never, prisma as never);
    const internal = service as unknown as {
      contextSnapshot: (...args: unknown[]) => Promise<{ assets: Array<{ id: string }> }>;
      productionAssets: (...args: unknown[]) => Array<{ id: string }>;
    };
    const discovered = new Set(focused ? [] : ['discovered-old']);
    const snapshot = await internal.contextSnapshot('user-1', 'session-1', new Set(focused ? ['cast-x'] : []), discovered);

    expect(findMany).toHaveBeenNthCalledWith(1, expect.objectContaining({ take: 100 }));
    expect(findMany).toHaveBeenNthCalledWith(2, {
      where: { id: { in: expectedOldIds }, userId: 'user-1', status: 'READY', deletedAt: null },
      select: { id: true, originalName: true, kind: true, mimeType: true, metadata: true },
    });
    expect(snapshot.assets).toHaveLength(focused ? 1 : 104);
    expect(internal.productionAssets(snapshot, discovered).map(item => item.id)).toEqual(expectedOldIds);
  });

  it('limits referenced-node context and canvas.inspect to the focused subgraph', async () => {
    const graph: CanvasGraph = {
      nodes: [
        { id: 'focus', type: 'asset.reference', name: '白白.png', position: { x: 0, y: 0 }, config: { assetIds: ['asset-focus'] } },
        { id: 'unrelated', type: 'input.text', name: '无关旧剧情', position: { x: 300, y: 0 }, config: { text: '不要影响本次任务' } },
      ],
      edges: [{ id: 'edge-1', source: 'focus', target: 'unrelated' }],
      groups: [],
      viewport: { x: 0, y: 0, zoom: 1 },
    };
    const store = {
      inspectCanvas: vi.fn().mockResolvedValue({ revision: 9, graph }),
      appendSessionEvent: vi.fn().mockResolvedValue(undefined),
    };
    const prisma = {
      auditLog: { create: vi.fn().mockResolvedValue({}) },
      agentSession: { findFirst: vi.fn().mockResolvedValue({ canvas: { id: 'canvas-1', name: '默认场景', revision: 9, productionContext: {}, project: { id: 'project-1', name: '项目', settingsRevision: 0, productionContext: {} } } }) },
      asset: { findMany: vi.fn().mockResolvedValue([
        { id: 'asset-focus', originalName: '白白.png', kind: 'IMAGE', mimeType: 'image/png' },
        { id: 'asset-other', originalName: '旧分镜.png', kind: 'IMAGE', mimeType: 'image/png' },
      ]) },
      skill: { findMany: vi.fn().mockResolvedValue([]) },
      user: { findUnique: vi.fn().mockResolvedValue({ generationDefaults: { text: null, image: null, video: null } }) },
      textProviderConfig: { findMany: vi.fn().mockResolvedValue([]) },
      comfyUiConfig: { findMany: vi.fn().mockResolvedValue([]) },
      autoDlConfig: { findUnique: vi.fn().mockResolvedValue({ enabled: true }) },
    };
    const service = new AgentSessionsService(store as never, {} as never, {} as never, {} as never, prisma as never);
    const snapshot = await (service as unknown as {
      contextSnapshot: (userId: string, sessionId: string, focusNodeIds: Set<string>) => Promise<{
        canvas: { graph: CanvasGraph };
        assets: Array<{ id: string }>;
        autoDl: { enabled: boolean; models: Array<{ id: string; maxDurationSeconds: number }> };
      }>;
    }).contextSnapshot('user-1', 'session-1', new Set(['focus']));

    expect(snapshot.canvas.graph.nodes.map((node) => node.id)).toEqual(['focus']);
    expect(snapshot.canvas.graph.edges).toEqual([]);
    expect(snapshot.assets.map((asset) => asset.id)).toEqual(['asset-focus']);
    expect(snapshot.autoDl.enabled).toBe(true);
    expect(snapshot.autoDl.models).toHaveLength(3);
    expect(snapshot.autoDl.models).toContainEqual(expect.objectContaining({
      id: 'minimax_h3_lightx2v_v5', maxDurationSeconds: 10,
    }));

    const invokeTool = (service as unknown as {
      handleDirectorTool: (...args: unknown[]) => Promise<unknown>;
    }).handleDirectorTool.bind(service);
    const inspection = await invokeTool(
      { userId: 'user-1', sessionId: 'session-1', threadId: 'director', lease: 3 },
      'canvas.inspect',
      {},
      { threadId: 'director', turnId: 'turn-1', callId: 'inspect-focus' },
      { finishRequested: false, warnings: [], focusMode: true, focusNodeIds: new Set(['focus']) },
    ) as { graph: CanvasGraph; generation: { autoDl: { enabled: boolean; models: Array<{ id: string }> } } };
    expect(inspection.graph.nodes.map((node) => node.id)).toEqual(['focus']);
    expect(inspection.graph.edges).toEqual([]);
    expect(inspection.generation.autoDl.enabled).toBe(true);
    expect(inspection.generation.autoDl.models.map((model) => model.id)).toContain('minimax_h3_lightx2v_v5_15s');
  });

  it.each(['update_node', 'updateNode'])('normalizes the common %s canvas operation alias before applying it', async (type) => {
    const store = {
      appendSessionEvent: vi.fn().mockResolvedValue(undefined),
      applyOperations: vi.fn().mockResolvedValue({ applied: true, revision: 2, operations: [], idMap: {} }),
    };
    const service = new AgentSessionsService(store as never, {} as never, {} as never, {} as never, {} as never);
    const invokeTool = (service as unknown as {
      handleDirectorTool: (...args: unknown[]) => Promise<unknown>;
    }).handleDirectorTool.bind(service);

    await invokeTool(
      { userId: 'user-1', sessionId: 'session-1', threadId: 'director', lease: 3 },
      'canvas.apply',
      {
        requestId: `request-${type}`,
        operations: [{
          type,
          node: { id: 'node-1', type: 'input.text', name: '开场', position: { x: 0, y: 0 }, config: { text: '夜色城市' } },
        }],
      },
      { threadId: 'director', turnId: 'turn-1', callId: `apply-${type}` },
      { finishRequested: false, warnings: [], focusMode: false, focusNodeIds: new Set<string>() },
    );

    expect(store.applyOperations).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 'session-1' }),
      expect.objectContaining({ operations: [expect.objectContaining({ type: 'node.update' })] }),
    );
  });

  it('merges a partial node.update into the current node before applying it', async () => {
    const currentNode = {
      id: 'scene-anchor', type: 'generate.image' as const, name: '公寓暖回忆', position: { x: 120, y: 240 },
      config: {
        prompt: '公寓客厅暖回忆空间关系', size: '16:9' as const, resolution: '2k' as const,
        imageAssetIds: [], productionRole: 'shot.keyframe' as const,
      },
    };
    const store = {
      appendSessionEvent: vi.fn().mockResolvedValue(undefined),
      inspectCanvas: vi.fn().mockResolvedValue({
        revision: 7,
        graph: { nodes: [currentNode], edges: [], groups: [], viewport: { x: 0, y: 0, zoom: 1 } },
      }),
      applyOperations: vi.fn().mockResolvedValue({ applied: true, revision: 8, operations: [], idMap: {} }),
    };
    const service = new AgentSessionsService(store as never, {} as never, {} as never, {} as never, {} as never);
    const invokeTool = (service as unknown as {
      handleDirectorTool: (...args: unknown[]) => Promise<unknown>;
    }).handleDirectorTool.bind(service);

    await invokeTool(
      { userId: 'user-1', sessionId: 'session-1', threadId: 'director', lease: 3 },
      'canvas.apply',
      {
        requestId: 'patch-scene-role',
        operations: [{ type: 'node.update', node: { id: 'scene-anchor', config: { productionRole: 'scene.anchor' } } }],
      },
      { threadId: 'director', turnId: 'turn-1', callId: 'apply-partial-node' },
      { finishRequested: false, warnings: [], focusMode: false, focusNodeIds: new Set<string>() },
    );

    expect(store.applyOperations).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 'session-1' }),
      expect.objectContaining({
        operations: [{
          type: 'node.update',
          node: expect.objectContaining({
            id: 'scene-anchor', type: 'generate.image', name: '公寓暖回忆', position: { x: 120, y: 240 },
            config: expect.objectContaining({
              prompt: '公寓客厅暖回忆空间关系', size: '16:9', resolution: '2k', productionRole: 'scene.anchor',
            }),
          }),
        }],
      }),
    );
  });

  it.each([
    ['flat source and target', { source: 'source-node', target: 'target-node', referenceRole: 'subject' }],
    ['edge without id', { edge: { source: 'source-node', target: 'target-node', referenceRole: 'subject' } }],
    ['flat sourceNodeId and targetNodeId', { sourceNodeId: 'source-node', sourceHandle: 'output', targetNodeId: 'target-node', targetHandle: 'input', referenceRole: 'subject' }],
    ['flat fromNodeId and toNodeId', { fromNodeId: 'source-node', toNodeId: 'target-node', referenceRole: 'subject' }],
    ['connection object', { connection: { source: 'source-node', target: 'target-node', referenceRole: 'subject' } }],
    ['edge sourceNodeId and targetNodeId', { edge: { sourceNodeId: 'source-node', targetNodeId: 'target-node', referenceRole: 'subject' } }],
  ])('normalizes the observed %s edge.connect shape before applying it', async (_label, edgeInput) => {
    const store = {
      appendSessionEvent: vi.fn().mockResolvedValue(undefined),
      applyOperations: vi.fn().mockResolvedValue({ applied: true, revision: 2, operations: [], idMap: {} }),
    };
    const service = new AgentSessionsService(store as never, {} as never, {} as never, {} as never, {} as never);
    const invokeTool = (service as unknown as {
      handleDirectorTool: (...args: unknown[]) => Promise<unknown>;
    }).handleDirectorTool.bind(service);

    await invokeTool(
      { userId: 'user-1', sessionId: 'session-1', threadId: 'director', lease: 3 },
      'canvas.apply',
      {
        requestId: `connect-${_label.replaceAll(' ', '-')}`,
        operations: [{ type: 'edge.connect', ...edgeInput }],
      },
      { threadId: 'director', turnId: 'turn-1', callId: `apply-${_label}` },
      { finishRequested: false, warnings: [], focusMode: false, focusNodeIds: new Set<string>() },
    );

    expect(store.applyOperations).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 'session-1' }),
      expect.objectContaining({
        operations: [{
          type: 'edge.connect',
          edge: {
            id: expect.any(String),
            source: 'source-node',
            target: 'target-node',
            referenceRole: 'subject',
          },
        }],
      }),
    );
  });

  it('directs every new node through canvas.create instead of canvas.apply', async () => {
    const store = { appendSessionEvent: vi.fn().mockResolvedValue(undefined), applyOperations: vi.fn() };
    const service = new AgentSessionsService(store as never, {} as never, {} as never, {} as never, {} as never);
    const invokeTool = (service as unknown as {
      handleDirectorTool: (...args: unknown[]) => Promise<unknown>;
    }).handleDirectorTool.bind(service);

    await expect(invokeTool(
      { userId: 'user-1', sessionId: 'session-1', threadId: 'director', lease: 3 },
      'canvas.apply',
      {
        requestId: 'legacy-add',
        operations: [{
          type: 'node.add',
          node: { id: 'tmp-node', type: 'input.text', name: '开场', position: { x: 0, y: 0 }, config: { text: '夜色城市' } },
        }],
      },
      { threadId: 'director', turnId: 'turn-1', callId: 'apply-add' },
      { finishRequested: false, warnings: [], focusMode: false, focusNodeIds: new Set<string>() },
    )).rejects.toMatchObject({ code: 'AGENT_USE_CANVAS_CREATE' });

    const failed = store.appendSessionEvent.mock.calls.find((call) => call[3] === 'tool.failed')?.[4] as { message: string };
    expect(failed.message).toContain('canvas.create');
    expect(store.applyOperations).not.toHaveBeenCalled();
  });

  it('creates linked and standalone nodes through compact canvas.create calls', async () => {
    const store = {
      appendSessionEvent: vi.fn().mockResolvedValue(undefined),
      applyOperations: vi.fn().mockResolvedValue({ applied: true, revision: 2, operations: [], idMap: {} }),
    };
    const service = new AgentSessionsService(store as never, {} as never, {} as never, {} as never, {} as never);
    const invokeTool = (service as unknown as {
      handleDirectorTool: (...args: unknown[]) => Promise<unknown>;
    }).handleDirectorTool.bind(service);

    await invokeTool(
      { userId: 'user-1', sessionId: 'session-1', threadId: 'director', lease: 3 },
      'canvas.create',
      {
        requestId: 'create-scenes',
        sourceNodeId: 'source-image',
        sourceReferenceRole: 'subject',
        nodes: [
          { id: 'tmp-linked', type: 'generate.image', name: '镜头一', position: { x: 300, y: 0 }, config: { prompt: '角色走进房间', size: '9:16', resolution: '1k' } },
          { id: 'tmp-linked-two', type: 'generate.image', name: '镜头二', position: { x: 300, y: 240 }, config: { prompt: '角色坐在窗边', size: '9:16', resolution: '1k' } },
        ],
      },
      { threadId: 'director', turnId: 'turn-1', callId: 'create-1' },
      { finishRequested: false, warnings: [], focusMode: true, focusNodeIds: new Set(['source-image']) },
    );
    await invokeTool(
      { userId: 'user-1', sessionId: 'session-1', threadId: 'director', lease: 3 },
      'canvas.create',
      {
        requestId: 'create-standalone',
        nodes: [{ id: 'tmp-standalone', type: 'input.text', name: '剧情摘要', position: { x: 0, y: 240 }, config: { text: '三幕结构' } }],
      },
      { threadId: 'director', turnId: 'turn-1', callId: 'create-2' },
      { finishRequested: false, warnings: [], focusMode: true, focusNodeIds: new Set(['source-image']) },
    );

    expect(store.applyOperations).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 'session-1' }),
      {
        requestId: 'create-scenes',
        operations: [
          expect.objectContaining({ type: 'node.add', node: expect.objectContaining({ id: 'tmp-linked', type: 'generate.image' }) }),
          expect.objectContaining({ type: 'node.add', node: expect.objectContaining({ id: 'tmp-linked-two', type: 'generate.image' }) }),
          { type: 'edge.connect', edge: { id: 'tmp-source-edge-1', source: 'source-image', target: 'tmp-linked', referenceRole: 'subject' } },
          { type: 'edge.connect', edge: { id: 'tmp-source-edge-2', source: 'source-image', target: 'tmp-linked-two', referenceRole: 'subject' } },
        ],
      },
    );
    expect(store.applyOperations).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 'session-1' }),
      {
        requestId: 'create-standalone',
        operations: [expect.objectContaining({ type: 'node.add', node: expect.objectContaining({ id: 'tmp-standalone', type: 'input.text' }) })],
      },
    );
  });

  it('creates new nodes, their connections, and a group in one atomic canvas.group call', async () => {
    const store = {
      appendSessionEvent: vi.fn().mockResolvedValue(undefined),
      applyOperations: vi.fn().mockResolvedValue({ applied: true, revision: 2, operations: [], idMap: {} }),
    };
    const service = new AgentSessionsService(store as never, {} as never, {} as never, {} as never, {} as never);
    const invokeTool = (service as unknown as {
      handleDirectorTool: (...args: unknown[]) => Promise<unknown>;
    }).handleDirectorTool.bind(service);

    await invokeTool(
      { userId: 'user-1', sessionId: 'session-1', threadId: 'director', lease: 3 },
      'canvas.group',
      {
        requestId: 'create-shot-01',
        group: { id: 'tmp-shot-01', name: '镜头 01', position: { x: 400, y: 80 } },
        nodes: [
          { id: 'tmp-keyframe', type: 'generate.image', name: '镜头 01 关键帧', position: { x: 24, y: 52 }, config: { prompt: '人物推门', size: '9:16', resolution: '1k' } },
          { id: 'tmp-video', type: 'generate.video', name: '镜头 01 视频', position: { x: 300, y: 52 }, config: { prompt: '镜头缓慢推进', provider: 'libtv', aspectRatio: '9:16', resolution: '720p' } },
        ],
        connections: [{ source: 'tmp-keyframe', target: 'tmp-video', referenceRole: 'first-frame' }],
      },
      { threadId: 'director', turnId: 'turn-1', callId: 'group-1' },
      { finishRequested: false, warnings: [], focusMode: false, focusNodeIds: new Set<string>() },
    );

    expect(store.applyOperations).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 'session-1' }),
      {
        requestId: 'create-shot-01',
        operations: [
          expect.objectContaining({ type: 'node.add', node: expect.objectContaining({ id: 'tmp-keyframe', position: { x: 424, y: 132 } }) }),
          expect.objectContaining({ type: 'node.add', node: expect.objectContaining({ id: 'tmp-video', position: { x: 700, y: 132 } }) }),
          { type: 'edge.connect', edge: { id: 'tmp-group-edge-1', source: 'tmp-keyframe', target: 'tmp-video', referenceRole: 'first-frame' } },
          expect.objectContaining({
            type: 'group.create',
            group: expect.objectContaining({ id: 'tmp-shot-01', name: '镜头 01', position: { x: 400, y: 80 } }),
            nodeIds: ['tmp-keyframe', 'tmp-video'],
          }),
        ],
      },
    );

    const directorTools = (service as unknown as {
      directorTools: (runtimeType: 'responses', supportsVision: boolean) => Array<{ name: string; description: string }>;
    }).directorTools('responses', false);
    expect(directorTools.find((tool) => tool.name === 'canvas_group')?.description).toContain('config.productionRole');
  });

  it('canonicalizes every connected Agent reference into a readable rich-text node mention', async () => {
    const store = {
      appendSessionEvent: vi.fn().mockResolvedValue(undefined),
      applyOperations: vi.fn().mockResolvedValue({ applied: true, revision: 9, operations: [], idMap: {} }),
    };
    const service = new AgentSessionsService(store as never, {} as never, {} as never, {} as never, {} as never);
    const invokeTool = (service as unknown as {
      handleDirectorTool: (...args: unknown[]) => Promise<unknown>;
    }).handleDirectorTool.bind(service);

    await invokeTool(
      { userId: 'user-1', sessionId: 'session-1', threadId: 'director', lease: 3 },
      'canvas.group',
      {
        requestId: 'character-assets',
        group: { id: 'tmp-group', name: '一致性资产', position: { x: 0, y: 0 } },
        nodes: [
          {
            id: 'tmp-character', type: 'generate.image', name: '白白｜人物三视图', position: { x: 20, y: 40 },
            config: {
              prompt: '参考 n-asset-baibai 生成人物正面、侧面和背面三视图', size: '3:2', resolution: '2k',
              content: {
                html: '<span data-node-id="n-asset-baibai">@白白.png</span>',
                template: '参考 n-asset-baibai 生成人物正面、侧面和背面三视图',
                mentions: ['n-asset-baibai'],
              },
            },
          },
          {
            id: 'tmp-costume', type: 'generate.image', name: '白白｜最终穿装三视图', position: { x: 320, y: 40 },
            config: { prompt: '保持人物身份，生成最终服装三视图', size: '3:2', resolution: '2k' },
          },
        ],
        connections: [
          { source: 'n-asset-baibai', target: 'tmp-character', referenceRole: 'subject' },
          { source: 'tmp-character', target: 'tmp-costume', referenceRole: 'subject' },
        ],
      },
      { threadId: 'director', turnId: 'turn-1', callId: 'group-mentions' },
      { finishRequested: false, warnings: [], focusMode: false, focusNodeIds: new Set<string>() },
    );

    const batch = store.applyOperations.mock.calls[0]?.[1] as { operations: Array<{ type: string; node?: { id: string; config: Record<string, unknown> } }> };
    const character = batch.operations.find((item) => item.type === 'node.add' && item.node?.id === 'tmp-character')?.node;
    const costume = batch.operations.find((item) => item.type === 'node.add' && item.node?.id === 'tmp-costume')?.node;
    expect(character?.config).toMatchObject({
      prompt: '参考 {{node:n-asset-baibai}} 生成人物正面、侧面和背面三视图',
      content: {
        template: '参考 {{node:n-asset-baibai}} 生成人物正面、侧面和背面三视图',
        mentions: ['n-asset-baibai'],
      },
    });
    expect(String((character?.config.content as { html?: string })?.html)).toContain('data-type="mention" data-id="n-asset-baibai"');
    expect(String((character?.config.content as { html?: string })?.html)).not.toContain('data-node-id');
    expect(costume?.config).toMatchObject({
      prompt: expect.stringContaining('{{node:tmp-character}}'),
      content: expect.objectContaining({ mentions: ['tmp-character'] }),
    });
  });

  it('asks the Agent to rewrite an all-English media prompt in readable Chinese', async () => {
    const store = { appendSessionEvent: vi.fn().mockResolvedValue(undefined), applyOperations: vi.fn() };
    const service = new AgentSessionsService(store as never, {} as never, {} as never, {} as never, {} as never);
    const invokeTool = (service as unknown as {
      handleDirectorTool: (...args: unknown[]) => Promise<unknown>;
    }).handleDirectorTool.bind(service);

    await expect(invokeTool(
      { userId: 'user-1', sessionId: 'session-1', threadId: 'director', lease: 3 },
      'canvas.create',
      {
        requestId: 'english-character-sheet',
        nodes: [{
          id: 'tmp-character', type: 'generate.image', name: '人物三视图', position: { x: 0, y: 0 },
          config: { prompt: 'Create a clean production character turnaround with front side and back views.', size: '3:2', resolution: '2k' },
        }],
      },
      { threadId: 'director', turnId: 'turn-1', callId: 'english-prompt' },
      { finishRequested: false, warnings: [], focusMode: false, focusNodeIds: new Set<string>() },
    )).rejects.toMatchObject({ code: 'AGENT_PROMPT_LANGUAGE_REQUIRED' });

    const failed = store.appendSessionEvent.mock.calls.find((call) => call[3] === 'tool.failed')?.[4] as { message: string };
    expect(failed.message).toContain('默认使用中文');
    expect(store.applyOperations).not.toHaveBeenCalled();
  });

  it('allows the required English H3 structure with an explicit AutoDL model', async () => {
    const store = {
      appendSessionEvent: vi.fn().mockResolvedValue(undefined),
      applyOperations: vi.fn().mockResolvedValue({ applied: true, revision: 2, operations: [], idMap: {} }),
    };
    const service = new AgentSessionsService(store as never, {} as never, {} as never, {} as never, {} as never);
    const invokeTool = (service as unknown as {
      handleDirectorTool: (...args: unknown[]) => Promise<unknown>;
    }).handleDirectorTool.bind(service);
    const prompt = [
      'subject_definitions:',
      'N/A.',
      'summary:',
      'A woman studies an intact photograph beside a rainy window.',
      'retention_analysis:',
      'Retain identity, room layout, and the intact-photo state.',
      'detailed_description:',
      'At 0.0s, she is already still. 0.0-9.5s: she lowers the photograph. 9.5-10.0s: hold.',
      'overall_soundscape:',
      'Low rain and room tone.',
      'non_diegetic_music:',
      'N/A.',
    ].join('\n');

    await expect(invokeTool(
      { userId: 'user-1', sessionId: 'session-1', threadId: 'director', lease: 3 },
      'canvas.create',
      {
        requestId: 'english-h3-video',
        nodes: [{
          id: 'tmp-video', type: 'generate.video', name: '镜头01视频', position: { x: 0, y: 0 },
          productionContext: {
            locationId: 'loc-apartment', characterIds: ['heroine'],
            firstFrameBlocking: '女主已静止站在雨窗旁，手持完整照片。',
            timing: '0.0–9.5 秒放下照片并转向雨窗；9.5–10.0 秒保持终态。',
            action: '女主放低照片并转向雨窗。', camera: '单一缓慢前推。',
          },
          config: {
            prompt,
            provider: 'autodl',
            autoDlModel: 'minimax_h3_lightx2v_v5',
            aspectRatio: '16:9',
            resolution: '1080p',
            durationSeconds: 10,
            productionRole: 'shot.video',
            promptOptimization: { targetModel: 'minimax-h3' },
          },
        }],
      },
      { threadId: 'director', turnId: 'turn-1', callId: 'english-h3' },
      {
        finishRequested: false, warnings: [], focusMode: false, focusNodeIds: new Set<string>(),
        workflowKind: 'music-video', completedAssetReviewSubagentIds: new Set(['asset-reviewer']),
      },
    )).resolves.toMatchObject({ applied: true, revision: 2 });

    expect(store.applyOperations).toHaveBeenCalledOnce();
  });

  it('reports misplaced story-generation fields before attempting a canvas.group write', async () => {
    const store = { appendSessionEvent: vi.fn().mockResolvedValue(undefined), applyOperations: vi.fn() };
    const service = new AgentSessionsService(store as never, {} as never, {} as never, {} as never, {} as never);
    const invokeTool = (service as unknown as {
      handleDirectorTool: (...args: unknown[]) => Promise<unknown>;
    }).handleDirectorTool.bind(service);

    await expect(invokeTool(
      { userId: 'user-1', sessionId: 'session-1', threadId: 'director', lease: 3 },
      'canvas.group',
      {
        requestId: 'misplaced-fields',
        group: { id: 'tmp-group', name: '一致性资产', position: { x: 0, y: 0 } },
        nodes: [{
          id: 'tmp-character', type: 'generate.image', name: '人物三视图', position: { x: 20, y: 40 },
          productionRole: 'character.turnaround', continuityKey: 'character:hero',
          config: { prompt: '人物三视图', size: '3:2', resolution: '2k' },
        }, {
          id: 'tmp-video', type: 'generate.video', name: '镜头视频', position: { x: 420, y: 40 },
          config: { prompt: '镜头推进', productionRole: 'shot.video', duration: 12, aspectRatio: '9:16', resolution: '1080p' },
        }],
        connections: [],
      },
      { threadId: 'director', turnId: 'turn-1', callId: 'group-misplaced' },
      { finishRequested: false, warnings: [], focusMode: false, focusNodeIds: new Set<string>(), workflowKind: 'story-video' },
    )).rejects.toMatchObject({ code: 'AGENT_TOOL_INPUT_INVALID', message: expect.stringContaining('config.productionRole') });

    expect(store.applyOperations).not.toHaveBeenCalled();
    const failed = store.appendSessionEvent.mock.calls.find((call) => call[3] === 'tool.failed')?.[4] as { message: string };
    expect(failed.message).toContain('config.durationSeconds');
  });

  it('exposes image inspection only when the selected Agent brain was confirmed vision-capable', () => {
    const service = new AgentSessionsService({} as never, {} as never, {} as never, {} as never, {} as never);
    const directorTools = (service as unknown as {
      directorTools: (runtimeType: 'responses', supportsVision: boolean) => Array<{ type: string; name: string; inputSchema: unknown }>;
    }).directorTools.bind(service);

    expect(directorTools('responses', false).map((tool) => tool.name)).not.toContain('canvas_image');
    expect(directorTools('responses', true).map((tool) => tool.name)).toContain('canvas_image');
    expect(directorTools('responses', false).every((tool) => (
      tool.inputSchema !== null
      && typeof tool.inputSchema === 'object'
      && !Array.isArray(tool.inputSchema)
      && (tool.inputSchema as { type?: unknown }).type === 'object'
    ))).toBe(true);
  });

  it('records the successful library inspection view without leaking image content or marking it invalid', async () => {
    const store = { appendSessionEvent: vi.fn().mockResolvedValue(undefined) };
    const prisma = { asset: { findFirst: vi.fn().mockResolvedValue({ id: 'original', kind: 'IMAGE', mimeType: 'image/png', metadata: null }) } };
    const assets = { createProviderReference: vi.fn().mockResolvedValue('data:image/png;base64,PRIVATE_IMAGE') };
    const service = new AgentSessionsService(store as never, {} as never, {} as never, {} as never, prisma as never, assets as never);
    const internal = service as unknown as { handleDirectorTool: (...args: unknown[]) => Promise<unknown> };
    const binding = { userId: 'owner', sessionId: 'session', threadId: 'director', lease: 1 };
    const control = { warnings: [], focusMode: false, focusNodeIds: new Set(), visionEnabled: true, discoveredAssetIds: new Set<string>() };
    const image = await internal.handleDirectorTool(binding, 'assets.inspect', { assetId: 'original', view: 'image' }, { threadId: 'director', callId: 'image' }, control);
    expect(image).toMatchObject({ __codexDynamicToolContent: true, contentItems: expect.arrayContaining([{ type: 'inputImage', imageUrl: 'data:image/png;base64,PRIVATE_IMAGE' }]) });
    await internal.handleDirectorTool(binding, 'assets.inspect', { assetId: 'original' }, { threadId: 'director', callId: 'facts' }, control);
    const events = store.appendSessionEvent.mock.calls.filter(call => call[3] === 'tool.completed').map(call => call[4]);
    expect(events).toEqual([
      expect.objectContaining({ callId: 'image', result: { action: 'inspect', assetId: 'original', view: 'image' } }),
      expect.objectContaining({ callId: 'facts', result: { action: 'inspect', assetId: 'original', view: 'facts' } }),
    ]);
    expect(JSON.stringify(store.appendSessionEvent.mock.calls)).not.toContain('PRIVATE_IMAGE');
  });

  it('returns an owned image to the Agent and saves recognition on the library asset', async () => {
    const imageNode = {
      id: 'image-node', type: 'generate.image' as const, name: '人物锚点', position: { x: 0, y: 0 },
      config: { prompt: '红衣少年三视图', size: '1:1' as const, resolution: '1k' as const, imageAssetIds: [] },
      resultSnapshot: {
        output: { kind: 'assets', assetIds: ['asset-output'] }, capturedAt: '2026-08-31T00:00:00.000Z',
        artifacts: [{ assetId: 'asset-output', kind: 'IMAGE' as const, name: '人物.png', mimeType: 'image/png', textContent: null, jsonContent: null, createdAt: '2026-08-31T00:00:00.000Z' }],
      },
    };
    const store = {
      appendSessionEvent: vi.fn().mockResolvedValue(undefined),
      inspectCanvas: vi.fn().mockResolvedValue({ revision: 8, graph: { nodes: [imageNode], edges: [], groups: [], viewport: { x: 0, y: 0, zoom: 1 } } }),
      applyOperations: vi.fn().mockImplementation((_binding, batch) => Promise.resolve({
        applied: true, revision: 9, operations: batch.operations, idMap: {},
      })),
    };
    const prisma = { asset: { findFirst: vi.fn().mockResolvedValue({ id: 'asset-output', kind: 'IMAGE', mimeType: 'image/png' }) } };
    const assets = {
      createProviderReference: vi.fn().mockResolvedValue('data:image/png;base64,AAAA'),
      saveImageAnalysis: vi.fn().mockResolvedValue({ id: 'asset-output' }),
    };
    const service = new AgentSessionsService(store as never, {} as never, {} as never, {} as never, prisma as never, assets as never);
    const invokeTool = (service as unknown as {
      handleDirectorTool: (...args: unknown[]) => Promise<unknown>;
    }).handleDirectorTool.bind(service);
    const binding = { userId: 'user-1', sessionId: 'session-1', threadId: 'director', lease: 3 };
    const control = { finishRequested: false, warnings: [], focusMode: false, focusNodeIds: new Set<string>(), visionEnabled: true };

    await expect(invokeTool(
      binding,
      'canvas.image',
      { action: 'inspect', nodeId: 'image-node' },
      { threadId: 'director', turnId: 'turn-1', callId: 'inspect-image' },
      control,
    )).resolves.toEqual({
      __codexDynamicToolContent: true,
      contentItems: [
        { type: 'inputText', text: '{"nodeId":"image-node","assetId":"asset-output","name":"人物.png","mimeType":"image/png"}' },
        { type: 'inputImage', imageUrl: 'data:image/png;base64,AAAA' },
      ],
    });

    await expect(invokeTool(
      binding,
      'canvas.image',
      { action: 'save', requestId: 'save-image-analysis', nodeId: 'image-node', assetId: 'asset-output', text: '黑发年轻男性，红色短袖，正侧背三视图。' },
      { threadId: 'director', turnId: 'turn-1', callId: 'save-image' },
      control,
    )).resolves.toEqual({ action: 'save', storage: 'asset', nodeId: 'image-node', assetId: 'asset-output' });

    expect(assets.saveImageAnalysis).toHaveBeenCalledWith('user-1', 'asset-output', '黑发年轻男性，红色短袖，正侧背三视图。');
    expect(store.applyOperations).not.toHaveBeenCalled();
    expect(store.appendSessionEvent).toHaveBeenCalledWith(
      'user-1', 'session-1', 3, 'tool.completed',
      expect.objectContaining({ name: 'canvas.image', result: expect.objectContaining({ action: 'save', storage: 'asset', assetId: 'asset-output' }) }),
    );
  });

  it('reads generated candidates from the same canvas and node before a browser result snapshot exists', async () => {
    const node = { id: 'image-node', type: 'generate.image', name: '共享场景', config: { prompt: '场景' } };
    const store = { inspectCanvas: vi.fn().mockResolvedValue({ canvasId: 'canvas-current', graph: { nodes: [node] } }) };
    const prisma = { asset: {
      findMany: vi.fn().mockResolvedValue([{ id: 'new-candidate' }, { id: 'old-candidate' }]),
      findFirst: vi.fn().mockResolvedValue({ id: 'new-candidate', originalName: '场景.png', mimeType: 'image/png' }),
    } };
    const assets = { createProviderReference: vi.fn().mockResolvedValue('data:image/png;base64,AAAA'), saveImageAnalysis: vi.fn() };
    const service = new AgentSessionsService(store as never, {} as never, {} as never, {} as never, prisma as never, assets as never);
    const invoke = (service as unknown as { handleCanvasImage: (...args: unknown[]) => Promise<unknown> }).handleCanvasImage.bind(service);
    const binding = { userId: 'owner', sessionId: 'session' };
    await invoke(binding, { action: 'inspect', nodeId: 'image-node' });
    expect(prisma.asset.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: {
      userId: 'owner', kind: 'IMAGE', status: 'READY', deletedAt: null,
      sourceNodeRun: { nodeId: 'image-node', run: { canvasId: 'canvas-current', userId: 'owner' } },
    } }));
    expect(assets.createProviderReference).toHaveBeenLastCalledWith('owner', 'new-candidate');
    await invoke(binding, { action: 'inspect', nodeId: 'image-node', assetId: 'old-candidate' });
    expect(assets.createProviderReference).toHaveBeenLastCalledWith('owner', 'old-candidate');
    await expect(invoke(binding, { action: 'inspect', nodeId: 'image-node', assetId: 'unrelated-candidate' })).rejects.toThrow('该生图节点还没有可识别的图片结果');
    await expect(invoke(binding, { action: 'save', nodeId: 'image-node', assetId: 'unrelated-candidate', text: '描述' })).rejects.toThrow();
    expect(assets.saveImageAnalysis).not.toHaveBeenCalled();
  });

  it('falls back to the reference node when an image has no library asset record', async () => {
    const referenceNode = {
      id: 'reference-node', type: 'asset.reference' as const, name: '外部参考图', position: { x: 0, y: 0 },
      config: { assetIds: ['external-image'] },
    };
    const store = {
      appendSessionEvent: vi.fn().mockResolvedValue(undefined),
      inspectCanvas: vi.fn().mockResolvedValue({ revision: 8, graph: { nodes: [referenceNode], edges: [], groups: [], viewport: { x: 0, y: 0, zoom: 1 } } }),
      applyOperations: vi.fn().mockImplementation((_binding, batch) => Promise.resolve({ applied: true, revision: 9, operations: batch.operations, idMap: {} })),
    };
    const prisma = { asset: { findFirst: vi.fn().mockResolvedValue(null) } };
    const service = new AgentSessionsService(store as never, {} as never, {} as never, {} as never, prisma as never, {} as never);
    const invokeTool = (service as unknown as {
      handleDirectorTool: (...args: unknown[]) => Promise<unknown>;
    }).handleDirectorTool.bind(service);

    await expect(invokeTool(
      { userId: 'user-1', sessionId: 'session-1', threadId: 'director', lease: 3 },
      'canvas.image',
      { action: 'save', requestId: 'save-external-analysis', nodeId: 'reference-node', assetId: 'external-image', text: '一间冷色调的办公室。' },
      { threadId: 'director', turnId: 'turn-1', callId: 'save-external' },
      { finishRequested: false, warnings: [], focusMode: false, focusNodeIds: new Set<string>(), visionEnabled: true },
    )).resolves.toMatchObject({ action: 'save', storage: 'node', nodeId: 'reference-node', assetId: 'external-image', revision: 9 });

    expect(store.applyOperations).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 'session-1' }),
      expect.objectContaining({ operations: [expect.objectContaining({ type: 'node.update', node: expect.objectContaining({ config: expect.objectContaining({ imageAnalysis: { assetId: 'external-image', text: '一间冷色调的办公室。' } }) }) })] }),
    );
  });

  it('reuses stored asset recognition instead of loading the image tokens again', async () => {
    const referenceNode = {
      id: 'reference-node', type: 'asset.reference' as const, name: '人物参考', position: { x: 0, y: 0 },
      config: { assetIds: ['asset-output'] },
    };
    const store = {
      appendSessionEvent: vi.fn().mockResolvedValue(undefined),
      inspectCanvas: vi.fn().mockResolvedValue({ revision: 8, graph: { nodes: [referenceNode], edges: [], groups: [], viewport: { x: 0, y: 0, zoom: 1 } } }),
    };
    const prisma = { asset: { findFirst: vi.fn().mockResolvedValue({
      id: 'asset-output', kind: 'IMAGE', originalName: '人物.png', mimeType: 'image/png',
      metadata: { imageAnalysis: { text: '黑发青年，暗红色 T 恤。', updatedAt: '2026-08-31T00:00:00.000Z' } },
    }) } };
    const assets = { createProviderReference: vi.fn() };
    const service = new AgentSessionsService(store as never, {} as never, {} as never, {} as never, prisma as never, assets as never);
    const invokeTool = (service as unknown as {
      handleDirectorTool: (...args: unknown[]) => Promise<unknown>;
    }).handleDirectorTool.bind(service);

    await expect(invokeTool(
      { userId: 'user-1', sessionId: 'session-1', threadId: 'director', lease: 3 },
      'canvas.image',
      { action: 'inspect', nodeId: 'reference-node' },
      { threadId: 'director', turnId: 'turn-1', callId: 'inspect-existing' },
      { finishRequested: false, warnings: [], focusMode: false, focusNodeIds: new Set<string>(), visionEnabled: true },
    )).resolves.toMatchObject({ action: 'inspect', assetId: 'asset-output', reused: true, imageAnalysis: { text: '黑发青年，暗红色 T 恤。' } });

    expect(assets.createProviderReference).not.toHaveBeenCalled();
  });

  it('requires the Agent to explicitly choose image and video output formats', async () => {
    const store = { appendSessionEvent: vi.fn().mockResolvedValue(undefined), applyOperations: vi.fn() };
    const service = new AgentSessionsService(store as never, {} as never, {} as never, {} as never, {} as never);
    const invokeTool = (service as unknown as {
      handleDirectorTool: (...args: unknown[]) => Promise<unknown>;
    }).handleDirectorTool.bind(service);

    await expect(invokeTool(
      { userId: 'user-1', sessionId: 'session-1', threadId: 'director', lease: 3 },
      'canvas.create',
      {
        requestId: 'implicit-image-format',
        nodes: [{
          id: 'tmp-image', type: 'generate.image', name: '人物三视图', position: { x: 0, y: 0 },
          config: { prompt: '人物正侧背三视图', productionRole: 'character.turnaround', continuityKey: 'character:bai' },
        }],
      },
      { threadId: 'director', turnId: 'turn-1', callId: 'create-image' },
      { finishRequested: false, warnings: [], focusMode: false, focusNodeIds: new Set<string>() },
    )).rejects.toMatchObject({ code: 'AGENT_GENERATION_FORMAT_REQUIRED' });

    await expect(invokeTool(
      { userId: 'user-1', sessionId: 'session-1', threadId: 'director', lease: 3 },
      'canvas.create',
      {
        requestId: 'implicit-video-format',
        nodes: [{
          id: 'tmp-video', type: 'generate.video', name: '镜头01', position: { x: 0, y: 0 },
          config: { prompt: '镜头推进', productionRole: 'shot.video' },
        }],
      },
      { threadId: 'director', turnId: 'turn-1', callId: 'create-video' },
      { finishRequested: false, warnings: [], focusMode: false, focusNodeIds: new Set<string>() },
    )).rejects.toMatchObject({ code: 'AGENT_GENERATION_FORMAT_REQUIRED' });

    expect(store.applyOperations).not.toHaveBeenCalled();
    const formatErrors = store.appendSessionEvent.mock.calls
      .filter((call) => call[3] === 'tool.failed')
      .map((call) => (call[4] as { message: string }).message)
      .join('\n');
    expect(formatErrors).toContain('画幅');
    expect(formatErrors).toContain('Provider');
  });

  it('rejects a second short-drama text stage before it is written to the canvas', async () => {
    const store = { appendSessionEvent: vi.fn().mockResolvedValue(undefined), applyOperations: vi.fn() };
    const service = new AgentSessionsService(store as never, {} as never, {} as never, {} as never, {} as never);
    const invokeTool = (service as unknown as {
      handleDirectorTool: (...args: unknown[]) => Promise<unknown>;
    }).handleDirectorTool.bind(service);

    await expect(invokeTool(
      { userId: 'user-1', sessionId: 'session-1', threadId: 'director', lease: 3 },
      'canvas.create',
      {
        requestId: 'create-static-prompt-stage',
        nodes: [{ id: 'tmp-static', type: 'input.text', name: '静态画面提示词', position: { x: 300, y: 0 }, config: { text: '六个镜头的静态描述' } }],
      },
      { threadId: 'director', turnId: 'turn-1', callId: 'create-2' },
      {
        finishRequested: false,
        warnings: [],
        focusMode: false,
        focusNodeIds: new Set<string>(),
        workflowKind: 'story-video',
        createdNodeIds: new Set(['overview']),
        createdNodeTypes: new Map([['overview', 'input.text']]),
        referenceAssetNodeIds: new Set<string>(),
      },
    )).rejects.toMatchObject({ code: 'AGENT_VIDEO_WORKFLOW_STRUCTURE' });

    expect(store.applyOperations).not.toHaveBeenCalled();
    const failed = store.appendSessionEvent.mock.calls.find((call) => call[3] === 'tool.failed')?.[4] as { message: string };
    expect(failed.message).toContain('只保留一个');
    expect(failed.message).toContain('generate.image');
  });

  it('requires an MV asset review and writes at most one shot per create call', () => {
    const service = new AgentSessionsService({} as never, {} as never, {} as never, {} as never, {} as never);
    const assertCreateMatchesWorkflow = (service as unknown as {
      assertCreateMatchesWorkflow: (batch: unknown, control: unknown) => void;
    }).assertCreateMatchesWorkflow.bind(service);
    const keyframe = (id: string) => ({
      id,
      type: 'generate.image' as const,
      name: `${id}关键帧`,
      position: { x: 0, y: 0 },
      productionContext: {
        locationId: 'loc-rooftop',
        characterIds: ['hero'],
        firstFrameBlocking: '中景平视，主角静止站在天台控制箱左侧，右手悬停在卡槽前。',
      },
      config: {
        prompt: '本镜构图：中景平视，主角站在控制箱左侧。',
        size: '16:9' as const,
        resolution: '2k' as const,
        imageAssetIds: [],
        productionRole: 'shot.keyframe' as const,
        continuityKeys: ['costume:hero', 'scene:rooftop', 'prop:control-box'],
      },
    });
    const video = {
      id: 'video-1',
      type: 'generate.video' as const,
      name: '镜头01视频',
      position: { x: 320, y: 0 },
      productionContext: {
        locationId: 'loc-rooftop',
        characterIds: ['hero'],
        firstFrameBlocking: '主角静止站在控制箱左侧，右手悬停在卡槽前。',
        timing: '0.0–5.5 秒插卡并等待指示灯变绿；5.5–6.0 秒保持终态。',
        action: '主角把卡片插入控制箱，指示灯由红转绿。',
        camera: '固定中景。',
      },
      config: {
        prompt: 'subject_definitions:\n{{node:shot-1}} <Picture 1> is the composition reference.\n\nsummary:\nInsert the card.\n\nretention_analysis:\nKeep the prop stable.\n\ndetailed_description:\nOne continuous action ending in a stable hold.\n\noverall_soundscape:\nWind.\n\nnon_diegetic_music:\nN/A.',
        provider: 'autodl' as const,
        autoDlModel: 'minimax_h3_lightx2v_v5' as const,
        aspectRatio: '16:9' as const,
        resolution: '768p' as const,
        durationSeconds: 6,
        productionRole: 'shot.video' as const,
      },
    };
    const oneShotBatch = {
      requestId: 'shot-1',
      operations: [
        { type: 'node.add', node: keyframe('shot-1') },
        { type: 'node.add', node: video },
      ],
    };
    const control = {
      workflowKind: 'music-video',
      createdNodeTypes: new Map(),
      completedAssetReviewSubagentIds: new Set<string>(),
    };

    expect(() => assertCreateMatchesWorkflow(oneShotBatch, control)).toThrowError(expect.objectContaining({
      code: 'AGENT_VIDEO_ASSET_REVIEW_REQUIRED',
    }));

    control.completedAssetReviewSubagentIds.add('asset-auditor');
    expect(() => assertCreateMatchesWorkflow(oneShotBatch, control)).not.toThrow();

    const twoShotBatch = {
      requestId: 'shots-2-3',
      operations: [
        { type: 'node.add', node: keyframe('shot-2') },
        { type: 'node.add', node: keyframe('shot-3') },
      ],
    };
    expect(() => assertCreateMatchesWorkflow(twoShotBatch, control)).toThrowError(expect.objectContaining({
      code: 'AGENT_VIDEO_SHOT_BATCH_TOO_LARGE',
    }));
  });

  it('requires explicit location and cast context for character-based MV shots', () => {
    const service = new AgentSessionsService({} as never, {} as never, {} as never, {} as never, {} as never);
    const assertCreateMatchesWorkflow = (service as unknown as {
      assertCreateMatchesWorkflow: (batch: unknown, control: unknown) => void;
    }).assertCreateMatchesWorkflow.bind(service);
    const batch = {
      requestId: 'shot-without-context',
      operations: [{
        type: 'node.add',
        node: {
          id: 'shot-1', type: 'generate.image', name: '镜头01关键帧', position: { x: 0, y: 0 },
          config: {
            prompt: '本镜构图：主角站在雨巷中景左侧。', size: '16:9', resolution: '2k', imageAssetIds: [],
            productionRole: 'shot.keyframe', continuityKeys: ['costume:hero', 'scene:alley'],
          },
        },
      }],
    };

    expect(() => assertCreateMatchesWorkflow(batch, {
      workflowKind: 'music-video',
      createdNodeTypes: new Map(),
      completedAssetReviewSubagentIds: new Set(['asset-auditor']),
    })).toThrowError(expect.objectContaining({ code: 'AGENT_VIDEO_SHOT_CONTEXT_REQUIRED' }));
  });

  it('rejects short-drama media creation without locked visual and camera baselines', async () => {
    const store = { appendSessionEvent: vi.fn().mockResolvedValue(undefined), applyOperations: vi.fn() };
    const service = new AgentSessionsService(store as never, {} as never, {} as never, {} as never, {} as never);
    const invokeTool = (service as unknown as {
      handleDirectorTool: (...args: unknown[]) => Promise<unknown>;
    }).handleDirectorTool.bind(service);

    await expect(invokeTool(
      { userId: 'user-1', sessionId: 'session-1', threadId: 'director', lease: 3 },
      'canvas.create',
      {
        requestId: 'create-unlocked-shot',
        nodes: [{
          id: 'tmp-shot', type: 'generate.image', name: '镜头01关键帧', position: { x: 0, y: 0 },
          config: {
            prompt: '白白在客厅查看快递', size: '9:16', resolution: '2k', imageAssetIds: [],
            productionRole: 'shot.keyframe', continuityKeys: ['character:bai', 'scene:living-room'],
          },
        }],
      },
      { threadId: 'director', turnId: 'turn-1', callId: 'create-unlocked-shot' },
      {
        finishRequested: false,
        warnings: [],
        focusMode: false,
        focusNodeIds: new Set<string>(),
        workflowKind: 'story-video',
        storyApprovalRequired: false,
        storyApproved: true,
        createdNodeIds: new Set<string>(),
        createdNodeTypes: new Map(),
        referenceAssetNodeIds: new Set<string>(),
      },
    )).rejects.toMatchObject({ code: 'AGENT_VIDEO_WORKFLOW_STYLE_REQUIRED' });

    expect(store.applyOperations).not.toHaveBeenCalled();
  });

  it('rejects MiniMax H3-only syntax in an image-generation prompt', async () => {
    const store = { appendSessionEvent: vi.fn().mockResolvedValue(undefined), applyOperations: vi.fn() };
    const service = new AgentSessionsService(store as never, {} as never, {} as never, {} as never, {} as never);
    const invokeTool = (service as unknown as {
      handleDirectorTool: (...args: unknown[]) => Promise<unknown>;
    }).handleDirectorTool.bind(service);

    await expect(invokeTool(
      { userId: 'user-1', sessionId: 'session-1', threadId: 'director', lease: 3 },
      'canvas.create',
      {
        requestId: 'h3-image-prompt',
        nodes: [{
          id: 'tmp-image', type: 'generate.image', name: '人物锚点', position: { x: 0, y: 0 },
          config: {
            prompt: 'subject_definitions:\n<Subject 1> 是人物，derived from <Picture 1>。\n生成中文人物三视图。',
            size: '3:2', resolution: '2k',
          },
        }],
      },
      { threadId: 'director', turnId: 'turn-1', callId: 'h3-image' },
      { finishRequested: false, warnings: [], focusMode: false, focusNodeIds: new Set<string>() },
    )).rejects.toMatchObject({ code: 'AGENT_IMAGE_PROMPT_MODEL_MISMATCH' });

    expect(store.applyOperations).not.toHaveBeenCalled();
  });

  it('requires shot-local blocking and camera variables without duplicating inherited baselines', () => {
    const service = new AgentSessionsService({} as never, {} as never, {} as never, {} as never, {} as never);
    const workflowCorrections = (service as unknown as {
      workflowCorrections: (graph: CanvasGraph, control: unknown) => string[];
    }).workflowCorrections.bind(service);
    const graph: CanvasGraph = {
      nodes: [
        { id: 'overview', type: 'input.text', name: '剧本概览', position: { x: 0, y: 0 }, config: { text: `白白在客厅发现可疑快递。\n${visualStyleLine}\n${cameraLanguageLine}` } },
        {
          id: 'shot', type: 'generate.image', name: '镜头01关键帧', groupId: 'shot-1', position: { x: 20, y: 50 },
          config: { prompt: `视觉风格基线：电影 CG 短剧；光滑数字材质，冷色体积光；禁用真人实拍、卡通与动漫画风\n${cameraLanguageLine}\n白白在客厅查看快递`, size: '9:16', resolution: '2k', imageAssetIds: [], productionRole: 'shot.keyframe', continuityKeys: ['character:bai', 'scene:living-room'] },
        },
        {
          id: 'video', type: 'generate.video', name: '镜头01视频', groupId: 'shot-1', position: { x: 300, y: 50 },
          config: { prompt: `${visualStyleLine}\n镜头语言基线：9:16 竖屏；自由环绕并频繁变焦，允许跨越轴线与改变人物屏幕方向\n白白弯腰检查快递`, provider: 'libtv', libtvModel: 'seedance-2.5', aspectRatio: '9:16', resolution: '1080p', durationSeconds: 5, productionRole: 'shot.video' },
        },
      ],
      edges: [{ id: 'shot-video', source: 'shot', target: 'video', referenceRole: 'first-frame' }],
      groups: [{ id: 'shot-1', name: '镜头 01', position: { x: 0, y: 0 }, width: 620, height: 420 }],
      viewport: { x: 0, y: 0, zoom: 1 },
    };

    const corrections = workflowCorrections(graph, {
      workflowKind: 'story-video',
      focusMode: false,
      focusNodeIds: new Set<string>(),
      createdNodeIds: new Set<string>(),
      referenceAssetNodeIds: new Set<string>(),
    });

    expect(corrections.join('\n')).not.toContain('视觉风格基线');
    expect(corrections.join('\n')).not.toContain('镜头语言基线');
    expect(corrections.join('\n')).toContain('首帧调度');
    expect(corrections.join('\n')).toContain('机位');
  });

  it('does not force supported 15-second continuous shots to be split', () => {
    const service = new AgentSessionsService({} as never, {} as never, {} as never, {} as never, {} as never);
    const workflowCorrections = (service as unknown as {
      workflowCorrections: (graph: CanvasGraph, control: unknown) => string[];
    }).workflowCorrections.bind(service);
    const nodes: CanvasGraph['nodes'] = Array.from({ length: 3 }, (_, index) => ({
      id: `video-${index + 1}`,
      type: 'generate.video' as const,
      name: `镜头${index + 1}视频`,
      position: { x: index * 300, y: 0 },
      productionContext: {
        purpose: '', locationId: null, characterIds: [], characterStates: '',
        firstFrameBlocking: '人物已在当前场景就位。',
        timing: '0.0–14.5 秒完成动作；14.5–15.0 秒保持终态。',
        action: '人物完成当前镜头的单一动作。',
        camera: '固定机位。',
        performance: '', dialogue: '', audio: '',
      },
      config: {
        prompt: 'subject_definitions:\n\nsummary:\nOne shot.\n\nretention_analysis:\nPreserve references.\n\ndetailed_description:\nOne continuous action.\n\noverall_soundscape:\nRoom tone.\n\nnon_diegetic_music:\nN/A.',
        provider: 'autodl' as const,
        autoDlModel: 'minimax_h3_lightx2v_v5_15s' as const,
        libtvModel: 'seedance-2.5' as const,
        aspectRatio: '16:9' as const,
        resolution: '768p' as const,
        durationSeconds: 15,
        productionRole: 'shot.video' as const,
      },
    }));
    const corrections = workflowCorrections({
      nodes,
      edges: [],
      groups: [],
      viewport: { x: 0, y: 0, zoom: 1 },
    }, {
      workflowKind: 'story-video',
      focusMode: false,
      focusNodeIds: new Set<string>(),
      createdNodeIds: new Set(nodes.map((node) => node.id)),
      referenceAssetNodeIds: new Set<string>(),
    });

    expect(corrections.join('\n')).not.toContain('不能统一拉满 15 秒');
    expect(corrections.join('\n')).not.toContain('5–6 秒');
  });

  it('allows normal narrative MVs to use 11–15 second shots without declaring the whole film one-take', () => {
    const service = new AgentSessionsService({} as never, {} as never, {} as never, {} as never, {} as never);
    const workflowCorrections = (service as unknown as {
      workflowCorrections: (graph: CanvasGraph, control: unknown) => string[];
    }).workflowCorrections.bind(service);
    const durations = [11, 12, 13, 14, 11, 12];
    const videos: CanvasGraph['nodes'] = durations.map((durationSeconds, index) => ({
      id: `video-${index + 1}`,
      type: 'generate.video' as const,
      name: `镜头${index + 1}视频`,
      position: { x: index * 300, y: 200 },
      productionContext: {
        purpose: '推进剧情。', locationId: 'loc-1', characterIds: [], characterStates: '',
        firstFrameBlocking: '人物已经站定。',
        timing: `0.0–${durationSeconds - 0.5} 秒完成一个动作；${durationSeconds - 0.5}–${durationSeconds}.0 秒保持。`,
        action: '人物做一个克制动作。', camera: '固定机位。', performance: '', dialogue: '', audio: '',
      },
      config: {
        prompt: 'subject_definitions:\n\nsummary:\nOne shot.\n\nretention_analysis:\nKeep identity.\n\ndetailed_description:\nOne continuous shot.\n\noverall_soundscape:\nRoom tone.\n\nnon_diegetic_music:\nN/A.',
        provider: 'autodl' as const, autoDlModel: 'minimax_h3_lightx2v_v5_15s' as const,
        libtvModel: 'seedance-2.5' as const, aspectRatio: '16:9' as const, resolution: '768p' as const,
        durationSeconds, productionRole: 'shot.video' as const,
      },
    }));
    const overview: CanvasGraph['nodes'][number] = {
      id: 'overview', type: 'input.text', name: 'MV 概览', position: { x: 0, y: 0 },
      config: { text: '剧情与人物表演交错的 MV，按整首歌连续铺满视频节点。' },
    };

    const corrections = workflowCorrections({
      nodes: [overview, ...videos], edges: [], groups: [], viewport: { x: 0, y: 0, zoom: 1 },
    }, {
      workflowKind: 'music-video',
      focusMode: false,
      focusNodeIds: new Set<string>(),
      createdNodeIds: new Set(['overview', ...videos.map((node) => node.id)]),
      referenceAssetNodeIds: new Set<string>(),
      completedAssetReviewSubagentIds: new Set(['asset-reviewer']),
      completedShotReviewSubagentIds: new Set(['shot-reviewer']),
    });

    expect(corrections.join('\n')).not.toContain('生成片段与编辑镜头不能一比一铺满整首歌');
    expect(corrections.join('\n')).not.toContain('11–15 秒');
  });

  it('requires state 0/1 definitions for a state-changing prop anchor', () => {
    const service = new AgentSessionsService({} as never, {} as never, {} as never, {} as never, {} as never);
    const workflowCorrections = (service as unknown as {
      workflowCorrections: (graph: CanvasGraph, control: unknown) => string[];
    }).workflowCorrections.bind(service);
    const graph: CanvasGraph = {
      nodes: [{
        id: 'prop', type: 'generate.image', name: '天台控制箱', position: { x: 0, y: 0 },
        config: {
          prompt: '固定控制箱结构，人物插入红色卡片后指示灯亮起。', size: '3:2', resolution: '2k', imageAssetIds: [],
          productionRole: 'prop.turnaround', continuityKey: 'prop:control-box',
        },
      }],
      edges: [],
      groups: [],
      viewport: { x: 0, y: 0, zoom: 1 },
    };

    const corrections = workflowCorrections(graph, {
      workflowKind: 'music-video',
      createdNodeIds: new Set(['prop']),
      completedAssetReviewSubagentIds: new Set(['asset-auditor']),
      completedShotReviewSubagentIds: new Set(['h3-reviewer']),
    });

    expect(corrections.join('\n')).toContain('状态 0、状态 1');
  });

  it('requires a second MV reviewer and moves unbound master music to post-production', () => {
    const service = new AgentSessionsService({} as never, {} as never, {} as never, {} as never, {} as never);
    const workflowCorrections = (service as unknown as {
      workflowCorrections: (graph: CanvasGraph, control: unknown) => string[];
    }).workflowCorrections.bind(service);
    const graph = {
      nodes: [{
        id: 'video', type: 'generate.video', name: '镜头01视频', position: { x: 0, y: 0 },
        productionContext: {
          purpose: '', locationId: 'loc-1', characterIds: [], characterStates: '',
          firstFrameBlocking: '人物静止站在控制箱前。', timing: '0.0–5.5 秒插卡；5.5–6.0 秒保持终态。',
          action: '插入卡片。', camera: '固定机位。', performance: '', dialogue: '', audio: '',
        },
        config: {
          prompt: 'subject_definitions:\n\nsummary:\nInsert the card.\n\nretention_analysis:\nKeep structure.\n\ndetailed_description:\nHold the final state.\n\noverall_soundscape:\nWind.\n\nnon_diegetic_music:\nContinue the exact user-specified original track.',
          provider: 'autodl', autoDlModel: 'minimax_h3_lightx2v_v5', libtvModel: 'seedance-2.5',
          aspectRatio: '16:9', resolution: '768p', durationSeconds: 6, productionRole: 'shot.video',
          promptOptimization: { targetModel: 'minimax-h3' },
        },
      }],
      edges: [], groups: [], viewport: { x: 0, y: 0, zoom: 1 },
    } as CanvasGraph;

    const corrections = workflowCorrections(graph, {
      workflowKind: 'music-video',
      createdNodeIds: new Set(['video']),
      completedAssetReviewSubagentIds: new Set(['shared-reviewer']),
      completedShotReviewSubagentIds: new Set(['shared-reviewer']),
    });

    expect(corrections.join('\n')).toContain('另一个只读子 Agent');
    expect(corrections.join('\n')).toContain('母版歌曲后期回铺');
  });

  it.each(['first-frame', 'last-frame', 'keyframe'] as const)('allows explicit %s picture roles on scene anchors without requiring a Subject', referenceRole => {
    const service = new AgentSessionsService({} as never, {} as never, {} as never, {} as never, {} as never);
    const workflowCorrections = (service as unknown as {
      workflowCorrections: (graph: CanvasGraph, control: unknown) => string[];
    }).workflowCorrections.bind(service);
    const prompt = 'subject_definitions:\n{{node:shot}} <Picture 1> is the opening frame.\nsummary:\nA continuous shot.\nretention_analysis:\n<Picture 1>: fully_preserved at 0.00 seconds.\ndetailed_description:\n[Shot 1] The actor walks across the room.\noverall_soundscape:\nFootsteps.\nnon_diegetic_music:\nN/A.';
    const graph: CanvasGraph = {
      nodes: [
        { id: 'shot', type: 'generate.image', name: '镜头关键画面', groupId: 'shot-group', position: { x: 20, y: 50 }, config: { prompt: '关键画面', size: '1:1', resolution: '1k', imageAssetIds: [], productionRole: 'scene.anchor', continuityKeys: [] } },
        { id: 'video', type: 'generate.video', name: 'ComfyUI 视频', groupId: 'shot-group', position: { x: 320, y: 50 }, config: { prompt, content: { template: prompt, mentions: ['shot'], html: '<p><span data-type="mention" data-id="shot"></span></p>' }, provider: 'comfyui', libtvModel: 'seedance-2.5', aspectRatio: '16:9', resolution: '480p', durationSeconds: 5, productionRole: 'shot.video', promptOptimization: { targetModel: 'minimax-h3' } } },
      ],
      edges: [{ id: 'shot-video', source: 'shot', target: 'video', referenceRole }],
      groups: [{ id: 'shot-group', name: '镜头', position: { x: 0, y: 0 }, width: 620, height: 420 }],
      viewport: { x: 0, y: 0, zoom: 1 },
    };

    const corrections = workflowCorrections(graph, {
      workflowKind: 'story-video',
      focusMode: false,
      focusNodeIds: new Set<string>(),
      createdNodeIds: new Set<string>(),
      referenceAssetNodeIds: new Set<string>(),
    });

    expect(corrections.join('\n')).not.toContain('referenceRole 应为');
    expect(corrections.join('\n')).not.toContain('derived from');
  });

  it('refuses to finish a short-drama canvas made from analysis text stages instead of production nodes', async () => {
    const graph: CanvasGraph = {
      nodes: [
        { id: 'reference', type: 'asset.reference', name: '白白.png', position: { x: 0, y: 0 }, config: { assetIds: ['asset-1'] } },
        { id: 'analysis', type: 'input.text', name: '故事分析', position: { x: 260, y: 0 }, config: { text: '轻喜剧结构' } },
        { id: 'storyboard', type: 'input.text', name: '剧本与分镜', position: { x: 520, y: 0 }, config: { text: '六个镜头' } },
        { id: 'motion', type: 'input.text', name: '动作镜头提示词', position: { x: 780, y: 0 }, config: { text: '镜头推进' } },
      ],
      edges: [
        { id: 'edge-1', source: 'reference', target: 'analysis' },
        { id: 'edge-2', source: 'analysis', target: 'storyboard' },
        { id: 'edge-3', source: 'storyboard', target: 'motion' },
      ],
      groups: [],
      viewport: { x: 0, y: 0, zoom: 1 },
    };
    const store = {
      appendSessionEvent: vi.fn().mockResolvedValue(undefined),
      inspectCanvas: vi.fn().mockResolvedValue({ revision: 5, graph }),
    };
    const prisma = {
      user: { findUnique: vi.fn().mockResolvedValue({ generationDefaults: { text: null, image: null, video: null } }) },
      skillVersion: { count: vi.fn().mockResolvedValue(0) },
    };
    const service = new AgentSessionsService(store as never, {} as never, {} as never, {} as never, prisma as never);
    const invokeTool = (service as unknown as {
      handleDirectorTool: (...args: unknown[]) => Promise<unknown>;
    }).handleDirectorTool.bind(service);
    const control = {
      finishRequested: false,
      warnings: [],
      focusMode: true,
      focusNodeIds: new Set(['reference', 'analysis', 'storyboard', 'motion']),
      workflowKind: 'story-video',
      createdNodeIds: new Set(['analysis', 'storyboard', 'motion']),
      referenceAssetNodeIds: new Set(['reference']),
    };

    const result = await invokeTool(
      { userId: 'user-1', sessionId: 'session-1', threadId: 'director', lease: 3 },
      'canvas.finish',
      {},
      { threadId: 'director', turnId: 'turn-1', callId: 'finish-1' },
      control,
    ) as { approved: boolean; corrections: string[] };

    expect(result.approved).toBe(false);
    expect(result.corrections.join('\n')).toContain('剧本概览');
    expect(result.corrections.join('\n')).toContain('character.turnaround');
    expect(result.corrections.join('\n')).toContain('generate.video');
    expect(control.finishRequested).toBe(false);
  });

  it('refuses missing consistency anchors but does not require groups', async () => {
    const graph: CanvasGraph = {
      nodes: [
        { id: 'reference', type: 'asset.reference', name: '白白.png', position: { x: 0, y: 240 }, config: { assetIds: ['asset-1'] } },
        { id: 'overview', type: 'input.text', name: '剧本概览', position: { x: 0, y: 0 }, config: { text: '六镜头轻喜剧短片' } },
        { id: 'anchor', type: 'generate.image', name: '镜头01锚点图', position: { x: 300, y: 240 }, config: { prompt: '角色在厨房发现空盘子', size: '9:16', resolution: '1k', imageAssetIds: [] } },
        { id: 'video', type: 'generate.video', name: '镜头01视频', position: { x: 600, y: 240 }, config: { prompt: '镜头缓慢推进，角色低头查看空盘子', provider: 'libtv', libtvModel: 'seedance-2.5', aspectRatio: '9:16', resolution: '480p', durationSeconds: 5 } },
      ],
      edges: [
        { id: 'edge-reference-anchor', source: 'reference', target: 'anchor' },
        { id: 'edge-anchor-video', source: 'anchor', target: 'video' },
      ],
      groups: [],
      viewport: { x: 0, y: 0, zoom: 1 },
    };
    const store = {
      appendSessionEvent: vi.fn().mockResolvedValue(undefined),
      inspectCanvas: vi.fn().mockResolvedValue({ revision: 4, graph }),
    };
    const prisma = {
      user: { findUnique: vi.fn().mockResolvedValue({ generationDefaults: { text: null, image: null, video: null } }) },
      skillVersion: { count: vi.fn().mockResolvedValue(0) },
    };
    const service = new AgentSessionsService(store as never, {} as never, {} as never, {} as never, prisma as never);
    const invokeTool = (service as unknown as {
      handleDirectorTool: (...args: unknown[]) => Promise<unknown>;
    }).handleDirectorTool.bind(service);
    const control = {
      finishRequested: false,
      warnings: [],
      focusMode: true,
      focusNodeIds: new Set(['reference', 'overview', 'anchor', 'video']),
      workflowKind: 'story-video',
      createdNodeIds: new Set(['overview', 'anchor', 'video']),
      referenceAssetNodeIds: new Set(['reference']),
    };

    const result = await invokeTool(
      { userId: 'user-1', sessionId: 'session-1', threadId: 'director', lease: 3 },
      'canvas.finish',
      {},
      { threadId: 'director', turnId: 'turn-1', callId: 'finish-1' },
      control,
    ) as { approved: boolean; corrections: string[] };

    expect(result.approved).toBe(false);
    expect(result.corrections.join('\n')).toContain('人物三视图');
    expect(result.corrections.join('\n')).toContain('场景锚点');
    expect(result.corrections.join('\n')).not.toContain('必须分组');
    expect(control.finishRequested).toBe(false);
  });

  it('accepts an existing character reference without reattaching it behind the costume anchor', async () => {
    const graph: CanvasGraph = {
      nodes: [
        { id: 'reference', type: 'asset.reference', name: '白白.png', position: { x: 0, y: 240 }, config: { assetIds: ['asset-1'], imageAnalysis: { assetId: 'asset-1', text: '黑发青年，红色短袖，全身清晰可见。' } } },
        { id: 'overview', type: 'input.text', name: '剧本概览', position: { x: 0, y: 0 }, config: { text: '白白在客厅发现一只可疑快递。' } },
        { id: 'costume', type: 'generate.image', name: '白白客厅穿搭三视图', groupId: 'assets', position: { x: 20, y: 50 }, config: { prompt: '白白在客厅穿红色短袖的正侧背全身三视图', size: '3:2', resolution: '2k', imageAssetIds: [], productionRole: 'character-costume.turnaround', continuityKey: 'character:bai:living-room', continuityKeys: [] } },
        { id: 'scene', type: 'generate.image', name: '客厅表演区锚点', groupId: 'assets', position: { x: 300, y: 50 }, config: { prompt: '客厅表演区空间关系', size: '16:9', resolution: '2k', imageAssetIds: [], productionRole: 'scene.anchor', continuityKey: 'scene:living-room:action-zone', continuityKeys: [] } },
        { id: 'shot', type: 'generate.image', name: '镜头01关键帧', groupId: 'shot-1', position: { x: 20, y: 50 }, config: { prompt: '白白在客厅查看快递', size: '9:16', resolution: '2k', imageAssetIds: [], productionRole: 'shot.keyframe', continuityKeys: ['character:bai:living-room', 'scene:living-room:action-zone'] } },
        { id: 'video', type: 'generate.video', name: '镜头01视频', groupId: 'shot-1', position: { x: 300, y: 50 }, config: { prompt: '白白谨慎靠近快递', provider: 'libtv', libtvModel: 'seedance-2.5', aspectRatio: '9:16', resolution: '1080p', durationSeconds: 5, productionRole: 'shot.video' } },
      ],
      edges: [
        { id: 'reference-costume', source: 'reference', target: 'costume', referenceRole: 'subject' },
        { id: 'costume-shot', source: 'costume', target: 'shot', referenceRole: 'subject' },
        { id: 'scene-shot', source: 'scene', target: 'shot', referenceRole: 'scene' },
        { id: 'shot-video', source: 'shot', target: 'video', referenceRole: 'first-frame' },
      ],
      groups: [
        { id: 'assets', name: '一致性资产', position: { x: 80, y: 80 }, width: 700, height: 420 },
        { id: 'shot-1', name: '镜头 01', position: { x: 850, y: 80 }, width: 620, height: 420 },
      ],
      viewport: { x: 0, y: 0, zoom: 1 },
    };
    const store = {
      appendSessionEvent: vi.fn().mockResolvedValue(undefined),
      inspectCanvas: vi.fn().mockResolvedValue({ revision: 4, graph }),
    };
    const prisma = {
      user: { findUnique: vi.fn().mockResolvedValue({ generationDefaults: { text: null, image: null, video: null } }) },
      skillVersion: { count: vi.fn().mockResolvedValue(0) },
    };
    const service = new AgentSessionsService(store as never, {} as never, {} as never, {} as never, prisma as never);
    const invokeTool = (service as unknown as {
      handleDirectorTool: (...args: unknown[]) => Promise<unknown>;
    }).handleDirectorTool.bind(service);

    const result = await invokeTool(
      { userId: 'user-1', sessionId: 'session-1', threadId: 'director', lease: 3 },
      'canvas.finish',
      {},
      { threadId: 'director', turnId: 'turn-1', callId: 'finish-reference-identity' },
      {
        finishRequested: false,
        warnings: [],
        focusMode: true,
        focusNodeIds: new Set(graph.nodes.map((node) => node.id)),
        workflowKind: 'story-video',
        createdNodeIds: new Set(graph.nodes.filter((node) => node.id !== 'reference').map((node) => node.id)),
        referenceAssetNodeIds: new Set<string>(),
      },
    ) as { approved: boolean; corrections: string[] };

    expect(result.corrections.join('\n')).not.toContain('人物三视图');
    expect(result.corrections.join('\n')).not.toContain('必须由对应人物三视图连入');
    expect(result.corrections.join('\n')).not.toContain('白白.png');
  });

  it('requires the canvas overview to preserve the user-approved story proposal', () => {
    const service = new AgentSessionsService({} as never, {} as never, {} as never, {} as never, {} as never);
    const workflowCorrections = (service as unknown as {
      workflowCorrections: (graph: CanvasGraph, control: unknown) => string[];
    }).workflowCorrections.bind(service);
    const graph: CanvasGraph = {
      nodes: [{
        id: 'overview', type: 'input.text', name: '剧本概览', position: { x: 0, y: 0 },
        config: { text: '白白收到一个快递，最后发生反转。' },
      }],
      edges: [],
      groups: [],
      viewport: { x: 0, y: 0, zoom: 1 },
    };

    const corrections = workflowCorrections(graph, {
      workflowKind: 'story-video',
      createdNodeIds: new Set(['overview']),
      referenceAssetNodeIds: new Set<string>(),
      approvedStoryProposal: storyProposal,
    });

    expect(corrections.join('\n')).toContain('剧本概览必须完整承载已确认故事方案');
  });

  it('accepts a motion-led shot without a keyframe when the video directly binds minimal subject and scene references', () => {
    const service = new AgentSessionsService({} as never, {} as never, {} as never, {} as never, {} as never);
    const workflowCorrections = (service as unknown as {
      workflowCorrections: (graph: CanvasGraph, control: unknown) => string[];
    }).workflowCorrections.bind(service);
    const prompt = [
      'subject_definitions:',
      '{{node:costume}} <Subject 1> is the fixed red-shirt appearance derived from <Picture 1>.',
      '{{node:scene}} <Subject 2> is the fixed living-room layout derived from <Picture 2>.',
      '',
      'summary:',
      'One continuous motion-led shot.',
      '',
      'retention_analysis:',
      '<Subject 1> identity and <Subject 2> layout remain stable.',
      '',
      'detailed_description:',
      '0.0–4.5 seconds: <Subject 1> leans forward and rises slightly while the camera makes one slow push-in. 4.5–5.0 seconds: hold the stable end state.',
      '',
      'overall_soundscape:',
      'Quiet room tone and cloth movement.',
      '',
      'non_diegetic_music:',
      'N/A.',
    ].join('\n');
    const graph = {
      nodes: [
        { id: 'overview', type: 'input.text', name: '剧本概览', position: { x: 0, y: 0 }, config: { text: '白白在客厅起身。' } },
        {
          id: 'character', type: 'generate.image', name: '白白人物三视图', position: { x: 0, y: 160 },
          config: { prompt: '白白人物三视图', size: '16:9', resolution: '2k', imageAssetIds: [], generationCount: 1, productionRole: 'character.turnaround', continuityKey: 'character:bai' },
        },
        {
          id: 'costume', type: 'generate.image', name: '白白红衣造型', position: { x: 260, y: 160 },
          config: { prompt: '白白穿红衣的造型参考', size: '16:9', resolution: '2k', imageAssetIds: [], generationCount: 1, productionRole: 'character-costume.turnaround', continuityKey: 'costume:bai:red' },
        },
        {
          id: 'scene', type: 'generate.image', name: '客厅场景锚点', position: { x: 520, y: 160 },
          config: { prompt: '客厅空间布局', size: '16:9', resolution: '2k', imageAssetIds: [], generationCount: 1, productionRole: 'scene.anchor', continuityKey: 'scene:living-room' },
        },
        {
          id: 'video', type: 'generate.video', name: '镜头01视频', position: { x: 800, y: 160 },
          productionContext: {
            locationId: null, characterIds: ['bai'], firstFrameBlocking: '白白坐在长椅边缘，双脚着地。',
            timing: '0.0–4.5 秒前倾并起身；4.5–5.0 秒保持稳定终态。', action: '白白前倾并略微起身。', camera: '单一缓慢推进。',
          },
          config: {
            prompt, content: { template: prompt, mentions: ['costume', 'scene'], html: '<p><span data-type="mention" data-id="costume"></span><span data-type="mention" data-id="scene"></span></p>' },
            provider: 'autodl', autoDlModel: 'minimax_h3_lightx2v_v5', aspectRatio: '16:9', resolution: '768p', durationSeconds: 5,
            productionRole: 'shot.video', promptOptimization: { targetModel: 'minimax-h3' },
          },
        },
      ],
      edges: [
        { id: 'character-costume', source: 'character', target: 'costume', referenceRole: 'subject' },
        { id: 'costume-video', source: 'costume', target: 'video', referenceRole: 'subject' },
        { id: 'scene-video', source: 'scene', target: 'video', referenceRole: 'scene' },
      ],
      groups: [],
      viewport: { x: 0, y: 0, zoom: 1 },
    } as unknown as CanvasGraph;

    const corrections = workflowCorrections(graph, {
      workflowKind: 'story-video',
      createdNodeIds: new Set(graph.nodes.map((node) => node.id)),
      referenceAssetNodeIds: new Set<string>(),
    });

    expect(corrections).toEqual([]);

    const costume = graph.nodes.find((node) => node.id === 'costume') as Extract<CanvasGraph['nodes'][number], { type: 'generate.image' }>;
    const scene = graph.nodes.find((node) => node.id === 'scene') as Extract<CanvasGraph['nodes'][number], { type: 'generate.image' }>;
    costume.config.generationCount = 3;
    scene.config.generationCount = 2;
    const overloaded = workflowCorrections(graph, {
      workflowKind: 'story-video',
      createdNodeIds: new Set(graph.nodes.map((node) => node.id)),
      referenceAssetNodeIds: new Set<string>(),
    }).join('\n');
    expect(overloaded).toContain('只能提供一个选定图片');
    expect(overloaded).not.toContain('上限');
    costume.config.generationCount = 8;
    const beyondModelLimit = workflowCorrections(graph, { workflowKind: 'story-video', createdNodeIds: new Set(graph.nodes.map(node => node.id)), referenceAssetNodeIds: new Set<string>() }).join('\n');
    expect(beyondModelLimit).toContain('预计 10 张，上限 9 张');

    costume.config.generationCount = 1;
    scene.config.generationCount = 1;
    graph.edges = graph.edges.filter((edge) => edge.target !== 'video');
    const noImages = workflowCorrections(graph, {
      workflowKind: 'story-video',
      createdNodeIds: new Set(graph.nodes.map((node) => node.id)),
      referenceAssetNodeIds: new Set<string>(),
    }).join('\n');
    expect(noImages).toContain('“无关键帧”应直接保留最少的人物/服装或场景锚点');
  });

  it('requires shot videos to @ mention only their actual minimal direct references', async () => {
    const graph = {
      nodes: [
        { id: 'reference', type: 'asset.reference', name: '白白.png', position: { x: 0, y: 240 }, config: { assetIds: ['asset-1'] } },
        { id: 'overview', type: 'input.text', name: '剧本概览', position: { x: 0, y: 0 }, config: { text: `白白收到可疑包裹的轻喜剧短片\n${visualStyleLine}\n${cameraLanguageLine}` } },
        {
          id: 'character', type: 'generate.image', name: '白白人物三视图', groupId: 'assets', position: { x: 20, y: 50 },
          config: { prompt: `${visualStyleLine}\n白白正面、侧面、背面全身三视图`, size: '16:9', resolution: '2k', imageAssetIds: [], productionRole: 'character.turnaround', continuityKey: 'character:bai', continuityKeys: [] },
        },
        {
          id: 'costume', type: 'generate.image', name: '白白红衣造型三视图', groupId: 'assets', position: { x: 280, y: 50 },
          config: { prompt: `${visualStyleLine}\n白白穿红色短袖的正面、侧面、背面全身三视图`, size: '16:9', resolution: '2k', imageAssetIds: [], productionRole: 'character-costume.turnaround', continuityKey: 'character:bai:red-shirt', continuityKeys: ['character:bai'] },
        },
        {
          id: 'scene', type: 'generate.image', name: '明亮客厅场景锚点', groupId: 'assets', position: { x: 540, y: 50 },
          config: { prompt: `${visualStyleLine}\n明亮客厅空间设定，多角度空间关系`, size: '16:9', resolution: '2k', imageAssetIds: [], productionRole: 'scene.anchor', continuityKey: 'scene:living-room', continuityKeys: [] },
        },
        {
          id: 'prop', type: 'generate.image', name: '可疑包裹三视图', groupId: 'assets', position: { x: 800, y: 50 },
          config: { prompt: `${visualStyleLine}\n黄色快递包裹正面、侧面、背面三视图`, size: '3:2', resolution: '2k', imageAssetIds: [], productionRole: 'prop.turnaround', continuityKey: 'prop:package', continuityKeys: [] },
        },
        {
          id: 'shot', type: 'generate.image', name: '镜头01锚点图', groupId: 'shot-1', position: { x: 20, y: 50 },
          config: { prompt: `${visualStyleLine}\n${cameraLanguageLine}\n本镜构图：中景平视，白白位于画面左侧并看向右下方包裹。\n白白穿红衣在明亮客厅查看黄色包裹`, size: '9:16', resolution: '2k', imageAssetIds: [], productionRole: 'shot.keyframe', continuityKeys: ['character:bai:red-shirt', 'scene:living-room', 'prop:package'] },
        },
        {
          id: 'video', type: 'generate.video', name: '镜头01视频', groupId: 'shot-1', position: { x: 280, y: 50 },
          config: { prompt: `${visualStyleLine}\n${cameraLanguageLine}\n本镜运镜：单一主运镜，镜头缓慢推进。\n白白弯腰检查包裹`, provider: 'autodl', autoDlModel: 'minimax_h3_lightx2v_v5', aspectRatio: '9:16', resolution: '768p', durationSeconds: 5, productionRole: 'shot.video', promptOptimization: { targetModel: 'minimax-h3' } },
        },
      ],
      edges: [
        { id: 'edge-reference-character', source: 'reference', target: 'character' },
        { id: 'edge-character-costume', source: 'character', target: 'costume' },
        { id: 'edge-costume-shot', source: 'costume', target: 'shot' },
        { id: 'edge-scene-shot', source: 'scene', target: 'shot' },
        { id: 'edge-prop-shot', source: 'prop', target: 'shot' },
        { id: 'edge-shot-video', source: 'shot', target: 'video' },
      ],
      groups: [
        { id: 'assets', name: '一致性资产', position: { x: 80, y: 80 }, width: 1080, height: 420 },
        { id: 'shot-1', name: '镜头 01', position: { x: 1240, y: 80 }, width: 600, height: 420 },
      ],
      viewport: { x: 0, y: 0, zoom: 1 },
    } as unknown as CanvasGraph;
    const store = {
      appendSessionEvent: vi.fn().mockResolvedValue(undefined),
      inspectCanvas: vi.fn().mockResolvedValue({ revision: 12, graph }),
    };
    const prisma = {
      user: { findUnique: vi.fn().mockResolvedValue({ generationDefaults: { text: null, image: null, video: null } }) },
      skillVersion: { count: vi.fn().mockResolvedValue(0) },
    };
    const service = new AgentSessionsService(store as never, {} as never, {} as never, {} as never, prisma as never);
    const invokeTool = (service as unknown as {
      handleDirectorTool: (...args: unknown[]) => Promise<unknown>;
    }).handleDirectorTool.bind(service);
    const control = {
      finishRequested: false,
      warnings: [],
      focusMode: true,
      focusNodeIds: new Set(graph.nodes.map((node) => node.id)),
      workflowKind: 'story-video',
      createdNodeIds: new Set(graph.nodes.filter((node) => node.id !== 'reference').map((node) => node.id)),
      referenceAssetNodeIds: new Set(['reference']),
    };

    const incomplete = await invokeTool(
      { userId: 'user-1', sessionId: 'session-1', threadId: 'director', lease: 3 },
      'canvas.finish',
      {},
      { threadId: 'director', turnId: 'turn-1', callId: 'finish-production' },
      control,
    ) as { approved: boolean; corrections: string[] };

    expect(incomplete.approved).toBe(false);
    expect(incomplete.corrections.join('\n')).toContain('@ 引用');
    expect(control.finishRequested).toBe(false);

    const video = graph.nodes.find((node) => node.id === 'video')!;
    const h3Prompt = [
      visualStyleLine,
      cameraLanguageLine,
      '本镜运镜：单一主运镜，镜头缓慢推进。',
      '',
      'subject_definitions:',
      '{{node:costume}} <Subject 1> is the fixed red-shirt appearance derived from <Picture 1>.',
      '{{node:shot}} <Picture 2> is the composition and visible scene-state reference without temporal binding.',
      '',
      'summary:',
      'Generate one continuous motion-led shot using <Subject 1> and the composition facts in <Picture 2>.',
      '',
      'retention_analysis:',
      '<Subject 1> identity is fully preserved. <Picture 2> provides composition only and does not lock a frame in time.',
      '',
      'detailed_description:',
      '0.0–4.5 seconds: the camera slowly pushes in as <Subject 1> bends down to inspect the package. 4.5–5.0 seconds: hold the stable end state.',
      '',
      'overall_soundscape:',
      'Quiet room tone, cloth movement, and package rustle.',
      '',
      'non_diegetic_music:',
      'N/A.',
    ].join('\n');
    video.config = {
      ...video.config,
      prompt: h3Prompt,
      content: {
        html: '<p><span data-type="mention" data-id="costume"></span> <span data-type="mention" data-id="shot"></span> 镜头缓慢推进</p>',
        template: h3Prompt,
        mentions: ['costume', 'shot'],
      },
    };
    video.productionContext = {
      purpose: '', locationId: null, characterIds: [], characterStates: '',
      firstFrameBlocking: '0.0 秒已在客厅，白白站在包裹左侧，双手空闲。',
      timing: '0.0–2.0 秒观察；2.0–4.5 秒弯腰；4.5–5.0 秒稳定停留。',
      action: '白白弯腰检查包裹。', camera: '单一缓慢推进。', performance: '', dialogue: '', audio: '',
    };
    const keyframeEdge = graph.edges.find((edge) => edge.id === 'edge-shot-video')!;
    keyframeEdge.referenceRole = 'keyframe';
    graph.edges.push(
      { id: 'edge-costume-video', source: 'costume', target: 'video', referenceRole: 'subject' },
    );

    const complete = await invokeTool(
      { userId: 'user-1', sessionId: 'session-1', threadId: 'director', lease: 3 },
      'canvas.finish',
      {},
      { threadId: 'director', turnId: 'turn-2', callId: 'finish-production-complete' },
      control,
    ) as { approved: boolean; corrections: string[] };

    expect(complete).toMatchObject({ approved: true, corrections: [] });
    expect(control.finishRequested).toBe(true);
  });

  it('returns a short actionable canvas.apply error instead of a repeated union dump', async () => {
    const store = {
      appendSessionEvent: vi.fn().mockResolvedValue(undefined),
      applyOperations: vi.fn(),
    };
    const service = new AgentSessionsService(store as never, {} as never, {} as never, {} as never, {} as never);
    const invokeTool = (service as unknown as {
      handleDirectorTool: (...args: unknown[]) => Promise<unknown>;
    }).handleDirectorTool.bind(service);

    await expect(invokeTool(
      { userId: 'user-1', sessionId: 'session-1', threadId: 'director', lease: 3 },
      'canvas.apply',
      {
        requestId: 'bad-operation',
        operations: [{ type: 'addSomething', node: {} }],
      },
      { threadId: 'director', turnId: 'turn-1', callId: 'apply-bad' },
      { finishRequested: false, warnings: [], focusMode: false, focusNodeIds: new Set<string>() },
    )).rejects.toMatchObject({ code: 'AGENT_TOOL_INPUT_INVALID' });

    const failed = store.appendSessionEvent.mock.calls.find((call) => call[3] === 'tool.failed')?.[4] as { message: string };
    expect(failed.message).toContain('operations[0].type="addSomething"');
    expect(failed.message).toContain('canvas.create');
    expect(failed.message).not.toContain('invalid_union');
  });

  it('invalidates the lease before interrupting every registered thread', async () => {
    const order: string[] = [];
    const stopping = { id: 'session-1', status: 'STOPPING' };
    const stopped = { id: 'session-1', status: 'STOPPED' };
    const store = {
      beginStop: vi.fn(async () => { order.push('lease'); return { session: stopping, threadIds: ['director', 'story'] }; }),
      finishStop: vi.fn(async () => { order.push('finish'); return stopped; }),
    };
    const runtime = {
      interrupt: vi.fn(async (_userId: string, threadId: string) => { order.push(`interrupt:${threadId}`); return true; }),
      forgetThread: vi.fn().mockResolvedValue(undefined),
    };
    const service = new AgentSessionsService(store as never, runtime as never, {} as never, {} as never, {} as never);

    const result = await service.stop('user-1', 'session-1');

    expect(order[0]).toBe('lease');
    expect(order.slice(1, 3).sort()).toEqual(['interrupt:director', 'interrupt:story']);
    expect(order[3]).toBe('finish');
    expect(runtime.forgetThread).not.toHaveBeenCalled();
    expect(result).toBe(stopped);
  });

  it('fails after the first blocked story approval instead of retrying or asking a fallback question', async () => {
    const graph: CanvasGraph = { nodes: [], edges: [], groups: [], viewport: { x: 0, y: 0, zoom: 1 } };
    let settle!: () => void;
    const settled = new Promise<void>((resolve) => { settle = resolve; });
    const now = new Date('2026-09-01T00:00:00.000Z').toISOString();
    const queued = {
      id: 'session-story-blocked', projectId: 'project-1', title: '制作短剧', status: 'QUEUED', prompt: '制作一部竖屏短剧',
      brainType: 'codex', textProviderConfigId: null, startRevision: 1, finalRevision: null, lease: 1,
      modelId: 'gpt-5.6-sol', reasoningEffort: 'high', warnings: [], errorCode: null, errorMessage: null,
      startedAt: null, finishedAt: null, undoneAt: null, createdAt: now, updatedAt: now,
    } as const;
    const store = {
      create: vi.fn().mockResolvedValue(queued),
      getRecord: vi.fn().mockResolvedValue(queued),
      transition: vi.fn().mockResolvedValue(queued),
      registerThread: vi.fn().mockResolvedValue(undefined),
      appendSessionEvent: vi.fn().mockResolvedValue(undefined),
      inspectCanvas: vi.fn().mockResolvedValue({ revision: 1, graph }),
      complete: vi.fn().mockResolvedValue(queued),
      fail: vi.fn(async () => { settle(); return queued; }),
    };
    let toolHandler!: (name: string, args: unknown, context: { threadId: string; turnId: string; callId: string }) => Promise<unknown>;
    const runtime = {
      startThread: vi.fn(async (input: { toolHandler: typeof toolHandler }) => {
        toolHandler = input.toolHandler;
        return 'director-thread';
      }),
      retainThread: vi.fn().mockResolvedValue(vi.fn()),
      runTurn: vi.fn(async () => {
        await toolHandler('user.ask', {
          purpose: 'story-approval', header: '确认剧本方案', question: '是否进入制作？', proposal: storyProposal,
          options: [
            { label: '确认制作', description: '按方案制作', action: 'approve' },
            { label: '继续修改', description: '先调整剧本', action: 'revise' },
          ],
        }, { threadId: 'director-thread', turnId: 'turn-1', callId: 'approval-without-review' }).catch(() => undefined);
        return { turnId: 'turn-1', status: 'completed', text: '', error: null };
      }),
      flushCollaborationEvents: vi.fn().mockResolvedValue(undefined),
      interrupt: vi.fn().mockResolvedValue(true),
      detachThreadTree: vi.fn().mockResolvedValue(undefined),
    };
    const providers = {
      getStatus: vi.fn().mockResolvedValue({ state: 'CONNECTED', proxyUrl: null }),
      models: vi.fn().mockResolvedValue([{
        id: 'gpt-5.6-sol', isDefault: true, defaultReasoningEffort: 'high',
        supportedReasoningEfforts: [{ effort: 'high', description: '' }],
      }]),
    };
    const prisma = {
      auditLog: { create: vi.fn().mockResolvedValue({}) },
      agentSession: { findFirst: vi.fn().mockResolvedValue({ canvas: { id: 'canvas-1', name: '默认场景', revision: 1, productionContext: {}, project: { id: 'project-1', name: '项目', settingsRevision: 0, productionContext: {} } } }) },
      agentProviderSetting: {
        findUnique: vi.fn().mockResolvedValue({ modelId: 'gpt-5.6-sol', reasoningEffort: 'high', proxyUrl: null }),
        upsert: vi.fn(),
      },
      asset: { findMany: vi.fn().mockResolvedValue([]) },
      skill: { findMany: vi.fn().mockResolvedValue([]) },
      user: { findUnique: vi.fn().mockResolvedValue({ generationDefaults: null }) },
      textProviderConfig: { findMany: vi.fn().mockResolvedValue([]) },
      comfyUiConfig: { findMany: vi.fn().mockResolvedValue([]) },
      autoDlConfig: { findUnique: vi.fn().mockResolvedValue(null) },
    };
    const service = new AgentSessionsService(store as never, runtime as never, providers as never, {} as never, prisma as never);

    await service.start('user-1', 'project-1', 'canvas-1', { prompt: queued.prompt, brain: { type: 'codex' }, referencedNodeIds: [] });
    await settled;

    expect(runtime.runTurn).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(runtime.interrupt).toHaveBeenCalledWith('user-1', 'director-thread'));
    expect(store.fail).toHaveBeenCalledWith(
      'user-1', queued.id, 1, 'AGENT_STORY_REVIEW_REQUIRED',
      expect.stringContaining('必须先由 Director 自己编写任务提示词'),
    );
    expect(store.appendSessionEvent.mock.calls.some((call) => call[3] === 'agent.question')).toBe(false);
    expect(store.complete).not.toHaveBeenCalled();
  });

  it('starts Director first and completes immediately after canvas.finish succeeds', async () => {
    const graph: CanvasGraph = { nodes: [], edges: [], groups: [], viewport: { x: 0, y: 0, zoom: 1 } };
    let currentGraph = graph;
    let revision = 7;
    let settle!: (value: 'completed' | 'failed') => void;
    const settled = new Promise<'completed' | 'failed'>((resolve) => { settle = resolve; });
    const now = new Date('2026-08-28T00:00:00.000Z').toISOString();
    const queued = {
      id: 'session-1', projectId: 'project-1', title: '做一张三幕故事画布', status: 'QUEUED', prompt: '做一张三幕故事画布',
      brainType: 'text', textProviderConfigId: 'provider-1',
      startRevision: revision, finalRevision: null, lease: 1, modelId: 'deepseek-v4-flash', reasoningEffort: 'high',
      warnings: [], errorCode: null, errorMessage: null, startedAt: null, finishedAt: null, undoneAt: null,
      createdAt: now, updatedAt: now,
    } as const;
    const store = {
      create: vi.fn().mockResolvedValue(queued),
      getRecord: vi.fn().mockResolvedValue({ ...queued, lease: 1 }),
      transition: vi.fn().mockResolvedValue(queued),
      registerThread: vi.fn().mockResolvedValue(undefined),
      appendSessionEvent: vi.fn().mockResolvedValue(undefined),
      inspectCanvas: vi.fn(async () => ({ revision, graph: currentGraph })),
      applyOperations: vi.fn(async (_binding, input) => {
        const result = applyCanvasOperationBatch(currentGraph, input, { createId: () => 'node-1' });
        currentGraph = result.graph;
        revision += 1;
        return { applied: result.applied, revision, operations: result.operations, idMap: result.idMap };
      }),
      complete: vi.fn(async () => { settle('completed'); return queued; }),
      fail: vi.fn(async () => { settle('failed'); return queued; }),
    };

    type StartedThread = {
      id: string;
      input: {
        baseInstructions: string;
        runtimeProfile?: { type: string; id?: string; proxyUrl?: string | null };
        dynamicTools?: Array<{ type: string; name: string; tools?: Array<{ name: string }> }>;
        toolHandler?: (name: string, args: unknown, context: { threadId: string; turnId: string; callId: string }) => Promise<unknown>;
        onCollaborationEvent?: (event: { type: string; payload: Record<string, unknown> }) => Promise<void> | void;
      };
    };
    const started: StartedThread[] = [];
    const runtime = {
      startThread: vi.fn(async (input: StartedThread['input']) => {
        const id = 'director-thread';
        started.push({ id, input });
        return id;
      }),
      retainThread: vi.fn().mockResolvedValue(vi.fn()),
      runTurn: vi.fn(async ({ threadId, message, onDelta }: { threadId: string; message: string; onDelta?: (delta: string) => void }) => {
        const director = started[0]!;
        await director.input.onCollaborationEvent?.({
          type: 'agent.started',
          payload: {
            role: 'subagent', agentId: 'child-1', name: '素材核查', parentRole: 'director',
            task: '核查素材是否足够', input: { taskPrompt: '根据当前需求核查已有素材，并列出缺口。' },
            modelId: 'deepseek-v4-flash', reasoningEffort: 'low',
          },
        });
        await director.input.onCollaborationEvent?.({
          type: 'agent.completed',
          payload: { role: 'subagent', agentId: 'child-1', name: '素材核查', status: 'completed', output: '素材足够。' },
        });
        onDelta?.('Director 已汇总子 Agent 结果。');
        await director.input.toolHandler?.('canvas_create', {
          requestId: 'director-write-1',
          nodes: [{ id: 'tmp-node', type: 'input.text', name: '故事需求', position: { x: 80, y: 80 }, config: { text: '三幕故事' } }],
        }, { threadId, turnId: 'director-turn', callId: 'create-1' });
        await director.input.toolHandler?.('canvas_finish', {}, { threadId, turnId: 'director-turn', callId: 'finish-1' });
        return { turnId: 'director-turn', status: 'interrupted', text: message, error: null };
      }),
      flushCollaborationEvents: vi.fn().mockResolvedValue(undefined),
      interrupt: vi.fn().mockResolvedValue(true),
      detachThreadTree: vi.fn().mockResolvedValue(undefined),
      forgetThread: vi.fn().mockResolvedValue(undefined),
    };
    const providers = {
      getStatus: vi.fn().mockResolvedValue({ state: 'CONNECTED' }),
      models: vi.fn().mockResolvedValue([{
        id: 'codex-model', displayName: 'Codex', description: '', isDefault: true,
        defaultReasoningEffort: 'medium',
        supportedReasoningEfforts: [{ effort: 'low', description: '' }, { effort: 'medium', description: '' }],
      }]),
    };
    const prisma = {
      auditLog: { create: vi.fn().mockResolvedValue({}) },
      agentSession: { findFirst: vi.fn().mockResolvedValue({ canvas: { id: 'canvas-1', name: '默认场景', revision, productionContext: {}, project: { id: 'project-1', name: '项目', settingsRevision: 0, productionContext: {} } } }) },
      agentProviderSetting: {
        findUnique: vi.fn().mockResolvedValue({ proxyUrl: 'http://127.0.0.1:7890' }),
        upsert: vi.fn(),
      },
      asset: { findMany: vi.fn().mockResolvedValue([]) },
      skill: { findMany: vi.fn().mockResolvedValue([]) },
      user: { findUnique: vi.fn().mockResolvedValue({ generationDefaults: { text: null, image: null, video: null } }) },
      textProviderConfig: { findMany: vi.fn().mockResolvedValue([]) },
      comfyUiConfig: { findMany: vi.fn().mockResolvedValue([]) },
      autoDlConfig: { findUnique: vi.fn().mockResolvedValue(null) },
      skillVersion: { count: vi.fn().mockResolvedValue(0) },
    };
    const textProviders = {
      resolveAgentConnection: vi.fn().mockResolvedValue({
        connection: { kind: 'deepseek', name: 'DeepSeek', baseUrl: 'https://api.deepseek.com', apiKey: 'secret' },
        availableModels: ['deepseek-v4-flash'],
      }),
    };

    const service = new AgentSessionsService(store as never, runtime as never, providers as never, textProviders as never, prisma as never);
    const session = await service.start('user-1', 'project-1', 'canvas-1', {
      prompt: queued.prompt,
      brain: { type: 'text', textProviderConfigId: 'provider-1', modelId: 'deepseek-v4-flash', reasoningEffort: 'high' },
      referencedNodeIds: [],
    });

    expect(session).toBe(queued);
    await expect(settled).resolves.toBe('completed');
    expect(store.fail).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(runtime.interrupt).toHaveBeenCalledWith('user-1', 'director-thread'));
    expect(store.applyOperations).toHaveBeenCalledOnce();
    expect(currentGraph.nodes).toHaveLength(1);
    expect(currentGraph.nodes[0]?.id).toBe('node-1');
    expect(providers.getStatus).not.toHaveBeenCalled();
    expect(store.create).toHaveBeenCalledWith('user-1', 'project-1', 'canvas-1', expect.objectContaining({
      brainType: 'text', textProviderConfigId: 'provider-1', modelId: 'deepseek-v4-flash', reasoningEffort: 'high',
    }));

    expect(started).toHaveLength(1);
    const director = started[0]!;
    expect(director.input.runtimeProfile).toMatchObject({ type: 'responses', id: 'provider-1', proxyUrl: 'http://127.0.0.1:7890' });
    expect(director.input.baseInstructions).toContain('你自己决定是否以及何时委派子 Agent');
    expect(director.input.baseInstructions).toContain('短剧默认处于协作确认模式');
    expect(director.input.baseInstructions).toContain('必须先完成至少一次只读子 Agent 剧本分析');
    expect(director.input.baseInstructions).toContain('purpose=story-approval');
    expect(director.input.baseInstructions).toContain('用户确认前不得创建、修改、分组或完成生产画布');
    expect(director.input.baseInstructions).toContain('每次调用工具或委派子 Agent 前');
    expect(director.input.baseInstructions).toContain('不是画布节点模板');
    expect(director.input.baseInstructions).toContain('人物穿最终服装的正侧背三视图');
    expect(director.input.baseInstructions).toContain('已有 asset.reference 足以固定人物身份时');
    expect(director.input.baseInstructions).toContain('不要重复生成人物基础三视图');
    expect(director.input.baseInstructions).toContain('复杂场景按空间区域、关键交互区或状态变化拆成多个 scene.anchor');
    expect(director.input.baseInstructions).toContain('continuityKeys');
    expect(director.input.baseInstructions).toContain('group.create');
    expect(director.input.baseInstructions).toContain('具体 size 与 resolution');
    expect(director.input.baseInstructions).toContain('图片节点局部提示词只定义画面是什么');
    expect(director.input.baseInstructions).toContain('最终编译提示词会分别继承共享视觉规则与镜头语言');
    expect(director.input.baseInstructions).toContain('GPT Image 2');
    expect(director.input.baseInstructions).toContain('场景与背景 → 主体 → 关键细节 → 构图与镜头 → 光线与色彩 → 约束');
    expect(director.input.baseInstructions).toContain('generate.image 严禁使用 MiniMax H3');
    expect(director.input.baseInstructions).toContain('视频节点局部提示词只定义画面怎么动');
    expect(director.input.baseInstructions).toContain('视觉风格基线');
    expect(director.input.baseInstructions).toContain('只有 referenceRole=style 的输入可以定义画风');
    expect(director.input.baseInstructions).toContain('每镜只有一个主运镜或明确固定机位');
    expect(director.input.baseInstructions).toContain('动作主导、走位变化或运镜主导的片段默认不建 shot.keyframe');
    expect(director.input.baseInstructions).toContain('必要时按所选模型上限增加');
    expect(director.input.baseInstructions).toContain('需要连续行动时直接使用 10–15 秒长镜头');
    expect(director.input.baseInstructions).not.toContain('禁止统一写成 15 秒');
    expect(director.input.baseInstructions).toContain('服务端也会自动补齐无重复、无环的连线');
    expect(director.input.baseInstructions).toContain('{{node:节点ID}}');
    expect(director.input.baseInstructions).toContain('<Subject N>');
    expect(director.input.baseInstructions).toContain('derived from <Picture N>');
    expect(director.input.baseInstructions).toContain('工作流图片输入顺序');
    expect(director.input.baseInstructions).toContain('每个 token 与该节点全部标签必须独占一行');
    expect(director.input.baseInstructions).not.toContain('shot.video 只由对应关键帧连入');
    expect(director.input.dynamicTools?.map((tool) => `${tool.type}:${tool.name}`)).toEqual([
      'function:canvas_inspect',
      'function:production_inspect',
      'function:production_update',
      'function:canvas_create',
      'function:canvas_group',
      'function:canvas_apply',
      'function:canvas_validate',
      'function:canvas_finish',
      'function:assets_inspect',
      'function:assets_search',
      'function:user_ask',
    ]);
    const canvasGroupTool = director.input.dynamicTools?.find((tool) => tool.name === 'canvas_group') as { description?: string } | undefined;
    expect(canvasGroupTool?.description).toContain('config.content.template');
    expect(canvasGroupTool?.description).toContain('{{node:tmp-keyframe}}');
    expect(canvasGroupTool?.description).toContain('referenceRole');
    expect(canvasGroupTool?.description).toContain('组只保存真实共享变量');
    expect(canvasGroupTool?.description).toContain('节点只保存本节点构图、动作、机位');
    expect(store.registerThread).toHaveBeenCalledWith(
      'user-1', 'session-1', 1, 'director', 'director-thread', expect.any(Object),
    );
    expect(store.appendSessionEvent).toHaveBeenCalledWith(
      'user-1', 'session-1', 1, 'agent.started', expect.objectContaining({
        role: 'subagent', agentId: 'child-1', name: '素材核查',
        input: { taskPrompt: '根据当前需求核查已有素材，并列出缺口。' },
      }),
    );
    expect(runtime.runTurn.mock.calls[0]?.[0]).not.toHaveProperty('outputSchema');
    expect(runtime.runTurn.mock.calls[0]?.[0].message).not.toContain('storyPlan');
    expect(store.appendSessionEvent).toHaveBeenCalledWith(
      'user-1', 'session-1', 1, 'tool.started',
      expect.objectContaining({ role: 'director', name: 'canvas.create', arguments: expect.objectContaining({ requestId: 'director-write-1' }) }),
    );
  });
});
