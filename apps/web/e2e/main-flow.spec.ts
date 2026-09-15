import { expect, test, type Locator, type Page } from '@playwright/test';
import { applyCanvasChanges, canvasGraphSchema, compileComfyUiWorkflowTemplate, type CanvasCommitInput } from '@uvb/contracts';

const flowNode = (card: Locator) => card.locator('xpath=ancestor::*[contains(concat(" ", normalize-space(@class), " "), " react-flow__node ")][1]');
const flowNodeId = (card: Locator) => flowNode(card).getAttribute('data-id');
const flowHandle = (card: Locator, type: 'source' | 'target') => flowNode(card).locator(`.react-flow__handle.${type}`);
const waitForBoundsToSettle = async (...locators: Locator[]) => {
  let previousBounds = '';
  let stableSamples = 0;
  await expect.poll(async () => {
    const boxes = await Promise.all(locators.map((locator) => locator.boundingBox()));
    const bounds = JSON.stringify(boxes.map((box) => box && [box.x, box.y, box.width, box.height].map((value) => Math.round(value * 10) / 10)));
    stableSamples = bounds === previousBounds ? stableSamples + 1 : 0;
    previousBounds = bounds;
    return boxes.every(Boolean) && stableSamples >= 2;
  }, { intervals: [60, 80, 100], timeout: 5_000 }).toBe(true);
};
const connectFlowNodes = async (page: Page, sourceCard: Locator, targetCard: Locator) => {
  const sourceHandle = flowHandle(sourceCard, 'source');
  const targetHandle = flowHandle(targetCard, 'target');
  const isTopHitTarget = (handle: Locator) => handle.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2) === element;
  });
  await expect.poll(async () => [await isTopHitTarget(sourceHandle), await isTopHitTarget(targetHandle)]).toEqual([true, true]);
  await waitForBoundsToSettle(sourceHandle, targetHandle);
  const source = await sourceHandle.boundingBox();
  const target = await targetHandle.boundingBox();
  if (!source || !target) throw new Error('连接手柄不可见');
  const sourcePoint = { x: source.x + source.width / 2, y: source.y + source.height / 2 };
  const targetPoint = { x: target.x + target.width / 2, y: target.y + target.height / 2 };
  await page.mouse.move(sourcePoint.x, sourcePoint.y);
  await page.mouse.down();
  await page.mouse.move(sourcePoint.x + 24, sourcePoint.y, { steps: 4 });
  await page.mouse.move(targetPoint.x - 24, targetPoint.y, { steps: 12 });
  await page.mouse.move(targetPoint.x, targetPoint.y, { steps: 4 });
  await page.mouse.up();
};

