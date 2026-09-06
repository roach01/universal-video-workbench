import { expect, test } from '@playwright/test';

const now = '2026-08-28T06:00:00.000Z';
const emptyGraph = () => ({ nodes: [], edges: [], groups: [], viewport: { x: 0, y: 0, zoom: 1 } });
const eventFrame = (event: { seq: number; type: string; payload: unknown }) => (
  `id: ${event.seq}\nevent: ${event.type}\ndata: ${JSON.stringify({ ...event, createdAt: now })}\n\n`
);

test('streams a constrained Agent canvas edit, accepts steer, locks execution, and undoes the session', async ({ page }) => {
  let graph: Record<string, unknown> = emptyGraph();
  let revision = 0;
  let messageCount = 0;
  let answerCount = 0;
  let streamCount = 0;
  let canvasStreamed = false;
  let session: Record<string, unknown> | null = null;
  const projectContext = { visualStyle: '', cameraLanguage: '', audioBaseline: '', qualityRules: '', negativePrompt: '', characters: [] };
  const sceneContext = { location: '', geo: '', lighting: '', axis: '', ambience: '', characterIds: [] };
  const project = { id: 'project-1', name: 'Agent 项目', settingsRevision: 0, productionContext: projectContext, deletedAt: null, createdAt: now, updatedAt: now };
  const canvasDto = () => ({
    id: 'canvas-1', projectId: 'project-1', name: '默认场景', sortOrder: 0, revision,
    productionContext: sceneContext, deletedAt: null, graph, updatedAt: now,
  });

  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace('/api/v1/', '');
    if (path === 'setup/status') return route.fulfill({ json: { state: 'READY', runtime: 'local', databaseKind: 'sqlite', storageKind: 'local', issue: null } });
    if (path === 'auth/register') {
      return route.fulfill({ json: { accessToken: 'agent-access-token', user: { id: 'user-1', email: 'agent@example.com', displayName: 'Agent User', role: 'USER', createdAt: now } } });
    }
    if (path === 'auth/me') return route.fulfill({ json: { id: 'user-1', email: 'agent@example.com', displayName: 'Agent User', role: 'USER', createdAt: now } });
    if (path === 'projects' && request.method() === 'GET') return route.fulfill({ json: [project] });
    if (path === 'projects/project-1/canvases' && request.method() === 'GET') {
      const { graph: _graph, ...summary } = canvasDto();
      return route.fulfill({ json: [summary] });
    }
    if (path === 'projects/project-1/canvases/canvas-1' && request.method() === 'GET') return route.fulfill({ json: canvasDto() });
    if (path === 'projects/project-1/canvases/canvas-1' && request.method() === 'PUT') {
      const body = request.postDataJSON();
      graph = body.graph;
      revision = body.revision + 1;
      return route.fulfill({ json: canvasDto() });
    }
    if (path === 'projects/project-1/canvas' && request.method() === 'GET') {
      return route.fulfill({ json: canvasDto() });
    }
    if (path === 'projects/project-1/canvas' && request.method() === 'PUT') {
      const body = request.postDataJSON();
      graph = body.graph;
      revision = body.revision + 1;
      return route.fulfill({ json: canvasDto() });
    }
    if (path === 'agent-providers/codex' && request.method() === 'GET') {
      return route.fulfill({ json: {
        state: 'CONNECTED',
        account: { email: 'agent@example.com', plan: 'test' },
        login: null,
        preferences: { modelId: 'codex-model', reasoningEffort: 'medium' },
        proxyUrl: null,
        issue: null,
      } });
    }
    if (path === 'projects/project-1/canvases/canvas-1/agent-sessions/active') {
      const active = session && ['QUEUED', 'PLANNING', 'RUNNING', 'REVIEWING', 'STOPPING'].includes(String(session.status));
      return route.fulfill({ json: active ? session : null });
    }
    if (path === 'projects/project-1/canvases/canvas-1/agent-sessions' && request.method() === 'GET') {
      return route.fulfill({ json: session ? [session] : [] });
    }
    if (path === 'projects/project-1/canvases/canvas-1/agent-sessions' && request.method() === 'POST') {
      session = {
        id: 'session-1', projectId: 'project-1', canvasId: 'canvas-1', title: '三幕城市故事编排', status: 'QUEUED', prompt: request.postDataJSON().prompt,
        startRevision: 0, startSettingsRevision: 0, finalRevision: null, finalSettingsRevision: null, lease: 1, brainType: 'codex', textProviderConfigId: null,
        modelId: 'codex-model', reasoningEffort: 'medium',
        warnings: [], errorCode: null, errorMessage: null, startedAt: null, finishedAt: null, undoneAt: null,
        createdAt: now, updatedAt: now,
      };
      return route.fulfill({ json: session });
    }
    if (path === 'agent-sessions/session-1/events') {
      streamCount += 1;
      if (streamCount === 1) {
        Object.assign(session!, { status: 'RUNNING', startedAt: now, updatedAt: now });
        const events = [
          { seq: 1, type: 'session.status', payload: { status: 'QUEUED' } },
          { seq: 2, type: 'session.status', payload: { status: 'PLANNING' } },
          { seq: 3, type: 'agent.progress', payload: { role: 'orchestrator', state: 'context', message: '正在读取画布、素材、Skills 与模型配置' } },
          { seq: 4, type: 'agent.progress', payload: { role: 'orchestrator', state: 'ready', message: '上下文快照已准备，正在启动 Director' } },
          { seq: 5, type: 'agent.started', payload: {
            role: 'director', threadId: 'director-thread', parentRole: 'orchestrator', task: '理解需求、按需委派只读子 Agent，并渐进修改画布',
            modelId: 'codex-model', reasoningEffort: 'medium', input: { request: '构建一个三幕城市故事画布', canvasRevision: 0 },
          } },
          { seq: 6, type: 'session.status', payload: { status: 'RUNNING' } },
          { seq: 7, type: 'agent.text.delta', payload: { role: 'director', channel: 'plan', delta: '我会先检查现有素材，再决定是否需要委派核查。' } },
          { seq: 8, type: 'agent.started', payload: {
            role: 'subagent', agentId: 'child-material-review', threadId: 'child-material-review', name: '素材核查', parentRole: 'director',
            task: '检查当前素材与三幕结构的匹配度', modelId: 'codex-model', reasoningEffort: 'low',
            input: { taskPrompt: '根据当前需求检查可用素材是否足够支撑三幕结构，并明确列出缺口。' },
          } },
          { seq: 9, type: 'agent.progress', payload: { role: 'subagent', agentId: 'child-material-review', name: '素材核查', message: '素材核查 已开始处理委派任务' } },
          { seq: 10, type: 'agent.text.delta', payload: { role: 'subagent', agentId: 'child-material-review', name: '素材核查', delta: '现有素材可以支撑三幕主干。' } },
          { seq: 11, type: 'tool.completed', payload: { role: 'director', agentId: 'director-thread', name: 'agent.spawn', callId: 'spawn-1', input: { taskPrompt: '根据当前需求检查可用素材是否足够支撑三幕结构，并明确列出缺口。' } } },
          { seq: 12, type: 'agent.completed', payload: {
            role: 'subagent', agentId: 'child-material-review', name: '素材核查', status: 'completed', outputFormat: 'markdown',
            output: '现有素材可以支撑三幕主干；建议补充城市环境音。',
          } },
          { seq: 13, type: 'tool.started', payload: { name: 'user.ask', callId: 'ask-1' } },
          { seq: 14, type: 'agent.question', payload: {
            id: 'question-1', header: '粒度对齐', question: '希望把城市故事拆到什么粒度？',
            options: [
              { id: 'option-1', label: '精简', description: '只保留三幕主干' },
              { id: 'option-2', label: '细致', description: '每个镜头单独成节点' },
            ],
          } },
        ];
        return route.fulfill({ status: 200, contentType: 'text/event-stream', body: events.map(eventFrame).join('') });
      }
      if (!answerCount) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        return route.fulfill({ status: 200, contentType: 'text/event-stream', body: '' });
      }
      if (!canvasStreamed) {
        canvasStreamed = true;
        graph = {
          nodes: [{ id: 'agent-node-1', type: 'input.text', name: '故事需求', position: { x: 80, y: 80 }, config: { text: '三幕城市故事' } }],
          edges: [], groups: [], viewport: { x: 0, y: 0, zoom: 1 },
        };
        revision = 1;
        const events = [
          { seq: 15, type: 'user.answer', payload: { questionId: 'question-1', kind: 'option', optionId: 'option-2', answer: '细致' } },
          { seq: 16, type: 'tool.completed', payload: { name: 'user.ask', callId: 'ask-1' } },
          {
            seq: 17,
            type: 'canvas.operations',
            payload: {
              requestId: 'agent-write-1', revision: 1, idMap: { 'tmp-node': 'agent-node-1' },
              operations: [{ type: 'node.add', node: { id: 'agent-node-1', type: 'input.text', name: '故事需求', position: { x: 80, y: 80 }, config: { text: '三幕城市故事' } } }],
            },
          },
          { seq: 18, type: 'tool.completed', payload: { name: 'canvas.create', callId: 'create-1', revision: 1, operationCount: 1 } },
        ];
        return route.fulfill({ status: 200, contentType: 'text/event-stream', body: events.map(eventFrame).join('') });
      }
      if (!messageCount) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        return route.fulfill({ status: 200, contentType: 'text/event-stream', body: '' });
      }
      Object.assign(session!, { status: 'SUCCEEDED', finalRevision: 1, finalSettingsRevision: 0, finishedAt: now, updatedAt: now });
      const events = [
        { seq: 19, type: 'tool.completed', payload: { name: 'canvas.create', callId: 'create-1', revision: 1, operationCount: 1 } },
        { seq: 20, type: 'agent.completed', payload: { role: 'director', status: 'completed', output: '画布编排完成。' } },
        { seq: 21, type: 'session.status', payload: { status: 'SUCCEEDED', finalRevision: 1, finalSettingsRevision: 0, warnings: [] } },
      ];
      const gap = 'event: gap\ndata: {"expected":1,"actual":19}\n\n';
      return route.fulfill({ status: 200, contentType: 'text/event-stream', body: `${gap}${events.map(eventFrame).join('')}` });
    }
    if (path === 'agent-sessions/session-1' && request.method() === 'GET') return route.fulfill({ json: session });
    if (path === 'agent-sessions/session-1/messages' && request.method() === 'POST') {
      messageCount += 1;
      return route.fulfill({ json: session });
    }
    if (path === 'agent-sessions/session-1/answers' && request.method() === 'POST') {
      answerCount += 1;
      return route.fulfill({ status: 204 });
    }
    if (path === 'agent-sessions/session-1/undo' && request.method() === 'POST') {
      revision = 2;
      graph = emptyGraph();
      Object.assign(session!, { undoneAt: now, updatedAt: now });
      return route.fulfill({ json: {
        session,
        project: { settingsRevision: 1, name: project.name, productionContext: projectContext },
        canvas: { revision, name: '默认场景', productionContext: sceneContext, graph },
      } });
    }
    if (path === 'assets') return route.fulfill({ json: { items: [], total: 0, page: 1, pageSize: 100 } });
    if (['skills', 'comfyui-configs', 'text-provider-configs', 'image-provider-configs', 'runs'].includes(path)) return route.fulfill({ json: [] });
    if (path === 'generation-defaults') return route.fulfill({ json: { text: null, image: null, video: null } });
    return route.fulfill({ status: 404, json: { code: 'NOT_MOCKED', message: path, requestId: 'agent-e2e' } });
  });

  await page.goto('/auth/register');
  await page.getByLabel('显示名称').fill('Agent User');
  await page.getByLabel('邮箱').fill('agent@example.com');
  await page.getByLabel('密码').fill('password-123');
  await page.getByRole('button', { name: '创建账号' }).click();
  await page.goto('/projects/project-1/canvas');

  await page.getByRole('button', { name: 'Agent', exact: true }).click();
  await expect(page.getByRole('list', { name: '会话名称列表' })).toBeVisible();
  await page.getByRole('button', { name: '新建 Agent 对话' }).click();
  await page.getByLabel('Agent 任务').fill('构建一个三幕城市故事画布');
  await page.getByRole('button', { name: '开始编排' }).click();

  await expect(page.locator('.canvas-header').getByRole('button', { name: '停止 Agent' })).toBeVisible();
  await expect(page.getByRole('button', { name: '运行画布' })).toBeDisabled();
  await expect(page.locator('.palette-slot')).not.toHaveAttribute('inert');
  await expect(page.getByLabel('Agent SSE 状态')).toHaveCount(0);
  await expect(page.getByLabel('Agent 诊断')).toHaveCount(0);
  await expect(page.getByText('连接与事件诊断')).toHaveCount(0);
  await expect(page.getByLabel('Agent 进行中')).toContainText('等待你');
  await expect(page.getByLabel('Agent 主对话')).toContainText('我会先检查现有素材');
  await expect(page.getByLabel('Agent 主对话')).not.toContainText('现有素材可以支撑三幕主干。');
  await expect(page.getByLabel('Agent 主对话')).not.toContainText('agent.spawn');
  await expect(page.getByLabel('Agent 对齐问题')).toContainText('希望把城市故事拆到什么粒度');
  await expect(page.getByLabel('Agent 输入操作')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '用户作答：输入自己的回答' })).toBeVisible();
  await expect(page.getByLabel('自己回答')).toHaveCount(0);
  await page.getByRole('button', { name: /细致：每个镜头单独成节点/ }).click();
  await expect.poll(() => answerCount).toBe(1);
  const generatedCard = page.locator('.flow-card').filter({ hasText: '故事需求' });
  await expect(generatedCard).toBeVisible();
  await expect(generatedCard).toHaveClass(/agent-updated/);
  await expect(page.getByLabel('协作任务', { exact: true })).toContainText('素材核查');
  await expect(page.getByLabel('Agent 主对话')).not.toContainText('素材核查');
  await page.getByRole('button', { name: '定位协作任务' }).click();
  await page.getByRole('button', { name: '查看 素材核查 事实输出' }).click();
  await expect(page.getByText('事实输出')).toBeVisible();
  await page.getByText('查看完整任务说明').click();
  await expect(page.getByText('根据当前需求检查可用素材是否足够支撑三幕结构，并明确列出缺口。')).toBeVisible();
  await expect(page.getByText(/建议补充城市环境音/)).toBeVisible();
  await page.getByRole('button', { name: '返回执行轨迹' }).click();

  await page.reload();
  await expect(generatedCard).toBeVisible();
  await expect(page.locator('.canvas-header').getByRole('button', { name: '停止 Agent' })).toBeVisible();
  await expect(page.getByLabel('Agent 输入操作').getByRole('button', { name: '停止 Agent' })).toBeVisible();

  await page.getByLabel('补充 Agent 要求').fill('把节奏再紧凑一些');
  await page.getByRole('button', { name: '发送补充要求' }).click();
  await expect.poll(() => messageCount).toBe(1);

  await expect(page.getByRole('button', { name: '撤销本次修改' })).toBeVisible({ timeout: 6_000 });
  await expect(page.getByLabel('Agent 主对话')).toContainText('canvas.create');
  await expect(page.getByRole('button', { name: '运行画布' })).toBeEnabled();

  await page.getByRole('button', { name: '撤销本次修改' }).click();
  await expect(generatedCard).toHaveCount(0);
  await expect(page.getByRole('button', { name: '已撤销' })).toBeDisabled();
  await page.getByRole('button', { name: /返回会话列表：/ }).click();
  await expect(page.getByRole('list', { name: '会话名称列表' })).toBeVisible();
  await page.getByRole('button', { name: '新建 Agent 对话' }).click();
  await expect(page.getByLabel('Agent 任务')).toBeVisible();
  await expect(page.getByRole('button', { name: '返回会话列表：新建会话' })).toBeVisible();
});

