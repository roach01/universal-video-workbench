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
      await new Promise((resolve) => setTimeout(resolve, 2_500));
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
  await expect(page.getByLabel('Agent 主对话')).toContainText('素材核查');
  await page.getByRole('button', { name: '查看 素材核查 事实输出' }).click();
  await expect(page.getByText('事实输出')).toBeVisible();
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
