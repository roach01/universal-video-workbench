import { expect, test } from '@playwright/test';
import { applyCanvasChanges, type CanvasCommitInput, type CanvasDto, type CanvasGraph, type ProjectDto } from '@uvb/contracts';

const now = '2026-09-02T08:00:00.000Z';
const emptyProjectContext = { visualStyle: '', cameraLanguage: '', audioBaseline: '', qualityRules: '', negativePrompt: '', characters: [] };
const emptySceneContext = { location: '', geo: '', lighting: '', axis: '', ambience: '', characterIds: [], locations: [], defaultLocationId: null };
const emptyGraph = (): CanvasGraph => ({ nodes: [], edges: [], groups: [], viewport: { x: 0, y: 0, zoom: 1 } });
const flowNode = (id: string) => `.react-flow__node[data-id="${id}"]`;

test('creates scenes, groups nodes and runs nodes without production variables', async ({ page }) => {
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
  const runRequests: Array<{ projectId: string; canvasId: string; mode: string; targetNodeId?: string; targetGroupId?: string }> = [];
  const runs: Array<Record<string, unknown>> = [];
  const runDetails = new Map<string, Record<string, unknown>>();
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
    const operationsMatch = path.match(/^projects\/project-1\/canvases\/(canvas-[^/]+)\/operations$/);
    if (operationsMatch && method === 'POST') {
      const current = scenes.get(operationsMatch[1]!)!;
      const input = request.postDataJSON() as CanvasCommitInput;
      const revision = current.revision + 1;
      updateScene({ ...current, graph: applyCanvasChanges(current.graph, input.changes), revision });
      return route.fulfill({ json: { requestId: input.requestId, baseRevision: current.revision, revision, changes: input.changes, idMap: {}, diagnostics: [] } });
    }
    if (/^projects\/project-1\/canvases\/canvas-[^/]+\/changes$/.test(path)) return route.fulfill({ json: [] });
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
      const body = request.postDataJSON() as (typeof runRequests)[number];
      runRequests.push(body);
      const run = {
        id: `run-${runRequests.length}`, projectId: body.projectId, canvasId: body.canvasId, mode: body.mode,
        targetNodeId: body.targetNodeId ?? null, targetGroupId: body.targetGroupId ?? null, status: 'SUCCEEDED', progress: 100, attempt: 1,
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
  await expect(page).toHaveURL(/\/projects$/);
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

  await expect(page.getByRole('button', { name: '制作设置', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'MV 工作台' })).toHaveCount(0);

  const canvas = page.locator('.react-flow__pane');
  const imagePaletteItem = page.locator('.palette-item').filter({ hasText: '图片生成' });
  await imagePaletteItem.dragTo(canvas, { targetPosition: { x: 200, y: 210 } });
  await imagePaletteItem.dragTo(canvas, { targetPosition: { x: 520, y: 210 } });
  await imagePaletteItem.dragTo(canvas, { targetPosition: { x: 840, y: 210 } });
  await expect(page.locator('.react-flow__node-workbench')).toHaveCount(3);
  await page.getByRole('button', { name: '自动整理', exact: true }).click();
  const nodeIds = await page.locator('.react-flow__node-workbench').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-id') ?? ''));
  [ungroupedNodeId, groupedNodeId] = nodeIds;
  const groupPeerNodeId = nodeIds[2]!;

  const renameNode = async (id: string, name: string) => {
    const card = page.locator(`${flowNode(id)} .flow-card`);
    await card.click({ position: { x: 8, y: 8 } });
    await card.getByTitle('点击修改节点名称').click();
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
  await expect(groupInspector).not.toContainText('共享变量');

  const groupedCard = page.locator(`${flowNode(groupedNodeId)} .flow-card`);
  await groupedCard.click();
  const inspector = page.locator('.node-inspector');
  await expect(inspector.getByText('制作变量', { exact: true })).toHaveCount(0);

  const ungroupedCard = page.locator(`${flowNode(ungroupedNodeId)} .flow-card`);
  await ungroupedCard.click();
  await inspector.getByRole('button', { name: '运行此节点' }).click();
  await groupedCard.click();
  await inspector.getByRole('button', { name: '运行此节点' }).click();
  await expect.poll(() => runRequests.map(({ canvasId, mode, targetNodeId }) => ({ canvasId, mode, targetNodeId }))).toEqual([
    { canvasId: 'canvas-2', mode: 'NODE', targetNodeId: ungroupedNodeId },
    { canvasId: 'canvas-2', mode: 'NODE', targetNodeId: groupedNodeId },
  ]);

  await expect(page.getByRole('button', { name: 'Agent', exact: true })).toHaveCount(0);
  await expect(inspector.getByRole('textbox', { name: '节点名称', exact: true })).toBeEditable();

  const submitted = async (message: string) => {
    const toast = page.getByRole('status').filter({ hasText: message });
    await expect(toast).toBeVisible();
    await expect(toast).toBeHidden();
  };
  await groupCard.hover({ position: { x: 18, y: 18 } });
  await expect(groupCard.getByRole('button', { name: '运行组“共享镜头”' })).toHaveCount(0);
  await groupCard.click({ position: { x: 18, y: 18 } });
  await groupCard.getByRole('button', { name: '运行组“共享镜头”' }).click();
  await expect.poll(() => runRequests.at(-1)).toEqual({ projectId: 'project-1', canvasId: 'canvas-2', mode: 'GROUP', targetGroupId: groupId });
  await submitted('分组已进入运行队列');
  await groupInspector.getByRole('button', { name: '运行组', exact: true }).click();
  await expect.poll(() => runRequests.filter(run => run.mode === 'GROUP').length).toBe(2);
  await submitted('分组已进入运行队列');
  await groupCard.click({ button: 'right', position: { x: 18, y: 18 } });
  await page.getByRole('menuitem', { name: '运行组' }).click();
  await expect.poll(() => runRequests.filter(run => run.mode === 'GROUP').length).toBe(3);
  await submitted('分组已进入运行队列');
  await groupCard.click({ position: { x: 18, y: 18 } });
  await page.keyboard.press('Control+Enter');
  await expect.poll(() => runRequests.filter(run => run.mode === 'GROUP').length).toBe(4);
  await submitted('分组已进入运行队列');
  await page.getByRole('button', { name: '运行画布', exact: true }).click();
  await expect.poll(() => runRequests.at(-1)).toEqual({ projectId: 'project-1', canvasId: 'canvas-2', mode: 'ALL' });
  await submitted('整张画布已进入运行队列');
  await canvas.click({ button: 'right', position: { x: 20, y: 100 } });
  await page.getByRole('menuitem', { name: '运行画布' }).click();
  await expect.poll(() => runRequests.filter(run => run.mode === 'ALL').length).toBe(2);
  await page.locator('.latest-run').click();
  await expect(page.getByRole('button', { name: '共享镜头 · 运行完成' }).first()).toBeVisible();
  await page.locator('.latest-run').click();
  await groupCard.click({ position: { x: 18, y: 18 } });
  await page.screenshot({ path: 'test-results/group-run-controls.png' });
});