test('keeps a long MV task workspace stable through child updates, details and new messages', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  let streamDelivered = false;
  let childUpdateRequested = false;
  let childUpdateDelivered = false;
  let messageRequested = false;
  let messageDelivered = false;
  const projectContext = { visualStyle: '', cameraLanguage: '', audioBaseline: '', qualityRules: '', negativePrompt: '', characters: [] };
  const project = { id: 'project-1', name: '夜行 · MV 制作', settingsRevision: 0, productionContext: projectContext, deletedAt: null, createdAt: now, updatedAt: now };
  const canvas = { id: 'canvas-1', projectId: 'project-1', name: 'MV 工作台', sortOrder: 0, revision: 0, productionContext: { location: '', geo: '', lighting: '', axis: '', ambience: '', characterIds: [] }, deletedAt: null, graph: emptyGraph(), updatedAt: now };
  const session = { id: 'session-mv', projectId: 'project-1', canvasId: 'canvas-1', title: '夜行 · 完整 MV 制作', status: 'RUNNING', prompt: '围绕夜晚城市与归途制作完整 MV，保持人物和色调一致。', startRevision: 0, startSettingsRevision: 0, finalRevision: null, finalSettingsRevision: null, lease: 1, brainType: 'codex', textProviderConfigId: null, modelId: 'codex-model', reasoningEffort: 'medium', warnings: [], errorCode: null, errorMessage: null, startedAt: now, finishedAt: null, undoneAt: null, createdAt: now, updatedAt: now };
  const initialEvents = [
    { seq: 1, type: 'session.status', payload: { status: 'RUNNING' } },
    { seq: 2, type: 'agent.started', payload: { role: 'subagent', agentId: 'music', name: '音乐与节奏', task: '按音乐段落安排全片剪辑节奏', input: { request: '使用上传的原曲，拆分主歌、副歌与间奏' } } },
    { seq: 3, type: 'agent.completed', payload: { role: 'subagent', agentId: 'music', name: '音乐与节奏', output: { title: '音乐段落与切镜节奏', summary: '已整理 6 个音乐段落，副歌逐步加快切镜。', beats: [{ title: '前奏', purpose: '建立夜晚城市的空间与方向' }, { title: '副歌', purpose: '人物走向灯光，切镜逐步加快' }] } } },
    { seq: 4, type: 'agent.started', payload: { role: 'subagent', agentId: 'continuity', name: '连续性设计', task: '统一主人公、衣着和城市夜景的视觉关系', input: { request: '主人公始终向前行走，保持同一件深色外套', taskPrompt: '逐段核对人物服装、光线方向与镜头衔接。' } } },
    { seq: 5, type: 'agent.completed', payload: { role: 'subagent', agentId: 'continuity', name: '连续性设计', output: { title: '人物与场景连续性方案', summary: '统一深色外套和暖色路灯，已明确每段的入镜方向。', artifactId: 'internal-artifact-continuity-001', recommendations: ['人物由左向右前进', '雨后路面的暖光贯穿全片'] } } },
    { seq: 6, type: 'agent.started', payload: { role: 'subagent', agentId: 'camera', name: '摄影与调度', task: '完成 12 个镜头的构图、运动和衔接', input: { request: '将节奏表转换为可执行的分镜' } } },
    { seq: 7, type: 'agent.progress', payload: { role: 'subagent', agentId: 'camera', name: '摄影与调度', message: '已整理 6/12 镜，正在补齐副歌的运动衔接' } },
    { seq: 8, type: 'agent.started', payload: { role: 'subagent', agentId: 'prompts', name: '生成提示词', task: '为已通过的镜头编写图像和视频提示词', input: { request: '复用人物参考，避免重复生成不变的场景' } } },
    { seq: 9, type: 'agent.progress', payload: { role: 'subagent', agentId: 'prompts', name: '生成提示词', message: '正在编写第一批镜头的生成说明' } },
    ...Array.from({ length: 120 }, (_, index) => ({ seq: index + 10, type: 'agent.message', payload: { role: 'director', text: `制作记录 ${index + 1}：已检查本批分镜的音乐节奏与画面连续性。` } })),
  ];
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace('/api/v1/', '');
    if (path === 'setup/status') return route.fulfill({ json: { state: 'READY', runtime: 'local', databaseKind: 'sqlite', storageKind: 'local', issue: null } });
    const user = { id: 'user-1', email: 'agent@example.com', displayName: 'Agent User', role: 'USER', createdAt: now };
    if (path === 'auth/register') return route.fulfill({ json: { accessToken: 'agent-access-token', user } });
    if (path === 'auth/me') return route.fulfill({ json: user });
    if (path === 'projects') return route.fulfill({ json: [project] });
    if (path === 'projects/project-1/canvases') { const { graph: _graph, ...summary } = canvas; return route.fulfill({ json: [summary] }); }
    if (path === 'projects/project-1/canvases/canvas-1' || path === 'projects/project-1/canvas') return route.fulfill({ json: canvas });
    if (path === 'projects/project-1/canvases/canvas-1/agent-sessions/active' || path === 'agent-sessions/session-mv') return route.fulfill({ json: session });
    if (path === 'projects/project-1/canvases/canvas-1/agent-sessions') return route.fulfill({ json: [session] });
    if (path === 'agent-sessions/session-mv/events') {
      if (!streamDelivered) { streamDelivered = true; return route.fulfill({ contentType: 'text/event-stream', body: initialEvents.map(eventFrame).join('') }); }
      await new Promise(resolve => setTimeout(resolve, 180));
      if (childUpdateRequested && !childUpdateDelivered) {
        childUpdateDelivered = true;
        return route.fulfill({ contentType: 'text/event-stream', body: eventFrame({ seq: 130, type: 'agent.progress', payload: { role: 'subagent', agentId: 'camera', name: '摄影与调度', message: '已整理 9/12 镜，正在核对结尾衔接' } }) });
      }
      if (messageRequested && !messageDelivered) {
        messageDelivered = true;
        return route.fulfill({ contentType: 'text/event-stream', body: eventFrame({ seq: 131, type: 'agent.message', payload: { role: 'director', text: '第一批镜头说明已就绪，可以继续生成。' } }) });
      }
      return route.fulfill({ contentType: 'text/event-stream', body: '' });
    }
    if (path === 'agent-providers/codex') return route.fulfill({ json: { state: 'CONNECTED', account: { email: 'agent@example.com', plan: 'test' }, login: null, preferences: { modelId: 'codex-model', reasoningEffort: 'medium' }, proxyUrl: null, issue: null } });
    if (path === 'assets') return route.fulfill({ json: { items: [], total: 0, page: 1, pageSize: 100 } });
    if (['skills', 'comfyui-configs', 'text-provider-configs', 'image-provider-configs', 'runs'].includes(path)) return route.fulfill({ json: [] });
    if (path === 'generation-defaults') return route.fulfill({ json: { text: null, image: null, video: null } });
    return route.fulfill({ status: 404, json: { code: 'NOT_MOCKED', message: path, requestId: 'agent-workspace-e2e' } });
  });
  await page.goto('/auth/register');
  await page.getByLabel('显示名称').fill('Agent User');
  await page.getByLabel('邮箱').fill('agent@example.com');
  await page.getByLabel('密码').fill('password-123');
  await page.getByRole('button', { name: '创建账号' }).click();
  await page.goto('/projects/project-1/canvas');
  await page.getByRole('button', { name: 'Agent', exact: true }).click();
  const scroll = page.locator('.agent-panel-scroll');
  await expect(page.getByLabel('Agent 主对话').locator('.agent-message')).toHaveCount(80);
  await page.getByRole('button', { name: '定位协作任务' }).click();
  await expect(page.getByLabel('协作任务', { exact: true })).toBeVisible();
  await expect.poll(() => scroll.evaluate(element => element.scrollTop)).toBe(0);
  childUpdateRequested = true;
  await expect(page.getByRole('button', { name: '查看 摄影与调度 实时过程' })).toContainText('已整理 9/12 镜');
  await expect.poll(() => scroll.evaluate(element => element.scrollTop)).toBe(0);
  await expect(page.getByLabel('协作任务', { exact: true }).getByRole('button')).toHaveCount(4);
  await expect(page.getByRole('button', { name: '定位协作任务' })).toBeVisible();
  await page.screenshot({ path: '/tmp/uvb-agent-panel.png' });
  const completedTask = page.getByRole('button', { name: '查看 连续性设计 事实输出' });
  await completedTask.scrollIntoViewIfNeeded();
  const previousScroll = await scroll.evaluate(element => element.scrollTop);
  await completedTask.click();
  await expect(page.getByLabel('任务结果')).toBeVisible();
  await expect(page.getByText('人物与场景连续性方案', { exact: true })).toBeVisible();
  await expect(page.getByText('internal-artifact-continuity-001', { exact: true })).not.toBeVisible();
  await expect(page.getByText('下一步', { exact: true })).toBeVisible();
  await page.screenshot({ path: '/tmp/uvb-agent-detail.png' });
  await page.getByRole('button', { name: '返回执行轨迹' }).click();
  await expect.poll(() => scroll.evaluate(element => element.scrollTop)).toBe(previousScroll);
  messageRequested = true;
  await expect(page.getByRole('button', { name: '查看最新对话' })).toBeVisible();
  await expect.poll(() => scroll.evaluate(element => element.scrollTop)).toBe(previousScroll);
  await page.getByRole('button', { name: '查看最新对话' }).click();
  await expect(page.getByText('第一批镜头说明已就绪，可以继续生成。', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '定位协作任务' }).click();
  await page.getByRole('button', { name: /查看更早的记录/ }).click();
  await expect(page.getByLabel('Agent 主对话').locator('.agent-message')).toHaveCount(121);
});
