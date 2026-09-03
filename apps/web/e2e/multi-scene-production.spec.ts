import { expect, test } from '@playwright/test';
import type { AgentSessionDto, CanvasDto, CanvasGraph, ProjectDto } from '@uvb/contracts';

const now = '2026-09-02T08:00:00.000Z';
const emptyProjectContext = { visualStyle: '', cameraLanguage: '', audioBaseline: '', qualityRules: '', negativePrompt: '', characters: [] };
const emptySceneContext = { location: '', geo: '', lighting: '', axis: '', ambience: '', characterIds: [], locations: [], defaultLocationId: null };
const emptyGraph = (): CanvasGraph => ({ nodes: [], edges: [], groups: [], viewport: { x: 0, y: 0, zoom: 1 } });
const eventFrame = (event: { seq: number; type: string; payload: unknown }) => (
  `id: ${event.seq}\nevent: ${event.type}\ndata: ${JSON.stringify({ ...event, createdAt: now })}\n\n`
);
const flowNode = (id: string) => `.react-flow__node[data-id="${id}"]`;

test('creates a scene, compiles optional group inheritance, runs both node modes, and undoes four-scope Agent settings', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1600, height: 1000 });

  let project: ProjectDto = {
    id: 'project-1', name: '默认项目', settingsRevision: 0, productionContext: emptyProjectContext,
    deletedAt: null, createdAt: now, updatedAt: now,
  };
  const scenes = new Map<string, CanvasDto>([[
    'canvas-1',
    {
      id: 'canvas-1', projectId: project.id, name: '默认场景', sortOrder: 0, revision: 0,
      productionContext: emptySceneContext, deletedAt: null, graph: emptyGraph(), updatedAt: now,
    },
  ]]);
  const runRequests: Array<{ projectId: string; canvasId: string; mode: string; targetNodeId?: string }> = [];
  const runs: Array<Record<string, unknown>> = [];
  const runDetails = new Map<string, Record<string, unknown>>();
  let session: AgentSessionDto | null = null;
  let projectSnapshot: ProjectDto | null = null;
  let sceneSnapshot: CanvasDto | null = null;
  let agentStreamSent = false;
  let agentFinalRevision = 0;
  let agentFinalSettingsRevision = 0;
  let ungroupedNodeId = '';
  let groupedNodeId = '';
  let groupId = '';

  const updateScene = (scene: CanvasDto) => {
    scenes.set(scene.id, scene);
    return scene;
  };
  const summaries = () => [...scenes.values()]
    .filter((scene) => !scene.deletedAt)
    .sort((left, right) => left.sortOrder - right.sortOrder)
    .map(({ graph: _graph, ...summary }) => summary);
  const makeSession = (): AgentSessionDto => ({
    id: 'session-1', projectId: project.id, canvasId: 'canvas-2', title: '四层制作设置调整', status: 'QUEUED',
    prompt: '调整项目、场景、共享组和单节点制作设置', startRevision: scenes.get('canvas-2')?.revision ?? 0,
    startSettingsRevision: project.settingsRevision, finalRevision: null, finalSettingsRevision: null, lease: 1,
    brainType: 'codex', textProviderConfigId: null, modelId: 'codex-model', reasoningEffort: 'medium', warnings: [],
    errorCode: null, errorMessage: null, startedAt: null, finishedAt: null, undoneAt: null, createdAt: now, updatedAt: now,
  });

  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace('/api/v1/', '');
    const method = request.method();

    if (path === 'setup/status') return route.fulfill({ json: { state: 'READY', runtime: 'local', databaseKind: 'sqlite', storageKind: 'local', issue: null } });
    if (path === 'auth/register') return route.fulfill({ json: { accessToken: 'production-e2e-token', user: { id: 'user-1', email: 'director@example.com', displayName: 'Director', role: 'USER', createdAt: now } } });
    if (path === 'auth/refresh') return route.fulfill({ status: 401, json: { code: 'REFRESH_TOKEN_REQUIRED', message: 'no refresh session', requestId: 'refresh-e2e' } });
    if (path === 'auth/me') return route.fulfill({ json: { id: 'user-1', email: 'director@example.com', displayName: 'Director', role: 'USER', createdAt: now } });
    if (path === 'projects' && method === 'GET') return route.fulfill({ json: [project] });
    if (path === 'projects/project-1' && method === 'PATCH') {
      const body = request.postDataJSON() as { settingsRevision: number; name?: string; productionContext?: ProjectDto['productionContext'] };
      if (body.settingsRevision !== project.settingsRevision) return route.fulfill({ status: 409, json: { code: 'PROJECT_SETTINGS_REVISION_CONFLICT', message: 'revision conflict', requestId: 'project-conflict' } });
      project = {
        ...project,
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.productionContext !== undefined ? { productionContext: body.productionContext } : {}),
        settingsRevision: project.settingsRevision + 1,
        updatedAt: now,
      };
      return route.fulfill({ json: project });
    }
    if (path === 'projects/project-1/canvases' && method === 'GET') return route.fulfill({ json: summaries() });
    if (path === 'projects/project-1/canvases' && method === 'POST') {
      const created = updateScene({
        id: 'canvas-2', projectId: project.id, name: '新场景', sortOrder: 1, revision: 0,
        productionContext: emptySceneContext, deletedAt: null, graph: emptyGraph(), updatedAt: now,
      });
      return route.fulfill({ json: created });
    }
    const sceneMatch = path.match(/^projects\/project-1\/canvases\/(canvas-[^/]+)$/);
    if (sceneMatch && method === 'GET') return route.fulfill({ json: scenes.get(sceneMatch[1]!) });
    if (sceneMatch && method === 'PUT') {
      const current = scenes.get(sceneMatch[1]!)!;
      const body = request.postDataJSON() as { revision: number; graph: CanvasGraph };
      if (body.revision !== current.revision) return route.fulfill({ status: 409, json: { code: 'CANVAS_REVISION_CONFLICT', message: 'revision conflict', requestId: 'canvas-conflict' } });
      return route.fulfill({ json: updateScene({ ...current, revision: current.revision + 1, graph: body.graph, updatedAt: now }) });
    }
    const settingsMatch = path.match(/^projects\/project-1\/canvases\/(canvas-[^/]+)\/settings$/);
    if (settingsMatch && method === 'PATCH') {
      const current = scenes.get(settingsMatch[1]!)!;
      const body = request.postDataJSON() as { revision: number; name?: string; productionContext?: CanvasDto['productionContext'] };
      if (body.revision !== current.revision) return route.fulfill({ status: 409, json: { code: 'CANVAS_REVISION_CONFLICT', message: 'revision conflict', requestId: 'settings-conflict' } });
      const updated = updateScene({
        ...current,
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.productionContext !== undefined ? { productionContext: body.productionContext } : {}),
        revision: current.revision + 1,
        updatedAt: now,
      });
      return route.fulfill({ json: updated });
    }
    if (path === 'runs' && method === 'GET') return route.fulfill({ json: runs });
    if (path === 'runs' && method === 'POST') {
      const body = request.postDataJSON() as { projectId: string; canvasId: string; mode: string; targetNodeId?: string };
      runRequests.push(body);
      const run = {
        id: `run-${runRequests.length}`, projectId: body.projectId, canvasId: body.canvasId, mode: body.mode,
        targetNodeId: body.targetNodeId ?? null, status: 'SUCCEEDED', progress: 100, attempt: 1,
        errorCategory: null, errorMessage: null, diagnostic: null, createdAt: now, updatedAt: now,
      };
      runs.unshift(run);
      runDetails.set(String(run.id), {
        ...run,
        nodeRuns: [{
          id: `node-run-${runRequests.length}`, nodeId: body.targetNodeId, nodeType: 'generate.image', status: 'SUCCEEDED', attempt: 1,
          provider: 'mock', input: {}, output: {}, errorCategory: null, errorMessage: null, diagnostic: null,
          startedAt: now, finishedAt: now, updatedAt: now,
        }],
        artifacts: [],
      });
      return route.fulfill({ json: run });
    }
    const runMatch = path.match(/^runs\/(run-\d+)$/);
    if (runMatch && method === 'GET') return route.fulfill({ json: runDetails.get(runMatch[1]!) });
    if (path === 'agent-providers/codex' && method === 'GET') return route.fulfill({ json: {
      state: 'CONNECTED', account: { email: 'director@example.com', plan: 'test' }, login: null,
      preferences: { modelId: 'codex-model', reasoningEffort: 'medium' }, proxyUrl: null, issue: null,
    } });
    if (path === 'projects/project-1/canvases/canvas-2/agent-sessions/active') {
      const active = session && ['QUEUED', 'PLANNING', 'RUNNING', 'REVIEWING', 'STOPPING'].includes(session.status);
      return route.fulfill({ json: active ? session : null });
    }
    if (path === 'projects/project-1/canvases/canvas-1/agent-sessions/active') return route.fulfill({ json: null });
    if (path === 'projects/project-1/canvases/canvas-1/agent-sessions' && method === 'GET') return route.fulfill({ json: [] });
    if (path === 'projects/project-1/canvases/canvas-2/agent-sessions' && method === 'GET') return route.fulfill({ json: session ? [session] : [] });
    if (path === 'projects/project-1/canvases/canvas-2/agent-sessions' && method === 'POST') {
      projectSnapshot = structuredClone(project);
      sceneSnapshot = structuredClone(scenes.get('canvas-2')!);
      session = makeSession();
      return route.fulfill({ json: session });
    }
    if (path === 'agent-sessions/session-1/events') {
      if (agentStreamSent) return route.fulfill({ status: 200, contentType: 'text/event-stream', body: '' });
      agentStreamSent = true;
      project = {
        ...project,
        name: 'Agent 短剧工程',
        settingsRevision: project.settingsRevision + 1,
        productionContext: { ...project.productionContext, visualStyle: 'Agent 霓虹写实风格' },
        updatedAt: now,
      };
      const current = structuredClone(scenes.get('canvas-2')!);
      const group = current.graph.groups.find((item) => item.id === groupId)!;
      const node = current.graph.nodes.find((item) => item.id === groupedNodeId)!;
      group.name = 'Agent 共享镜头';
      group.productionContext = { ...(group.productionContext ?? {}), camera: '手持跟拍' };
      node.name = 'Agent 追逐镜头';
      node.productionContext = { ...(node.productionContext ?? {}), action: '沿天台边缘急跑' };
      current.name = 'Agent 雨夜天台';
      current.productionContext = {
        ...current.productionContext,
        location: '雨夜天台',
        locations: current.productionContext.locations.map((location) => (
          location.id === current.productionContext.defaultLocationId ? { ...location, location: '雨夜天台' } : location
        )),
      };
      current.revision += 3;
      updateScene(current);
      agentFinalRevision = current.revision;
      agentFinalSettingsRevision = project.settingsRevision;
      const events = [
        { seq: 1, type: 'session.status', payload: { status: 'RUNNING' } },
        { seq: 2, type: 'production.updated', payload: { scope: 'project', settingsRevision: project.settingsRevision } },
        { seq: 3, type: 'production.updated', payload: { scope: 'scene', revision: current.revision - 2 } },
        { seq: 4, type: 'production.updated', payload: { scope: 'group', targetId: groupId, revision: current.revision - 1 } },
        { seq: 5, type: 'production.updated', payload: { scope: 'node', targetId: groupedNodeId, revision: current.revision } },
        { seq: 6, type: 'agent.completed', payload: { role: 'director', status: 'completed', output: '四层制作设置已更新。' } },
        { seq: 7, type: 'session.status', payload: { status: 'SUCCEEDED', finalRevision: current.revision, finalSettingsRevision: project.settingsRevision, warnings: [] } },
      ];
      return route.fulfill({ status: 200, contentType: 'text/event-stream', body: events.map(eventFrame).join('') });
    }
    if (path === 'agent-sessions/session-1' && method === 'GET') {
      if (agentStreamSent && session && session.status !== 'SUCCEEDED') {
        session = {
          ...session, status: 'SUCCEEDED', finalRevision: agentFinalRevision, finalSettingsRevision: agentFinalSettingsRevision,
          startedAt: now, finishedAt: now, updatedAt: now,
        };
      }
      return route.fulfill({ json: session });
    }
    if (path === 'agent-sessions/session-1/undo' && method === 'POST') {
      const restoredProject = structuredClone(projectSnapshot!);
      project = { ...restoredProject, settingsRevision: project.settingsRevision + 1, updatedAt: now };
      const restoredScene = structuredClone(sceneSnapshot!);
      const canvas = updateScene({ ...restoredScene, revision: scenes.get('canvas-2')!.revision + 1, updatedAt: now });
      session = { ...session!, undoneAt: now, updatedAt: now };
      return route.fulfill({ json: {
        session,
        project: { settingsRevision: project.settingsRevision, name: project.name, productionContext: project.productionContext },
        canvas: { revision: canvas.revision, name: canvas.name, productionContext: canvas.productionContext, graph: canvas.graph },
      } });
    }
    if (path === 'assets') return route.fulfill({ json: { items: [], total: 0, page: 1, pageSize: 100 } });
    if (path === 'asset-folders') return route.fulfill({ json: [] });
    if (['skills', 'comfyui-configs', 'text-provider-configs', 'image-provider-configs'].includes(path)) return route.fulfill({ json: [] });
    if (path === 'generation-defaults') return route.fulfill({ json: { text: null, image: null, video: null } });
    return route.fulfill({ status: 404, json: { code: 'NOT_MOCKED', message: `${method} ${path}`, requestId: 'production-e2e' } });
  });

  await page.goto('/auth/register');
  await page.getByLabel('显示名称').fill('Director');
  await page.getByLabel('邮箱').fill('director@example.com');
  await page.getByLabel('密码').fill('password-123');
  await page.getByRole('button', { name: '创建账号' }).click();
  await page.goto('/projects/project-1/canvases/canvas-1');

  await page.getByRole('button', { name: '默认项目', exact: true }).click();
  await page.getByLabel('修改项目名称').fill('短剧工程');
  await page.getByLabel('修改项目名称').press('Enter');
  await expect(page.getByRole('button', { name: '短剧工程', exact: true })).toBeVisible();

  await page.getByRole('button', { name: '选择场景' }).click();
  await page.getByRole('button', { name: '新建场景' }).click();
  await expect(page).toHaveURL(/\/projects\/project-1\/canvases\/canvas-2$/);
  await page.getByRole('button', { name: '新场景', exact: true }).click();
  await page.getByLabel('修改场景名称').fill('天台');
  await page.getByLabel('修改场景名称').press('Enter');
  await expect(page.getByRole('button', { name: '天台', exact: true })).toBeVisible();

  await page.getByRole('button', { name: '制作设置', exact: true }).click();
  const settingsDialog = page.getByRole('dialog', { name: '制作设置' });
  const visualStyleField = settingsDialog.getByRole('textbox', { name: '视觉风格', exact: true });
  expect(await visualStyleField.evaluate((element) => getComputedStyle(element).resize)).toBe('none');
  await visualStyleField.fill('低饱和电影写实');
  await page.getByRole('button', { name: '保存项目设置' }).click();
  await page.getByRole('button', { name: '制作设置', exact: true }).click();
  await page.getByRole('button', { name: '画布设置' }).click();
  await settingsDialog.getByLabel('添加地点', { exact: true }).click();
  await settingsDialog.getByRole('textbox', { name: '地点描述', exact: true }).fill('城市天台');
  await page.getByRole('button', { name: '保存画布设置' }).click();

  const canvas = page.locator('.react-flow__pane');
  const imagePaletteItem = page.locator('.palette-item').filter({ hasText: '图生图' });
  await imagePaletteItem.dragTo(canvas, { targetPosition: { x: 200, y: 210 } });
  await imagePaletteItem.dragTo(canvas, { targetPosition: { x: 520, y: 210 } });
  await imagePaletteItem.dragTo(canvas, { targetPosition: { x: 840, y: 210 } });
  await expect(page.locator('.react-flow__node-workbench')).toHaveCount(3);
  const nodeIds = await page.locator('.react-flow__node-workbench').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-id') ?? ''));
  [ungroupedNodeId, groupedNodeId] = nodeIds;
  const groupPeerNodeId = nodeIds[2]!;

  const renameNode = async (id: string, name: string) => {
    const card = page.locator(`${flowNode(id)} .flow-card`);
    await card.hover();
    await card.getByRole('button', { name: '修改节点名称' }).click();
    const input = card.getByRole('textbox', { name: '修改节点名称' });
    await input.fill(name);
    await input.press('Enter');
    await expect(card.getByRole('button', { name, exact: true })).toBeVisible();
  };
  await renameNode(ungroupedNodeId, '独立镜头');
  await renameNode(groupedNodeId, '继承镜头');
  await renameNode(groupPeerNodeId, '组内辅助镜头');

  await page.locator(flowNode(groupedNodeId)).click();
  await page.locator(flowNode(groupPeerNodeId)).click({ modifiers: ['Shift'] });
  await page.getByRole('button', { name: '打组', exact: true }).click();
  const groupNode = page.locator('.react-flow__node-group');
  await expect(groupNode).toHaveCount(1);
  groupId = (await groupNode.getAttribute('data-id'))!;
  const groupCard = groupNode.locator('.flow-group');
  await groupCard.hover({ position: { x: 18, y: 18 } });
  await groupCard.getByRole('button', { name: '修改分组名称' }).click();
  await page.getByLabel('修改分组名称').fill('共享镜头');
  await page.getByLabel('修改分组名称').press('Enter');
  await groupCard.click({ position: { x: 18, y: 18 } });
  const groupInspector = page.locator('.group-inspector');
  await groupInspector.getByLabel('机位').fill('固定机位');
  await expect.poll(() => scenes.get('canvas-2')?.graph.groups.find((group) => group.id === groupId)?.productionContext?.camera).toBe('固定机位');

  const groupedCard = page.locator(`${flowNode(groupedNodeId)} .flow-card`);
  await groupedCard.click();
  const inspector = page.locator('.node-inspector');
  await expect(inspector.locator('.production-source-map span').filter({ hasText: 'camera' })).toContainText('组');
  await expect(inspector.locator('.compiled-production-preview')).toContainText('机位：固定机位');
  await inspector.getByRole('textbox', { name: /^动作/ }).fill('回头奔跑');
  await expect.poll(() => scenes.get('canvas-2')?.graph.nodes.find((node) => node.id === groupedNodeId)?.productionContext?.action).toBe('回头奔跑');

  const ungroupedCard = page.locator(`${flowNode(ungroupedNodeId)} .flow-card`);
  await ungroupedCard.click();
  await inspector.getByLabel('对白').fill('无对白');
  await inspector.getByRole('button', { name: '运行此节点' }).click();
  await groupedCard.click();
  await inspector.getByRole('button', { name: '运行此节点' }).click();
  await expect.poll(() => runRequests.map(({ canvasId, mode, targetNodeId }) => ({ canvasId, mode, targetNodeId }))).toEqual([
    { canvasId: 'canvas-2', mode: 'NODE', targetNodeId: ungroupedNodeId },
    { canvasId: 'canvas-2', mode: 'NODE', targetNodeId: groupedNodeId },
  ]);

  await page.getByRole('button', { name: 'Agent', exact: true }).click();
  await page.getByRole('button', { name: '新建 Agent 对话' }).click();
  await page.getByLabel('Agent 任务').fill('调整项目、场景、共享组和单节点制作设置');
  await page.getByRole('button', { name: '开始编排' }).click();
  await expect(page.getByRole('button', { name: '撤销本次修改' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Agent 短剧工程', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Agent 雨夜天台', exact: true })).toBeVisible();

  await page.getByRole('button', { name: '配置', exact: true }).click();
  await expect(page.locator('.flow-group')).toContainText('Agent 共享镜头');
  const agentNodeCard = page.locator(`${flowNode(groupedNodeId)} .flow-card`);
  await expect(agentNodeCard.getByRole('button', { name: 'Agent 追逐镜头', exact: true })).toBeVisible();
  await agentNodeCard.click();
  await expect(inspector.getByRole('textbox', { name: /^动作/ })).toHaveValue('沿天台边缘急跑');
  await expect(inspector.locator('.compiled-production-preview')).toContainText('视觉风格：Agent 霓虹写实风格');
  await expect(inspector.locator('.compiled-production-preview')).toContainText('地点：雨夜天台');

  await page.getByRole('button', { name: 'Agent', exact: true }).click();
  await page.getByRole('button', { name: '撤销本次修改' }).click();
  await expect(page.getByRole('button', { name: '短剧工程', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '天台', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '配置', exact: true }).click();
  await expect(page.locator('.flow-group')).toContainText('共享镜头');
  const restoredNodeCard = page.locator(`${flowNode(groupedNodeId)} .flow-card`);
  await expect(restoredNodeCard.getByRole('button', { name: '继承镜头', exact: true })).toBeVisible();
  await restoredNodeCard.click();
  await expect(inspector.getByRole('textbox', { name: /^动作/ })).toHaveValue('回头奔跑');
  await expect(inspector.locator('.compiled-production-preview')).toContainText('机位：固定机位');
  await expect(inspector.locator('.compiled-production-preview')).toContainText('视觉风格：低饱和电影写实');
  await expect(inspector.locator('.compiled-production-preview')).toContainText('地点：城市天台');
});