test('registers, uses history routes, organizes assets and drags nodes and files onto a project canvas', async ({ page, context }) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 1600, height: 1000 });
  const now = new Date().toISOString();
  const emptyProjectContext = { visualStyle: '', cameraLanguage: '', audioBaseline: '', qualityRules: '', negativePrompt: '', characters: [] };
  const emptySceneContext = { location: '', geo: '', lighting: '', axis: '', ambience: '', characterIds: [] };
  const projects = [{ id: 'project-1', name: '默认项目', settingsRevision: 0, productionContext: emptyProjectContext, deletedAt: null, createdAt: now, updatedAt: now }];
  const folders = [
    { id: 'folder-image', kind: 'image', name: '图片', createdAt: now, updatedAt: now },
    { id: 'folder-audio', kind: 'audio', name: '音频', createdAt: now, updatedAt: now },
    { id: 'folder-video', kind: 'video', name: '视频', createdAt: now, updatedAt: now },
  ];
  const comfyUiConfigs: Array<Record<string, unknown>> = [];
  const textProviderConfigs = [{
    id: 'text-config-1', name: 'DeepSeek', kind: 'deepseek', baseUrl: 'https://api.deepseek.com', apiKeyHint: '••••1234',
    models: [{ id: 'deepseek-v4-flash', source: 'discovered', supportsVision: false }], modelsFetchedAt: now, createdAt: now, updatedAt: now,
  }];
  const skills = [{
    id: 'skill-1',
    name: '分镜润色',
    description: '把图片、音频、视频和文本引用整理成可执行分镜，并保留创作意图与镜头节奏要求',
    enabled: true,
    versions: [{ id: 'skill-version-1', version: '1.0.0' }],
  }];
  const assets: Array<Record<string, unknown>> = [];
  const pendingAssets = new Map<string, Record<string, unknown>>();
  const runs: Array<Record<string, unknown>> = [];
  const runDetails = new Map<string, Record<string, unknown>>();
  const canvases = new Map<string, {
    id: string; projectId: string; name: string; sortOrder: number; revision: number;
    productionContext: typeof emptySceneContext; deletedAt: null; graph: Record<string, unknown>; updatedAt: string;
  }>();
  const ensureCanvas = (projectId: string) => {
    const current = canvases.get(projectId);
    if (current) return current;
    const created = {
      id: `canvas-${projectId}`, projectId, name: '默认场景', sortOrder: 0, revision: 0,
      productionContext: emptySceneContext, deletedAt: null,
      graph: { nodes: [], edges: [], groups: [], viewport: { x: 0, y: 0, zoom: 1 } }, updatedAt: now,
    };
    canvases.set(projectId, created);
    return created;
  };
  ensureCanvas('project-1');
  let assetSequence = 0;
  let refreshSessionAvailable = false;
  let refreshCalls = 0;

  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace('/api/v1/', '');
    if (path === 'setup/status') return route.fulfill({ json: { state: 'READY', runtime: 'local', databaseKind: 'sqlite', storageKind: 'local', issue: null } });
    if (path === 'auth/register') {
      refreshSessionAvailable = true;
      return route.fulfill({ json: { accessToken: 'access-token', user: { id: 'user-1', email: 'creator@example.com', displayName: 'Creator', role: 'USER', createdAt: now } } });
    }
    if (path === 'auth/refresh') {
      refreshCalls += 1;
      if (!refreshSessionAvailable) return route.fulfill({ status: 401, json: { code: 'REFRESH_TOKEN_REQUIRED', message: '登录状态已失效', requestId: 'request-refresh' } });
      return route.fulfill({ json: { accessToken: 'refreshed-access-token', user: { id: 'user-1', email: 'creator@example.com', displayName: 'Creator', role: 'USER', createdAt: now } } });
    }
    if (request.headers()['authorization'] === 'Bearer expired-access-token') {
      return route.fulfill({ status: 401, json: { code: 'INVALID_ACCESS_TOKEN', message: '访问令牌已过期', requestId: 'request-expired' } });
    }
    if (path === 'auth/me') return route.fulfill({ json: { id: 'user-1', email: 'creator@example.com', displayName: 'Creator', role: 'USER', createdAt: now } });
    if (path === 'projects' && request.method() === 'GET') return route.fulfill({ json: projects });
    if (path === 'projects' && request.method() === 'POST') {
      const body = request.postDataJSON();
      const project = { id: `project-${projects.length + 1}`, name: body.name, settingsRevision: 0, productionContext: emptyProjectContext, deletedAt: null, createdAt: now, updatedAt: now };
      projects.push(project);
      ensureCanvas(project.id);
      return route.fulfill({ json: project });
    }
    if (/^projects\/[^/]+\/canvases$/.test(path) && request.method() === 'GET') {
      const projectId = path.split('/')[1]!;
      const { graph: _graph, ...summary } = ensureCanvas(projectId);
      return route.fulfill({ json: [summary] });
    }
    const operationsMatch = path.match(/^projects\/([^/]+)\/canvases\/([^/]+)\/operations$/);
    if (operationsMatch && request.method() === 'POST') {
      const current = ensureCanvas(operationsMatch[1]!);
      const input = request.postDataJSON() as CanvasCommitInput;
      const revision = current.revision + 1;
      canvases.set(operationsMatch[1]!, { ...current, graph: applyCanvasChanges(canvasGraphSchema.parse(current.graph), input.changes), revision });
      return route.fulfill({ json: { requestId: input.requestId, baseRevision: current.revision, revision, changes: input.changes, idMap: {}, diagnostics: [] } });
    }
    if (/^projects\/[^/]+\/canvases\/[^/]+\/changes$/.test(path)) return route.fulfill({ json: [] });
    const canvasMatch = path.match(/^projects\/([^/]+)\/canvases\/([^/]+)$/);
    if (canvasMatch && request.method() === 'GET') return route.fulfill({ json: ensureCanvas(canvasMatch[1]!) });
    if (canvasMatch && request.method() === 'PUT') {
      const current = ensureCanvas(canvasMatch[1]!);
      const body = request.postDataJSON();
      const saved = { ...current, revision: body.revision + 1, graph: body.graph, updatedAt: now };
      canvases.set(canvasMatch[1]!, saved);
      return route.fulfill({ json: saved });
    }
    if (/^projects\/[^/]+\/canvas$/.test(path) && request.method() === 'GET') {
      const projectId = path.split('/')[1]!;
      return route.fulfill({ json: ensureCanvas(projectId) });
    }
    if (/^projects\/[^/]+\/canvas$/.test(path) && request.method() === 'PUT') {
      const projectId = path.split('/')[1]!;
      const current = ensureCanvas(projectId);
      const body = request.postDataJSON();
      const saved = { ...current, revision: body.revision + 1, graph: body.graph, updatedAt: now };
      canvases.set(projectId, saved);
      return route.fulfill({ json: saved });
    }
    if (path === 'asset-folders' && request.method() === 'GET') return route.fulfill({ json: folders });
    if (path === 'assets' && request.method() === 'GET') return route.fulfill({ json: { items: assets.map(asset => ({ ...asset, accessUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=' })), total: assets.length, page: 1, pageSize: 100 } });
    if (path === 'assets/upload-intents') {
      const body = request.postDataJSON();
      const id = `asset-${++assetSequence}`;
      const asset = { id, kind: body.kind, status: 'UPLOADING', originalName: body.fileName, mimeType: body.mimeType, size: String(body.size), folderId: body.folderId ?? 'folder-image', sourceProjectId: body.projectId ?? null, sourceType: 'UPLOAD', createdAt: now };
      pendingAssets.set(id, asset);
      return route.fulfill({ json: { asset, uploadUrl: `http://127.0.0.1:55100/mock-upload/${id}`, requiredHeaders: { 'Content-Type': body.mimeType } } });
    }
    const completeMatch = path.match(/^assets\/(asset-\d+)\/complete$/);
    if (completeMatch) {
      const asset = { ...pendingAssets.get(completeMatch[1]!), status: 'READY' };
      assets.push(asset);
      return route.fulfill({ json: asset });
    }
    if (/^assets\/asset-\d+\/url$/.test(path)) return route.fulfill({ json: { url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=' } });
    if (/^assets\/[^/]+\/download-url$/.test(path)) return route.fulfill({ json: { url: 'http://127.0.0.1:55100/mock-download/artifact' } });
    if (path === 'runs/artifacts/archive-url' && request.method() === 'GET') return route.fulfill({ json: { url: 'http://127.0.0.1:55100/mock-download/archive', expiresIn: 300 } });
    if (path === 'comfyui-configs' && request.method() === 'GET') return route.fulfill({ json: comfyUiConfigs });
    if (path === 'text-provider-configs' && request.method() === 'GET') return route.fulfill({ json: textProviderConfigs });
    if (path === 'image-provider-configs' && request.method() === 'GET') return route.fulfill({ json: [] });
    if (path === 'generation-defaults' && request.method() === 'GET') return route.fulfill({ json: { text: null, image: null, video: null } });
    if (path === 'video-integrations/status') return route.fulfill({ json: [{ provider: 'libtv', available: true, message: 'LibTV CLI 已登录' }] });
    if (path === 'video-integrations/scail/config') return route.fulfill({ json: { baseUrl: 'http://127.0.0.1:8000', enabled: false, hasToken: false } });
    if (path === 'video-integrations/libtv/models') return route.fulfill({ json: [{ id: 'star-video2.5', name: 'Seedance 2.5' }] });
    if (path === 'video-integrations/libtv/model') return route.fulfill({ json: { id: 'star-video2.5', name: 'Seedance 2.5', modes: ['text2video', 'image2video'], fields: {} } });
    if (path === 'video-integrations/libtv/quote') return route.fulfill({ json: { amount: null, unit: 'credits', message: '提交时确认积分' } });
    if (path === 'comfyui-configs' && request.method() === 'POST') {
      const body = request.postDataJSON();
      const config = { id: `cfg-${comfyUiConfigs.length + 1}`, ...body, template: compileComfyUiWorkflowTemplate(body.workflow), createdAt: now, updatedAt: now };
      comfyUiConfigs.push(config);
      return route.fulfill({ json: config });
    }
    if (path === 'skills') return route.fulfill({ json: skills });
    if (path === 'runs' && request.method() === 'GET') return route.fulfill({ json: runs });
    const runDetailMatch = path.match(/^runs\/(run-\d+)$/);
    if (runDetailMatch && request.method() === 'GET') return route.fulfill({ json: runDetails.get(runDetailMatch[1]!) });
    const retryRunMatch = path.match(/^runs\/(run-\d+)\/retry$/);
    if (retryRunMatch && request.method() === 'POST') {
      const detail = runDetails.get(retryRunMatch[1]!);
      if (detail) Object.assign(detail, { status: 'QUEUED', progress: 0, errorCategory: null, errorMessage: null, diagnostic: null, updatedAt: now });
      const run = runs.find((item) => item.id === retryRunMatch[1]);
      if (run) Object.assign(run, { status: 'QUEUED', progress: 0, errorCategory: null, errorMessage: null, diagnostic: null, updatedAt: now });
      return route.fulfill({ json: detail });
    }
    if (path === 'runs' && request.method() === 'POST') {
      const body = request.postDataJSON();
      const run = { id: `run-${runs.length + 1}`, projectId: body.projectId, canvasId: body.canvasId, mode: body.mode, targetNodeId: body.targetNodeId ?? null, status: 'QUEUED', progress: 0, attempt: 1, errorCategory: null, errorMessage: null, diagnostic: null, createdAt: now, updatedAt: now };
      runs.unshift(run);
      const graph = canvases.get(body.projectId)?.graph as { nodes?: Array<{ id: string; type: string }> } | undefined;
      const selectedNodes = body.mode === 'ALL' ? graph?.nodes ?? [] : (graph?.nodes ?? []).filter((node) => node.id === body.targetNodeId);
      runDetails.set(run.id, {
        ...run,
        nodeRuns: selectedNodes.map((node) => ({ id: `node-run-${node.id}`, nodeId: node.id, nodeType: node.type, status: 'WAITING', attempt: 1, provider: null, input: null, output: null, errorCategory: null, errorMessage: null, diagnostic: null, startedAt: null, finishedAt: null, updatedAt: now })),
        artifacts: [],
      });
      return route.fulfill({ json: run });
    }
    return route.fulfill({ status: 204 });
  });
  await page.route('**/mock-upload/**', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 180));
    await route.fulfill({ status: 200, headers: { ETag: 'test-etag' } });
  });
  await page.route('**/mock-image/**', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    await route.fulfill({
      status: 200,
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="300" viewBox="0 0 200 300"><rect width="200" height="300" fill="#b9c8bf"/></svg>',
    });
  });
  await page.route('**/mock-download/**', async (route) => {
    const archive = route.request().url().endsWith('/archive');
    await route.fulfill(archive
      ? { status: 200, contentType: 'application/zip', headers: { 'Content-Disposition': "attachment; filename*=UTF-8''%E9%BB%98%E8%AE%A4%E5%9C%BA%E6%99%AF-%E5%85%A8%E9%83%A8%E4%BA%A7%E7%89%A9.zip" }, body: Buffer.from('zip-content') }
      : { status: 200, contentType: 'image/png', headers: { 'Content-Disposition': 'attachment; filename="artifact.png"' }, body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64') });
  });

  await page.goto('/auth/register');
  await page.getByLabel('显示名称').fill('Creator');
  await page.getByLabel('邮箱').fill('creator@example.com');
  await page.getByLabel('密码').fill('password-123');
  await page.getByRole('button', { name: '创建账号' }).click();
  await expect(page).toHaveURL(/\/projects$/);
  await expect(page.getByRole('heading', { name: '项目', exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('uvb-session') ?? '{}')?.state?.accessToken)).toBe('access-token');

  await page.evaluate(() => {
    const session = JSON.parse(localStorage.getItem('uvb-session') ?? '{}') as { state?: { accessToken?: string | null } };
    if (session.state) session.state.accessToken = 'expired-access-token';
    localStorage.setItem('uvb-session', JSON.stringify(session));
  });
  await page.reload();
  await expect(page.getByRole('heading', { name: '项目', exact: true })).toBeVisible();
  await expect.poll(() => refreshCalls).toBe(2);
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('uvb-session') ?? '{}')?.state?.accessToken)).toBe('refreshed-access-token');

  await page.evaluate(() => {
    const session = JSON.parse(localStorage.getItem('uvb-session') ?? '{}') as { state?: { accessToken?: string | null } };
    if (session.state) session.state.accessToken = null;
    localStorage.setItem('uvb-session', JSON.stringify(session));
  });
  await page.reload();
  await expect(page.getByRole('heading', { name: '项目', exact: true })).toBeVisible();
  await expect.poll(() => refreshCalls).toBe(3);

  await page.getByRole('link', { name: '设置' }).click();
  await expect(page).toHaveURL(/\/settings$/);
  await expect(page.getByRole('heading', { name: '系统设置' })).toBeVisible();
  await page.getByRole('button', { name: '新增 ComfyUI' }).click();
  await page.getByLabel('Workflow JSON').fill('{"1":{"class_type":"SaveVideo","inputs":{}}}');
  await page.getByLabel('服务器地址').fill('http://127.0.0.1:8189');
  await page.getByLabel('名称').fill('4090 工作站');
  await expect(page.getByLabel('名称')).toHaveValue('4090 工作站');
  await page.getByRole('button', { name: '保存配置' }).click();
  await expect(page.locator('.comfy-config-card').filter({ hasText: '4090 工作站' })).toBeVisible();
  await page.getByRole('link', { name: '项目' }).click();

  await page.getByRole('button', { name: '新建项目' }).click();
  await page.getByPlaceholder('例如：秋季品牌短片').fill('第二项目');
  await page.getByRole('button', { name: '创建并进入' }).click();
  await expect(page).toHaveURL(/\/projects\/project-2\/canvases\/canvas-project-2$/);
  await expect(page.getByText('第二项目', { exact: true })).toBeVisible();
  const artifactDownload = page.getByRole('button', { name: '下载画布全部产物' });
  await expect(artifactDownload).toBeVisible();
  const archiveDownload = page.waitForEvent('download');
  await artifactDownload.click();
  expect((await archiveDownload).suggestedFilename()).toBe('默认场景-全部产物.zip');
  await expect(page.getByText('产物压缩包已开始下载')).toBeVisible();

  await page.getByRole('link', { name: '返回项目列表' }).click();
  await page.getByRole('link', { name: '素材' }).click();
  await expect(page).toHaveURL(/\/assets$/);
  await expect(page.locator('.portal-rail')).toHaveCSS('transform', 'none');
  await expect(page.getByText('图片', { exact: true }).first()).toBeVisible();
  const libraryTransfer = await page.evaluateHandle(() => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(['audio-data'], 'voice.mp3', { type: 'audio/mpeg' }));
    return transfer;
  });
  await page.locator('.asset-drop-area').dispatchEvent('drop', { dataTransfer: libraryTransfer });
  await page.getByRole('tab', { name: /声音/ }).click();
  await expect(page.locator('.asset-card').filter({ hasText: 'voice.mp3' })).toBeVisible();
  await page.getByRole('tab', { name: /图片/ }).click();
  await page.locator('input[type=file]').setInputFiles({ name: 'reference.png', mimeType: 'image/png', buffer: Buffer.from('png-data') });
  await expect(page.locator('.upload-queue')).toBeVisible();
  await expect(page.locator('.upload-task').filter({ hasText: 'reference.png' })).toContainText(/正在上传|正在校验|上传完成/);
  await expect(page.locator('.asset-card').filter({ hasText: 'reference.png' })).toBeVisible();
  await page.locator('input[type=file]').setInputFiles({ name: 'replacement.png', mimeType: 'image/png', buffer: Buffer.from('replacement-data') });
  const replacementAssetCard = page.locator('.asset-card').filter({ hasText: 'replacement.png' });
  await expect(replacementAssetCard).toBeVisible();
  await replacementAssetCard.locator('.asset-name').click();
  const replacementNameInput = page.getByLabel('重命名 replacement.png');
  await expect(replacementNameInput).toBeVisible();
  const editingAssetCard = page.locator('.asset-card').filter({ has: replacementNameInput });
  const folderSelect = editingAssetCard.getByRole('combobox', { name: '移动 replacement.png 到文件夹' });
  await folderSelect.click();
  await expect(page.getByRole('listbox')).toBeVisible();
  await expect(page.locator('select')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await editingAssetCard.getByRole('button', { name: '取消重命名' }).click();

  await page.getByRole('link', { name: '项目' }).click();
  const defaultProject = page.locator('.project-row').filter({ hasText: '默认项目' });
  await defaultProject.getByRole('button', { name: '进入画布' }).click();
  await expect(page).toHaveURL(/\/projects\/project-1\/canvases\/canvas-project-1$/);

  const canvas = page.locator('.react-flow__pane');
  const flowStage = page.locator('.flow-stage');
  const textNode = page.locator('.palette-item').filter({ hasText: '文本输入' });
  const nodeTransfer = await page.evaluateHandle(() => new DataTransfer());
  await textNode.dispatchEvent('dragstart', { dataTransfer: nodeTransfer });
  await flowStage.dispatchEvent('dragenter', { dataTransfer: nodeTransfer });
  await expect(flowStage).toHaveClass(/drop-active/);
  await expect(page.locator('.canvas-drop-overlay')).toHaveCount(0);
  await flowStage.dispatchEvent('dragleave', { dataTransfer: nodeTransfer });
  await textNode.dispatchEvent('dragend', { dataTransfer: nodeTransfer });
  await textNode.dragTo(canvas, { targetPosition: { x: 170, y: 210 } });
  const textCard = page.locator('.flow-card.node-input-text').first();
  await expect(textCard).toBeVisible();
  await expect(textCard).toHaveClass(/node-input-text/);
  await expect(textCard.locator('header, footer')).toHaveCount(0);
  await expect(flowHandle(textCard, 'target')).toBeVisible();
  const textFlowNodeId = await flowNodeId(textCard);
  expect(textFlowNodeId).toBeTruthy();
  const stableTextCard = page.locator(`.react-flow__node[data-id="${textFlowNodeId}"] .flow-card`);
  const cardBeforeHover = await textCard.boundingBox();
  await textCard.hover();
  const cardAfterHover = await textCard.boundingBox();
  expect(cardAfterHover?.x).toBe(cardBeforeHover?.x);
  expect(cardAfterHover?.y).toBe(cardBeforeHover?.y);

  const zoomLabel = page.locator('.canvas-topbar .tool-group span');
  const zoomBefore = Number((await zoomLabel.textContent())?.replace('%', ''));
  await flowStage.hover();
  await page.mouse.wheel(0, -500);
  await expect.poll(async () => Number((await zoomLabel.textContent())?.replace('%', ''))).toBeGreaterThan(zoomBefore);
  await page.mouse.wheel(0, 500);
  await expect.poll(async () => Number((await zoomLabel.textContent())?.replace('%', ''))).toBeLessThanOrEqual(zoomBefore);
  const zoomBeforeControl = Number((await zoomLabel.textContent())?.replace('%', ''));
  await page.keyboard.down('Control');
  try {
    await page.mouse.wheel(0, -500);
    await expect.poll(async () => Number((await zoomLabel.textContent())?.replace('%', ''))).toBeGreaterThan(zoomBeforeControl);
    await page.mouse.wheel(0, 500);
    await expect.poll(async () => Number((await zoomLabel.textContent())?.replace('%', ''))).toBeLessThanOrEqual(zoomBeforeControl);
  } finally {
    await page.keyboard.up('Control');
  }

  const generateTextNode = page.locator('.palette-item').filter({ hasText: '文字生成' });
  await generateTextNode.dragTo(canvas, { targetPosition: { x: 450, y: 210 } });
  const generateTextCard = page.locator('.flow-card').filter({ has: page.getByRole('button', { name: '文字生成', exact: true }) });
  const generateTextFlowNodeId = await flowNodeId(generateTextCard);
  expect(generateTextFlowNodeId).toBeTruthy();
  await connectFlowNodes(page, textCard, generateTextCard);
  await generateTextCard.click();
  const editor = page.getByRole('complementary').getByLabel('节点内容');
  await editor.click();
  await page.keyboard.press('Control+A');
  await page.keyboard.type('根据 @');
  const upstreamSuggestion = page.locator('.mention-suggestions button').filter({ hasText: '文本输入' });
  await expect(upstreamSuggestion).toBeVisible();
  await upstreamSuggestion.click();
  await expect(editor.locator('.rich-mention')).toHaveText('@文本输入');
  await expect(generateTextCard).toContainText('@文本输入');
  await expect(page.locator('.palette-item').filter({ hasText: '声明式 Skill' })).toHaveCount(0);

  const connectedEdge = page.locator('.react-flow__edge-interaction').first();
  await connectedEdge.click({ button: 'right' });
  const edgeMenu = page.locator('.context-menu');
  await expect(edgeMenu).toContainText('连线操作');
  await edgeMenu.getByRole('menuitem', { name: /删除连线/ }).click();
  await expect.poll(() => {
    const graph = canvases.get('project-1')?.graph as { edges?: Array<{ source: string; target: string }> } | undefined;
    return graph?.edges?.some((edge) => edge.source === textFlowNodeId && edge.target === generateTextFlowNodeId) ?? false;
  }).toBe(false);

  await generateTextCard.click();
  const invalidReference = page.locator('.node-inspector .rich-mention-shell.invalid .rich-mention');
  await expect(invalidReference).toBeVisible();
  await invalidReference.click();
  await page.getByRole('menuitem', { name: /@文本输入/ }).click();
  await expect(invalidReference).toHaveCount(0);
  await expect.poll(() => {
    const graph = canvases.get('project-1')?.graph as { edges?: Array<{ source: string; target: string }> } | undefined;
    return graph?.edges?.some((edge) => edge.source === textFlowNodeId && edge.target === generateTextFlowNodeId) ?? false;
  }).toBe(true);

  await editor.click();
  await page.keyboard.press('End');
  await page.keyboard.type(' /');
  const skillSuggestion = page.locator('.mention-suggestions button').filter({ hasText: '分镜润色' });
  await expect(skillSuggestion).toBeVisible();
  const skillMenuBox = await page.locator('.mention-suggestions').boundingBox();
  expect(skillMenuBox?.width).toBeLessThanOrEqual(280);
  expect(await skillSuggestion.locator('small').evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);
  await editor.press('Enter');
  await expect(editor.locator('.rich-skill-mention')).toHaveText('/分镜润色');
  await expect(editor.locator('.rich-skill-mention')).toHaveCSS('vertical-align', 'middle');
  await expect.poll(() => {
    const graph = canvases.get('project-1')?.graph as { nodes?: Array<{ id: string; config?: { content?: { skillVersionIds?: string[] } } }> } | undefined;
    return graph?.nodes?.find((node) => node.id === generateTextFlowNodeId)?.config?.content?.skillVersionIds ?? [];
  }).toEqual(['skill-version-1']);

  const imageNode = page.locator('.palette-item').filter({ hasText: '图片生成' });
  await imageNode.dragTo(canvas, { targetPosition: { x: 600, y: 400 } });
  let imageFlowNodeId = '';
  await expect.poll(() => {
    const graph = canvases.get('project-1')?.graph as { nodes?: Array<{ id: string; type: string }> } | undefined;
    imageFlowNodeId = graph?.nodes?.find((node) => node.type === 'generate.image')?.id ?? '';
    return imageFlowNodeId;
  }).not.toBe('');
  const imageCard = page.locator(`.react-flow__node[data-id="${imageFlowNodeId}"] .flow-card`);
  await expect(imageCard).toBeVisible();
  await imageCard.click();
  await expect(imageCard).toHaveClass(/selected/);
  const backgroundPage = await context.newPage();
  await backgroundPage.goto('about:blank');
  await backgroundPage.bringToFront();
  await page.bringToFront();
  await backgroundPage.close();
  await expect(imageCard).toHaveClass(/selected/);

  await page.locator('.node-palette').getByRole('button', { name: /素材/ }).first().click();
  await page.getByPlaceholder('搜索用户上传素材').fill('reference.png');
  const reusableAsset = page.locator('.palette-tree-asset').filter({ hasText: 'reference.png' });
  await expect(reusableAsset).toBeVisible();
  await reusableAsset.dragTo(canvas, { targetPosition: { x: 300, y: 550 } });
  const referenceCard = page.locator('.flow-card').filter({ has: page.getByRole('button', { name: 'reference.png', exact: true }) });
  await expect(referenceCard).toBeVisible();
  await expect(referenceCard.locator('.progressive-image')).not.toHaveAttribute('data-layout', 'intrinsic');
  await expect(referenceCard.getByRole('img', { name: 'reference.png' })).toHaveCSS('object-fit', 'contain');
  const referenceFlowNodeId = await flowNodeId(referenceCard);
  expect(referenceFlowNodeId).toBeTruthy();
  await connectFlowNodes(page, referenceCard, textCard);
  await expect.poll(() => {
    const graph = canvases.get('project-1')?.graph as { edges?: Array<{ source: string; target: string }> } | undefined;
    return graph?.edges?.some((edge) => edge.source === referenceFlowNodeId && edge.target === textFlowNodeId) ?? false;
  }).toBe(true);
  await textCard.click();
  const referenceTextEditor = page.locator('.node-inspector .rich-editor-content');
  await referenceTextEditor.click();
  await page.keyboard.type('15秒视频，@');
  await page.locator('.mention-suggestions button').filter({ hasText: 'reference.png' }).click();
  await expect(textCard).toContainText('@reference.png');
  await expect(textCard.locator('.flow-reference-token')).toHaveText('@reference.png');
  const textCardStyle = await textCard.locator('.flow-text-input-preview p').evaluate((element) => {
    const style = getComputedStyle(element);
    return { fontSize: style.fontSize, lineHeight: style.lineHeight };
  });
  const textEditorStyle = await referenceTextEditor.evaluate((element) => {
    const style = getComputedStyle(element);
    return { fontSize: style.fontSize, lineHeight: style.lineHeight };
  });
  expect(textCardStyle).toEqual(textEditorStyle);
  await page.getByRole('button', { name: '自动整理', exact: true }).click();
  await expect(page.getByText('已自动整理画布', { exact: true })).toBeVisible();
  await page.waitForTimeout(350);
  await connectFlowNodes(page, generateTextCard, imageCard);
  await expect.poll(() => {
    const graph = canvases.get('project-1')?.graph as { edges?: Array<{ source: string; target: string }> } | undefined;
    return graph?.edges?.some((edge) => edge.source === generateTextFlowNodeId && edge.target === imageFlowNodeId) ?? false;
  }).toBe(true);
  await connectFlowNodes(page, referenceCard, imageCard);
  await expect.poll(() => {
    const graph = canvases.get('project-1')?.graph as { edges?: Array<{ source: string; target: string }> } | undefined;
    return graph?.edges?.some((edge) => edge.source === referenceFlowNodeId && edge.target === imageFlowNodeId) ?? false;
  }).toBe(true);
  await imageCard.click();
  await flowNode(imageCard).focus();
  await page.keyboard.press('Control+c');
  await expect(page.getByText('已复制 1 个节点', { exact: true })).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new ClipboardEvent('paste', {
    bubbles: true,
    clipboardData: new DataTransfer(),
  })));
  await expect(page.getByText('已粘贴 1 个节点', { exact: true })).toBeVisible();
  let duplicateImageNodeId = '';
  await expect.poll(() => {
    const graph = canvases.get('project-1')?.graph as { nodes?: Array<{ id: string; type: string }> } | undefined;
    duplicateImageNodeId = graph?.nodes?.find((node) => node.type === 'generate.image' && node.id !== imageFlowNodeId)?.id ?? '';
    return duplicateImageNodeId;
  }).not.toBe('');
  const duplicateImageCard = page.locator(`.react-flow__node[data-id="${duplicateImageNodeId}"] .flow-card`);
  await expect(duplicateImageCard).toBeVisible();
  await expect.poll(() => {
    const graph = canvases.get('project-1')?.graph as {
      edges?: Array<{ source: string; target: string }>;
    } | undefined;
    return graph?.edges
      ?.filter((edge) => edge.target === duplicateImageNodeId)
      .map((edge) => edge.source)
      .sort() ?? [];
  }).toEqual([generateTextFlowNodeId, referenceFlowNodeId].sort());
  await imageCard.click({ position: { x: 8, y: 8 } });
  await expect(imageCard).toHaveClass(/selected/);
  const imageNodeShell = imageCard.locator('xpath=..');
  await expect(imageNodeShell.locator('.flow-node-resize-handle')).toHaveCount(0);
  await expect(imageNodeShell.locator('.flow-node-resize-handle.line')).toHaveCount(0);
  const inspector = page.locator('.node-inspector');
  const inspectorActions = inspector.locator('.inspector-actions');
  await expect.poll(() => inspectorActions.evaluate((element) => element.parentElement?.classList.contains('node-inspector'))).toBe(true);
  await expect.poll(async () => {
    const inspectorBox = await inspector.boundingBox();
    const actionsBox = await inspectorActions.boundingBox();
    if (!inspectorBox || !actionsBox) return Number.POSITIVE_INFINITY;
    return Math.abs(inspectorBox.y + inspectorBox.height - actionsBox.y - actionsBox.height);
  }).toBeLessThanOrEqual(1);
  await expect(inspector.getByText('启用节点', { exact: true })).toHaveCount(0);
  await expect(imageCard.getByRole('button', { name: '图片生成', exact: true })).toBeVisible();

  await page.locator('.node-palette').getByRole('button', { name: /节点/ }).first().click();
  const videoNode = page.locator('.palette-item').filter({ hasText: '视频生成' });
  await videoNode.dragTo(canvas, { targetPosition: { x: 300, y: 95 } });
  const videoCard = page.locator('.flow-card').filter({ has: page.getByRole('button', { name: '视频生成', exact: true }) });
  await expect(videoCard).toBeVisible();
  await videoCard.click();
  await expect(inspector.getByRole('combobox', { name: '视频画幅' })).toContainText('16:9 横屏');
  await expect(inspector.getByRole('combobox', { name: '视频分辨率' })).toContainText('864 × 480');
  const durationSlider = inspector.getByRole('slider', { name: '视频时长' });
  await expect(durationSlider).toHaveValue('5');
  await durationSlider.fill('15');
  await expect(inspector.locator('.video-duration-heading output')).toHaveText('15 秒');
  await inspector.getByRole('combobox', { name: '视频画幅' }).click();
  await page.getByRole('option', { name: /9:16 竖屏/ }).click();
  await expect(inspector.getByRole('combobox', { name: '视频分辨率' })).toContainText('480 × 864');
  await expect(videoCard).toContainText('480 × 864 · 15s');
  await expect(inspector.getByRole('button', { name: '运行此节点：请选择 ComfyUI 配置' })).toBeDisabled();
  await inspector.getByRole('combobox', { name: 'ComfyUI 配置' }).click();
  await page.getByRole('option', { name: /4090 工作站/ }).click();
  await expect(inspector.getByRole('button', { name: '运行此节点' })).toBeEnabled();
  const videoEditor = inspector.locator('.rich-editor-content');
  await videoEditor.click();
  await page.keyboard.type('15s vlog');
  await expect(inspector.getByRole('button', { name: '收起优化设置' })).toBeVisible();
  await inspector.getByRole('combobox', { name: '生文服务' }).click();
  await page.getByRole('option', { name: /DeepSeek/ }).click();
  await expect(inspector.getByRole('button', { name: '展开优化设置' })).toBeVisible();
  await expect(inspector.getByText('MiniMax H3 · DeepSeek / deepseek-v4-flash')).toBeVisible();
  await expect(inspector.getByRole('button', { name: '优化提示词' })).toBeEnabled();
  await connectFlowNodes(page, referenceCard, videoCard);
  await videoCard.click();
  const videoReferenceRow = inspector.locator('.video-optimizer-reference-roles .optimizer-reference-role').first();
  await expect(videoReferenceRow.getByRole('button', { name: '@reference.png' })).toBeVisible();

  const verifyInspectorWidth = async (viewportWidth: number, inspectorWidth: number) => {
    await page.setViewportSize({ width: viewportWidth, height: 900 });
    await expect.poll(async () => Math.round((await inspector.boundingBox())?.width ?? 0)).toBe(inspectorWidth);
    const inspectorScroll = inspector.locator('.inspector-scroll');
    const runButton = inspector.getByRole('button', { name: '运行此节点' });
    const runButtonY = (await runButton.boundingBox())?.y;
    await inspectorScroll.evaluate((element) => { element.scrollTop = element.scrollHeight; });
    expect((await runButton.boundingBox())?.y).toBe(runButtonY);
    await expect(runButton).toBeVisible();
    await inspectorScroll.evaluate((element) => { element.scrollTop = 0; });
    expect(await inspector.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    const mentionBox = await videoReferenceRow.getByRole('button', { name: '@reference.png' }).boundingBox();
    const tags = videoReferenceRow.locator('.h3-reference-tags');
    await expect(tags).toContainText('<Picture 1>');
    await expect(tags).toContainText('<Subject 1>');
    const tagsBox = await tags.boundingBox();
    const roleBox = await videoReferenceRow.getByRole('combobox', { name: 'reference.png 引用用途' }).boundingBox();
    expect(Math.round(mentionBox?.height ?? 0)).toBe(32);
    expect(Math.round(roleBox?.height ?? 0)).toBe(34);
    expect(Math.round(roleBox?.width ?? 0)).toBe(118);
    expect(Math.round((tagsBox?.x ?? 0) - ((mentionBox?.x ?? 0) + (mentionBox?.width ?? 0)))).toBe(7);
    expect(Math.round((roleBox?.x ?? 0) - ((tagsBox?.x ?? 0) + (tagsBox?.width ?? 0)))).toBe(7);
  };
  await verifyInspectorWidth(1440, 400);
  await inspector.getByRole('button', { name: '展开优化设置' }).click();
  await expect(inspector.getByRole('combobox', { name: '生文服务' })).toBeVisible();
  await expect(inspector.getByRole('combobox', { name: '生文模型' })).toBeVisible();
  await inspector.getByRole('button', { name: '收起优化设置' }).click();
  await verifyInspectorWidth(1200, 330);
  await inspector.getByRole('button', { name: '展开优化设置' }).click();
  await expect(inspector.getByRole('combobox', { name: '生文服务' })).toBeVisible();
  await expect(inspector.getByRole('combobox', { name: '生文模型' })).toBeVisible();
  await inspector.getByRole('button', { name: '收起优化设置' }).click();
  await page.setViewportSize({ width: 1280, height: 720 });
  await inspector.getByRole('combobox', { name: '视频 Provider' }).click();
  await page.getByRole('option', { name: 'LibTV CLI', exact: true }).click();
  await expect(inspector.getByRole('button', { name: '运行此节点', exact: true })).toBeEnabled();
  await expect(inspector.getByRole('combobox', { name: '视频服务模型' })).toHaveText('Seedance 2.5');
  await expect(inspector.getByText('LibTV CLI 已登录')).toBeVisible();
  await inspector.getByRole('combobox', { name: '视频 Provider' }).click();
  await page.getByRole('option', { name: 'ComfyUI' }).click();
  await imageCard.dispatchEvent('click');
  await expect(imageCard.getByRole('button', { name: '图片生成', exact: true })).toBeVisible();

  await inspector.getByRole('button', { name: '运行此节点' }).click();
  await expect.poll(() => ({ mode: runs[0]?.mode, targetNodeId: runs[0]?.targetNodeId })).toEqual({ mode: 'NODE', targetNodeId: imageFlowNodeId });
  await expect(inspector.locator('.upstream-image-source')).toContainText('reference.png');
  await expect(page.getByRole('button', { name: /选择参考图片/ })).toHaveCount(0);
  const imageEditor = page.locator('.node-inspector .rich-editor-content');
  await imageEditor.click();
  await page.keyboard.press('Control+A');
  await page.keyboard.type('根据 @');
  await page.locator('.mention-suggestions button').filter({ hasText: 'reference.png' }).click();
  await expect(imageEditor.locator('.rich-mention')).toHaveText('@reference.png');
  await expect(imageEditor).not.toContainText('{{node:');
  await expect(page.locator('.node-inspector')).not.toContainText(/n-\d+/);
  await expect(inspector).toContainText('reference.png');
  await page.locator('.upstream-image-source .mention').click();
  await expect(page.getByText('已高亮来源节点，当前选择保持不变')).toHaveCount(0);

  await referenceCard.click();
  await page.getByRole('button', { name: '替换图片素材' }).click();
  const assetPicker = page.getByRole('dialog', { name: '替换图片素材' });
  await expect(assetPicker).toBeVisible();
  await expect(assetPicker.getByRole('tree', { name: '素材文件夹' })).toBeVisible();
  await expect(assetPicker.getByRole('treeitem', { name: '文件夹 图片', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(assetPicker.getByRole('button', { name: '图片', exact: true })).toBeVisible();
  await expect(assetPicker.getByRole('button', { name: /声音|视频/ })).toHaveCount(0);
  await expect(assetPicker.locator('.asset-row[aria-pressed="true"]')).toHaveCount(1);
  await assetPicker.locator('.asset-row').filter({ hasText: 'replacement.png' }).click();
  await expect(assetPicker.locator('.asset-row[aria-pressed="true"]')).toHaveCount(1);
  await expect(assetPicker.locator('.selection-summary')).toContainText('replacement.png');
  await assetPicker.getByRole('button', { name: '使用该素材' }).click();
  await expect(page.locator('.flow-card').filter({ has: page.getByRole('button', { name: 'replacement.png', exact: true }) })).toBeVisible();
  await imageCard.dispatchEvent('click');
  await expect(inspector.locator('.rich-mention')).toHaveText('@replacement.png');

  const dataTransfer = await page.evaluateHandle(() => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(['direct-image'], 'direct.png', { type: 'image/png' }));
    return transfer;
  });
  await page.locator('.flow-stage').dispatchEvent('drop', { dataTransfer, clientX: 630, clientY: 320 });
  await expect(page.locator('.flow-card').filter({ hasText: 'direct.png' })).toBeVisible();
  await page.getByRole('button', { name: '删除节点' }).click();
  await expect(page.locator('.flow-card').filter({ hasText: 'direct.png' })).toHaveCount(0);

  const cardBeforeEdit = await stableTextCard.boundingBox();
  await textCard.click({ position: { x: 8, y: 8 } });
  const nodeNameInput = inspector.getByRole('textbox', { name: '节点名称', exact: true });
  await expect(nodeNameInput).toBeVisible();
  const cardDuringEdit = await stableTextCard.boundingBox();
  expect(cardDuringEdit?.x).toBeCloseTo(cardBeforeEdit!.x, 2);
  expect(cardDuringEdit?.y).toBeCloseTo(cardBeforeEdit!.y, 2);
  expect(cardDuringEdit?.width).toBeCloseTo(cardBeforeEdit!.width, 2);
  expect(cardDuringEdit?.height).toBeCloseTo(cardBeforeEdit!.height, 2);
  await nodeNameInput.fill('镜头描述');
  await nodeNameInput.press('Enter');
  const renamedTextCard = stableTextCard;
  await expect(renamedTextCard).toBeVisible();
  const cardAfterEdit = await stableTextCard.boundingBox();
  expect(cardAfterEdit?.x).toBeCloseTo(cardBeforeEdit!.x, 2);
  expect(cardAfterEdit?.y).toBeCloseTo(cardBeforeEdit!.y, 2);
  expect(cardAfterEdit?.width).toBeCloseTo(cardBeforeEdit!.width, 2);
  expect(cardAfterEdit?.height).toBeCloseTo(cardBeforeEdit!.height, 2);
  await expect(generateTextCard).toContainText('@镜头描述');
  await expect(generateTextCard).not.toContainText('{{node:');
  await generateTextCard.dispatchEvent('click');
  await expect(inspector.locator('.rich-mention')).toHaveText('@镜头描述');

  const renamedTextNode = page.locator(`.react-flow__node[data-id="${textFlowNodeId}"]`);
  const generateTextFlowNode = page.locator('.react-flow__node-workbench').filter({ has: page.getByRole('button', { name: '文字生成', exact: true }) });
  await renamedTextNode.click({ position: { x: 8, y: 8 } });
  await generateTextFlowNode.click({ modifiers: ['Shift'] });
  const groupButton = page.getByRole('button', { name: '打组', exact: true });
  await expect(groupButton).toBeEnabled();
  await groupButton.click();
  const group = page.locator('.flow-group');
  await expect(group).toBeVisible();
  await page.getByRole('button', { name: '适应画布', exact: true }).click();
  await waitForBoundsToSettle(group);
  const groupBeforeEdit = await group.boundingBox();
  await group.hover();
  await group.getByRole('button', { name: '修改分组名称' }).click();
  const groupNameInput = page.locator('input[aria-label="修改分组名称"]');
  await expect(groupNameInput).toBeVisible();
  const groupDuringEdit = await group.boundingBox();
  expect(groupDuringEdit?.width).toBeCloseTo(groupBeforeEdit!.width, 2);
  expect(groupDuringEdit?.height).toBeCloseTo(groupBeforeEdit!.height, 2);
  await groupNameInput.fill('脚本流程');
  await groupNameInput.press('Enter');
  await expect(page.locator('.flow-group').filter({ hasText: '脚本流程' })).toBeVisible();
  const groupAfterEdit = await group.boundingBox();
  expect(groupAfterEdit?.width).toBeCloseTo(groupBeforeEdit!.width, 2);
  expect(groupAfterEdit?.height).toBeCloseTo(groupBeforeEdit!.height, 2);
  await expect(group.locator('.flow-group-resize-handle')).toHaveCount(8);
  await expect(group.locator('.flow-group-resize-handle.line.top:not(.left):not(.right)')).toBeVisible();
  await expect(group.locator('.flow-group-resize-handle.line.right:not(.top):not(.bottom)')).toBeVisible();
  await expect(group.locator('.flow-group-resize-handle.line.bottom:not(.left):not(.right)')).toBeVisible();
  await expect(group.locator('.flow-group-resize-handle.line.left:not(.top):not(.bottom)')).toBeVisible();
  const resizeHandle = group.locator('.react-flow__resize-control.handle.bottom.right');
  await expect(resizeHandle).toBeVisible();
  const resizeHandleBox = await resizeHandle.boundingBox();
  expect(resizeHandleBox).toBeTruthy();
  await page.mouse.move(resizeHandleBox!.x + resizeHandleBox!.width / 2, resizeHandleBox!.y + resizeHandleBox!.height / 2);
  await page.mouse.down();
  await page.mouse.move(resizeHandleBox!.x + resizeHandleBox!.width / 2 + 64, resizeHandleBox!.y + resizeHandleBox!.height / 2 + 48, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => (await group.boundingBox())?.width ?? 0).toBeGreaterThan(groupAfterEdit!.width + 40);
  await expect.poll(async () => (await group.boundingBox())?.height ?? 0).toBeGreaterThan(groupAfterEdit!.height + 30);

  await renamedTextCard.click({ position: { x: 8, y: 8 } });
  await page.keyboard.press('Control+d');
  const selectedDuplicate = page.locator('.react-flow__node.selected .flow-card.node-input-text');
  await expect(selectedDuplicate).toBeVisible();
  const groupedDuplicateId = await flowNodeId(selectedDuplicate);
  const groupedDuplicate = page.locator(`.react-flow__node[data-id="${groupedDuplicateId}"] .flow-card`);
  expect(groupedDuplicateId).toBeTruthy();
  await expect.poll(() => {
    const graph = canvases.get('project-1')?.graph as { nodes?: Array<{ id: string; groupId?: string }> } | undefined;
    return graph?.nodes?.find((node) => node.id === groupedDuplicateId)?.groupId;
  }).toBeTruthy();
  await expect(inspector.getByRole('button', { name: '移出分组' })).toBeVisible();
  await inspector.getByRole('button', { name: '移出分组' }).click();
  await expect.poll(() => {
    const graph = canvases.get('project-1')?.graph as { nodes?: Array<{ id: string; groupId?: string }> } | undefined;
    return graph?.nodes?.find((node) => node.id === groupedDuplicateId)?.groupId ?? null;
  }).toBeNull();
  await inspector.getByRole('button', { name: '删除节点' }).click();
  await expect(groupedDuplicate).toHaveCount(0);

  await page.locator('.node-palette').getByRole('button', { name: /大纲/ }).click();
  const outline = page.getByLabel('画布节点大纲');
  await expect(outline).toContainText('脚本流程');
  await expect(outline).toContainText('镜头描述');
  await expect(outline).toContainText('文字生成');

  await page.getByRole('button', { name: '自动整理', exact: true }).click();
  await expect(page.getByText('已自动整理画布', { exact: true })).toBeVisible();
  await expect.poll(() => {
    const graph = canvases.get('project-1')?.graph as {
      groups?: Array<{ name?: string }>;
      nodes?: Array<{ groupId?: string }>;
    } | undefined;
    return {
      groupName: graph?.groups?.[0]?.name,
      groupedNodes: graph?.nodes?.filter((node) => node.groupId).length ?? 0,
    };
  }).toEqual({ groupName: '脚本流程', groupedNodes: 2 });

  for (const staleRun of runs) {
    Object.assign(staleRun, { status: 'CANCELLED', progress: 100, updatedAt: now });
    const staleDetail = runDetails.get(String(staleRun.id));
    if (staleDetail) Object.assign(staleDetail, {
      status: 'CANCELLED', progress: 100, updatedAt: now,
      nodeRuns: (staleDetail.nodeRuns as Array<Record<string, unknown>>).map((nodeRun) => ({ ...nodeRun, status: 'CANCELLED', finishedAt: now, updatedAt: now })),
    });
  }
  await page.reload();
  await expect(page.locator('.flow-group').filter({ hasText: '脚本流程' })).toBeVisible();
  await page.locator('.node-palette').getByRole('button', { name: /大纲/ }).click();
  await expect(page.getByLabel('画布节点大纲')).toContainText('镜头描述');

  await page.getByRole('button', { name: '运行画布' }).click();
  await expect(page.getByRole('button', { name: '等待运行 1', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '等待运行 1', exact: true }).click();
  const runPopover = page.locator('.run-popover');
  await expect(runPopover).toBeVisible();

  const latestRun = runs[0]!;
  const latestRunDetail = runDetails.get(String(latestRun.id))!;
  Object.assign(latestRun, { status: 'RUNNING', progress: 25 });
  Object.assign(latestRunDetail, {
    status: 'RUNNING', progress: 25,
    nodeRuns: (latestRunDetail.nodeRuns as Array<Record<string, unknown>>).map((nodeRun) => nodeRun.nodeId === imageFlowNodeId ? { ...nodeRun, status: 'RUNNING', startedAt: now } : nodeRun),
  });
  await runPopover.getByTitle('刷新').click();
  await expect(imageCard).toHaveClass(/runtime-running/, { timeout: 5_000 });
  await expect(page.locator('.react-flow__edge.edge-running').first()).toBeVisible();

  const failedDiagnostic = { reason: 'APIMart 尚未配置', suggestion: '在系统设置中添加并启用 APIMart 生图服务，然后在节点中选择服务和模型。', retryable: true };
  Object.assign(latestRun, { status: 'FAILED', progress: 100, errorCategory: 'APIMART_NOT_CONFIGURED', errorMessage: 'APIMart 尚未配置', diagnostic: failedDiagnostic });
  Object.assign(latestRunDetail, {
    status: 'FAILED', progress: 100, errorCategory: 'APIMART_NOT_CONFIGURED', errorMessage: 'APIMart 尚未配置', diagnostic: failedDiagnostic,
    nodeRuns: [{ id: 'node-run-image', nodeId: imageFlowNodeId, nodeType: 'generate.image', status: 'FAILED', attempt: 1, provider: 'apimart', input: { prompt: '西装定妆照' }, output: null, errorCategory: 'APIMART_NOT_CONFIGURED', errorMessage: 'APIMart 尚未配置', diagnostic: failedDiagnostic, startedAt: now, finishedAt: now, updatedAt: now }],
    artifacts: [],
  });
  await runPopover.getByTitle('刷新').click();
  await expect(imageCard).toContainText('APIMart 尚未配置', { timeout: 5_000 });
  await expect(runPopover).toContainText('在系统设置中添加并启用 APIMart 生图服务');
  await expect(runPopover.getByRole('button', { name: '继续未完成项' })).toBeVisible();
  await runPopover.getByRole('button', { name: '继续未完成项' }).click();
  await expect(page.getByText('已继续未完成项；已完成结果会保留', { exact: true })).toBeVisible();

  Object.assign(latestRun, { status: 'SUCCEEDED', progress: 100, errorCategory: null, errorMessage: null, diagnostic: null });
  Object.assign(latestRunDetail, {
    status: 'SUCCEEDED', progress: 100, errorCategory: null, errorMessage: null, diagnostic: null,
    nodeRuns: [{ id: 'node-run-image', nodeId: imageFlowNodeId, nodeType: 'generate.image', status: 'SUCCEEDED', attempt: 1, provider: 'apimart', input: { prompt: '西装定妆照' }, output: { kind: 'assets', assetIds: ['generated-1'] }, errorCategory: null, errorMessage: null, diagnostic: null, startedAt: now, finishedAt: now, updatedAt: now }],
    artifacts: [{ id: 'artifact-image', nodeRunId: 'node-run-image', assetId: 'generated-1', kind: 'IMAGE', name: '定妆图.png', mimeType: 'image/png', textContent: null, jsonContent: null, url: 'http://127.0.0.1:55100/mock-image/generated.png', createdAt: now }],
  });
  await runPopover.getByTitle('刷新').click();
  const completedImageCard = page.locator(`.react-flow__node[data-id="${imageFlowNodeId}"]`).locator('.flow-card');
  await expect(completedImageCard).toHaveClass(/media-only-result/);
  await page.getByLabel('画布节点大纲').getByRole('button', { name: '定妆图', exact: true }).click();
  await expect(completedImageCard.locator('.flow-node-title')).toHaveCount(1);
  await expect(completedImageCard.getByRole('button', { name: '定妆图', exact: true })).toBeVisible();
  await expect(completedImageCard.locator('.flow-node-prompt')).toHaveCount(0);
  await expect(completedImageCard.locator('footer')).toHaveCount(0);
  await expect(completedImageCard).not.toContainText('完成');
  await expect(completedImageCard).not.toContainText('根据 @replacement.png');
  await expect(completedImageCard).not.toContainText('assetIds');
  await expect(completedImageCard.getByText('图片加载中')).toHaveCount(0);
  await expect(inspector).toContainText('根据 @replacement.png');
  await expect(inspector).toContainText('定妆图.png');
  const generatedImage = completedImageCard.locator('.flow-node-output-media img');
  await generatedImage.scrollIntoViewIfNeeded();
  await expect(completedImageCard.locator('.progressive-image')).toHaveAttribute('data-state', 'loaded');
  await expect(completedImageCard.locator('.progressive-image')).not.toHaveAttribute('data-layout', 'intrinsic');
  await expect(completedImageCard.getByRole('img', { name: '定妆图.png' })).toBeVisible();
  await expect(completedImageCard.getByRole('img', { name: '定妆图.png' })).toHaveCSS('object-fit', 'contain');
  await expect.poll(() => generatedImage.evaluate((image) => ({ width: image.naturalWidth, height: image.naturalHeight })))
    .toEqual({ width: 200, height: 300 });
  const generatedCardBox = await completedImageCard.boundingBox();
  const generatedMediaBox = await completedImageCard.locator('.flow-node-output-media').boundingBox();
  expect(Math.abs((generatedCardBox?.x ?? 0) - (generatedMediaBox?.x ?? 0))).toBeLessThanOrEqual(3);
  expect(Math.abs((generatedCardBox?.y ?? 0) - (generatedMediaBox?.y ?? 0))).toBeLessThanOrEqual(3);
  expect(Math.abs((generatedCardBox?.width ?? 0) - (generatedMediaBox?.width ?? 0))).toBeLessThanOrEqual(3);
  expect(Math.abs((generatedCardBox?.height ?? 0) - (generatedMediaBox?.height ?? 0))).toBeLessThanOrEqual(3);

  const firstGeneratedUrl = await generatedImage.getAttribute('src');
  const generatedArtifact = (latestRunDetail.artifacts as Array<Record<string, unknown>>)[0]!;
  generatedArtifact.url = `${String(generatedArtifact.url)}?X-Amz-Signature=refreshed`;
  generatedArtifact.name = '定妆图-签名已刷新.png';
  await runPopover.getByTitle('刷新').click();
  await expect(completedImageCard).not.toContainText('定妆图-签名已刷新.png');
  await expect(inspector).toContainText('定妆图-签名已刷新.png');
  await expect(generatedImage).toHaveAttribute('src', firstGeneratedUrl!);
  await expect(completedImageCard.locator('.progressive-image')).toHaveAttribute('data-state', 'loaded');

  await page.getByLabel('画布节点大纲').getByRole('button', { name: '定妆图-签名已刷新', exact: true }).click();
  await completedImageCard.getByRole('button', { name: '查看大图：定妆图-签名已刷新.png' }).click();
  await expect(page.getByRole('dialog', { name: 'Lightbox' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Lightbox' })).toHaveCount(0);
  const downloadRequest = page.waitForRequest((request) => request.url().includes('/api/v1/assets/generated-1/download-url'));
  await inspector.getByRole('button', { name: '下载' }).click();
  await downloadRequest;
  const inspectorMention = page.locator('.node-inspector .rich-mention').first();
  await expect(inspectorMention).toHaveCSS('white-space', 'nowrap');
  await inspectorMention.hover();
  const referenceTooltip = page.locator('.reference-tooltip');
  await expect(referenceTooltip).toBeVisible();
  await expect(referenceTooltip).toContainText('@replacement.png');
  await expect(referenceTooltip).toHaveCSS('font-size', '12px');
  await page.mouse.move(0, 0);
  await page.keyboard.press('Escape');
  await expect(referenceTooltip).toBeHidden();

  const runCountBeforeRerun = runs.length;
  await inspector.getByRole('button', { name: '运行此节点' }).click();
  const rerunDialog = page.getByRole('dialog', { name: /重新运行/ });
  await expect(rerunDialog).toBeVisible();
  await expect(rerunDialog).toContainText('当前结果会被新结果替换');
  expect(runs).toHaveLength(runCountBeforeRerun);
  await rerunDialog.getByRole('button', { name: '覆盖并运行' }).click();
  await expect.poll(() => runs.length).toBe(runCountBeforeRerun + 1);
});
