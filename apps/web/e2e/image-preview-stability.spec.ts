import { expect, test } from '@playwright/test';
import { applyCanvasChanges, canvasGraphSchema, diffCanvasGraphs, runDetailSchema, type CanvasChangeSet } from '@uvb/contracts';

for (const count of [1, 4]) {
  test(`${count} image results keep the large preview loaded while run URLs refresh`, async ({ page }, testInfo) => {
    const now = new Date().toISOString();
    let revision = 0;
    const graph = canvasGraphSchema.parse({
      nodes: [{ id: 'image', name: '生图结果', type: 'generate.image', position: { x: 100, y: 100 }, config: { prompt: '测试图片', generationCount: count } }],
      edges: [], viewport: { x: 0, y: 0, zoom: 1 },
    });
    const canvas = { id: 'canvas', projectId: 'project', name: '图片画布', sortOrder: 0, revision: 0, productionContext: {}, deletedAt: null, graph, updatedAt: now };
    const changes: CanvasChangeSet[] = [];
    const detail = () => runDetailSchema.parse({
      id: 'run', projectId: 'project', canvasId: 'canvas', mode: 'NODE', targetNodeId: 'image', status: 'RUNNING', progress: 90, attempt: 1,
      errorCategory: null, errorMessage: null, diagnostic: null, createdAt: now, updatedAt: now,
      nodeRuns: [{ id: 'image-run', nodeId: 'image', nodeType: 'generate.image', status: 'RUNNING', attempt: 1, provider: 'apimart',
        input: null, output: null, errorCategory: null, errorMessage: null, diagnostic: null, startedAt: now, finishedAt: null, updatedAt: now }],
      artifacts: Array.from({ length: count }, (_, index) => ({
        id: `artifact-${index}`, nodeRunId: 'image-run', assetId: `asset-${index}`, kind: 'IMAGE', name: `结果${index + 1}.png`, mimeType: 'image/png',
        textContent: null, jsonContent: null, createdAt: now, url: `/mock-image/asset-${index}?signature=${revision}`,
      })),
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(() => localStorage.setItem('uvb-session', JSON.stringify({ state: { accessToken: 'test-token' }, version: 0 })));
    await page.route('**/api/v1/**', async route => {
      const path = new URL(route.request().url()).pathname.replace('/api/v1/', '');
      if (path === 'setup/status') return route.fulfill({ json: { state: 'READY', runtime: 'docker', databaseKind: 'sqlite', storageKind: 'local', issue: null } });
      if (path.startsWith('auth/')) return route.fulfill({ json: { id: 'user', email: 'test@example.com', role: 'USER', displayName: 'Test' } });
      if (path === 'projects') return route.fulfill({ json: [{ id: 'project', name: '图片预览', settingsRevision: 0, productionContext: {}, deletedAt: null, createdAt: now, updatedAt: now }] });
      if (path === 'projects/project/canvases') return route.fulfill({ json: [canvas] });
      if (path === 'projects/project/canvases/canvas/changes') {
        const after = Number(new URL(route.request().url()).searchParams.get('after'));
        return route.fulfill({ json: changes.filter(change => change.revision > after) });
      }
      if (path === 'projects/project/canvases/canvas/operations') {
        const input = route.request().postDataJSON();
        canvas.graph = applyCanvasChanges(canvas.graph, input.changes);
        const result = { requestId: input.requestId, baseRevision: canvas.revision, revision: ++canvas.revision, changes: input.changes, idMap: {}, diagnostics: [] };
        changes.push(result);
        return route.fulfill({ json: result });
      }
      if (path === 'projects/project/canvases/canvas') {
        if (route.request().method() === 'PUT') {
          canvas.graph = canvasGraphSchema.parse(route.request().postDataJSON().graph);
          canvas.revision += 1;
        }
        return route.fulfill({ json: canvas });
      }
      if (path === 'assets') return route.fulfill({ json: { items: [], total: 0, page: 1, pageSize: 100 } });
      if (path === 'generation-defaults') return route.fulfill({ json: { text: null, image: null, video: null } });
      if (path === 'autodl-config') return route.fulfill({ json: null });
      if (path === 'runs') return route.fulfill({ json: [detail()] });
      if (path === 'runs/run') return route.fulfill({ json: detail() });
      if (path === 'runs/node-runtimes') {
        revision += 1;
        const run = detail();
        return route.fulfill({ json: [{ ...run.nodeRuns[0], artifacts: run.artifacts }] });
      }
      return route.fulfill({ json: [] });
    });
    await page.route('**/mock-image/**', async route => {
      await new Promise(resolve => setTimeout(resolve, 150));
      return route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="800"><rect width="1200" height="800" fill="#58846e"/><circle cx="600" cy="400" r="180" fill="#d5dcd7"/></svg>' });
    });
    await page.goto('/projects/project/canvases/canvas');
    const card = page.locator('.react-flow__node[data-id="image"]');
    await expect(card.locator('.progressive-image')).toHaveAttribute('data-state', 'loaded');
    await card.hover();
    // 节点名称始终作为拖拽把手保留，选择后才出现状态浮层。
    await expect(card.locator('.flow-media-node-title')).toBeVisible();
    await expect(card.locator('.flow-media-actions')).toHaveCount(0);
    await card.screenshot({ path: testInfo.outputPath('hover-preview.png') });
    await card.click({ position: { x: 8, y: 8 } });
    await expect(card.getByRole('button', { name: '生图结果', exact: true })).toBeVisible();
    // 运行入口与生成状态常驻节点标题栏；只有多结果、进度或失败时才额外出现浮层。
    await expect(card.getByRole('button', { name: '运行到此节点', exact: true })).toBeVisible();
    const inspector = page.locator('.node-inspector');
    await expect(inspector.getByText('采纳候选（下游只使用这一份）')).toHaveCount(0);
    await expect(inspector.getByRole('button', { name: '初审通过' })).toHaveCount(0);
    await expect(inspector.getByRole('button', { name: '需调整' })).toHaveCount(0);
    if (count > 1) {
      await inspector.getByRole('button', { name: '下一个生成结果' }).click();
      await expect(card.getByRole('img', { name: '结果1.png' })).toBeVisible();
      await inspector.getByRole('button', { name: '设为封面' }).click();
      await expect(inspector.getByRole('button', { name: '当前封面' })).toBeVisible();
      await expect(card.getByRole('img', { name: '结果2.png' })).toBeVisible();
      await expect.poll(() => canvas.graph.nodes[0]?.coverAssetId).toBe('asset-1');
      await expect(card.getByLabel('4 个生成结果')).toBeVisible();
    }
    const preview = count === 1 ? card : inspector;
    await preview.getByRole('button', { name: `查看大图：结果${count > 1 ? 2 : 1}.png` }).click();
    const image = page.locator('.yarll__slide_image');
    await expect(image).toBeVisible();
    await expect.poll(() => image.evaluate((element: HTMLImageElement) => element.complete && element.naturalWidth > 0)).toBe(true);
    const openedImage = await image.elementHandle();
    const source = await image.getAttribute('src');
    const openedRevision = revision;
    const remoteGraph = canvasGraphSchema.parse({ ...canvas.graph, nodes: [...canvas.graph.nodes, { id: 'agent-added', name: 'Agent 新节点', type: 'input.text', position: { x: 420, y: 150 }, config: { text: '并发新增' } }] });
    changes.push({ requestId: 'agent-create', baseRevision: canvas.revision, revision: ++canvas.revision, changes: diffCanvasGraphs(canvas.graph, remoteGraph), idMap: {}, diagnostics: [] });
    canvas.graph = remoteGraph;
    const viewportBefore = await page.locator('.react-flow__viewport').getAttribute('style');
    await expect(page.locator('.react-flow__node[data-id="agent-added"]')).toBeAttached();
    expect(await page.locator('.react-flow__viewport').getAttribute('style')).toBe(viewportBefore);
    await expect.poll(() => revision, { timeout: 12_000 }).toBeGreaterThanOrEqual(openedRevision + 3);
    expect(await openedImage!.evaluate(element => element.isConnected)).toBe(true);
    await expect(image).toHaveAttribute('src', source!);
    await expect(image).toHaveAttribute('alt', `结果${count > 1 ? 2 : 1}.png`);
    if (count > 1) {
      await page.keyboard.press('Escape');
      await page.reload();
      await expect(card.getByRole('img', { name: '结果2.png' })).toBeVisible();
      await card.hover();
      await expect(card.getByLabel('4 个生成结果')).toHaveCount(0);      await card.click({ position: { x: 8, y: 8 } });
      await expect(card.getByLabel('4 个生成结果')).toBeVisible();
    }
  });
}
