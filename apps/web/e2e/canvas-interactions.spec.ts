import { expect, test, type Page } from '@playwright/test';
import { applyCanvasChanges, canvasGraphSchema, diffCanvasGraphs, type CanvasNode, type CanvasChangeSet } from '@uvb/contracts';

async function openCanvas(page: Page, type: CanvasNode['type'] = 'input.text') {
  const changes: CanvasChangeSet[] = [];
  const now = new Date().toISOString();
  const config = {
    'input.text': { text: '复制这段正文，不复制节点。' },
    'asset.reference': { assetIds: [] },
    'generate.text': { prompt: '来源提示词' },
    'generate.image': { prompt: '来源提示词' },
    'generate.video': { prompt: '来源提示词' },
    'skill.prompt': { skillVersionId: 'test-skill', input: '来源提示词' },
    output: {},
  }[type];
  let canvas = { id: 'canvas', projectId: 'project', name: '画布', revision: 0, sortOrder: 0, deletedAt: null, updatedAt: now, productionContext: {},
    graph: canvasGraphSchema.parse({ nodes: [{ id: 'source', name: '引用来源', type, position: { x: 80, y: 100 }, ...(type === 'input.text' ? { height: 164 } : {}), config }], edges: [], viewport: { x: 0, y: 0, zoom: 1 } }) };
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => {
    localStorage.setItem('uvb-session', JSON.stringify({ state: { accessToken: 'test-token' }, version: 0 }));
    localStorage.setItem('uvb-view:project', 'mv');
  });
  await page.route('**/api/v1/**', async route => {
    const path = new URL(route.request().url()).pathname.replace('/api/v1/', '');
    if (path === 'setup/status') return route.fulfill({ json: { state: 'READY', runtime: 'docker', databaseKind: 'sqlite', storageKind: 'local', issue: null } });
    if (path.startsWith('auth/')) return route.fulfill({ json: { id: 'user', email: 'test@example.com', role: 'USER', displayName: 'Test' } });
    if (path === 'projects') return route.fulfill({ json: [{ id: 'project', name: '验收项目', settingsRevision: 0, productionContext: {}, deletedAt: null, createdAt: now, updatedAt: now }] });
    if (path === 'projects/project/canvases') return route.fulfill({ json: [canvas] });
    if (path === 'projects/project/canvases/canvas/operations') {
      const input = route.request().postDataJSON();
      canvas.graph = applyCanvasChanges(canvas.graph, input.changes);
      const result = { requestId: input.requestId, baseRevision: canvas.revision, revision: ++canvas.revision, changes: input.changes, idMap: {}, diagnostics: [] };
      changes.push(result);
      return route.fulfill({ json: result });
    }
    if (path === 'projects/project/canvases/canvas/changes') return route.fulfill({ json: changes.filter(change => change.revision > Number(new URL(route.request().url()).searchParams.get('after'))) });
    if (path === 'projects/project/canvases/canvas') {
      if (route.request().method() === 'PUT') { const body = route.request().postDataJSON(); canvas = { ...canvas, graph: body.graph, revision: body.revision + 1 }; }
      return route.fulfill({ json: canvas });
    }
    if (path === 'assets') return route.fulfill({ json: { items: [], total: 0, page: 1, pageSize: 100 } });
    if (path === 'generation-defaults') return route.fulfill({ json: { text: null, image: null, video: null } });
    if (path === 'autodl-config') return route.fulfill({ json: null });
    return route.fulfill({ json: [] });
  });
  await page.goto('/projects/project/canvases/canvas');
  await expect(page.locator('.react-flow__node[data-id="source"]')).toBeVisible();
  return Object.assign(() => canvas.graph, { remoteMove: () => {
    const next = structuredClone(canvas.graph);
    next.nodes[0]!.position.x += 40;
    changes.push({ requestId: 'agent-move', baseRevision: canvas.revision, revision: ++canvas.revision, changes: diffCanvasGraphs(canvas.graph, next), idMap: {}, diagnostics: [] });
    canvas.graph = next;
  } });
}

test('keeps selection, editor focus, text and viewport during an Agent update', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const graph = await openCanvas(page);
  const source = page.locator('.react-flow__node[data-id="source"]');
  await source.click({ position: { x: 8, y: 8 } });
  const name = page.getByRole('textbox', { name: '节点名称', exact: true });
  await name.fill('正在编辑的名字');
  const viewport = await page.locator('.react-flow__viewport').getAttribute('style');
  const before = await source.getAttribute('style');
  graph.remoteMove();
  await expect(source).not.toHaveAttribute('style', before!);
  await expect(name).toBeFocused();
  await expect(name).toHaveValue('正在编辑的名字');
  await expect(source).toHaveClass(/selected/);
  expect(await page.locator('.react-flow__viewport').getAttribute('style')).toBe(viewport);
  await expect.poll(() => graph().nodes[0]!.name).toBe('正在编辑的名字');
  expect(errors).toEqual([]);
});

async function dragReferenceToBlank(page: Page) {
  const handle = page.locator('.react-flow__node[data-id="source"] .react-flow__handle.source');
  const start = (await handle.boundingBox())!;
  const pane = (await page.locator('.react-flow__pane').boundingBox())!;
  const end = { x: pane.x + pane.width - 35, y: pane.y + pane.height - 180 };
  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 18 });
  await page.mouse.up();
  return end;
}

test('uses one image generation node and preserves the image reference dragged into it', async ({ page }) => {
  const graph = await openCanvas(page, 'generate.image');
  const palette = page.locator('.node-palette');
  await expect(palette.locator('.palette-item').filter({ hasText: '图片生成' })).toHaveCount(1);
  await expect(palette).not.toContainText('文生图');
  await expect(palette).not.toContainText('图生图');
  await expect(palette).not.toContainText('提示词优化');
  await dragReferenceToBlank(page);
  const menu = page.getByRole('menu', { name: '引用来源 · 添加节点' });
  await expect(menu.getByRole('menuitem', { name: '添加图片生成' })).toHaveCount(1);
  await expect(menu).not.toContainText('提示词优化');
  await menu.getByRole('menuitem', { name: '添加图片生成' }).click();
  await expect.poll(() => graph().nodes.length).toBe(2);
  const created = graph().nodes.find(node => node.id !== 'source')!;
  expect(created).toMatchObject({ type: 'generate.image', name: '图片生成', config: { prompt: '{{node:source}}', content: { mentions: ['source'] } } });
  expect(graph().edges).toEqual([expect.objectContaining({ source: 'source', target: created.id })]);
  await expect(page.locator('.node-inspector .upstream-image-source')).toContainText('引用来源');
});

for (const type of ['input.text', 'asset.reference', 'generate.text', 'generate.image', 'generate.video', 'skill.prompt', 'output'] as const) {
  test(`${type}: creates a referenced node when its output is dropped on blank canvas`, async ({ page }) => {
    const graph = await openCanvas(page, type);
    await dragReferenceToBlank(page);
    const menu = page.getByRole('menu', { name: '引用来源 · 添加节点' });
    await expect(menu).toBeVisible();
    await menu.getByRole('menuitem', { name: '添加文本输入', exact: true }).click();
    await expect.poll(() => graph().nodes.length).toBe(2);
    const created = graph().nodes.find(node => node.id !== 'source')!;
    expect(created.config).toMatchObject({ text: '{{node:source}}', content: { template: '{{node:source}}', mentions: ['source'] } });
    expect(graph().edges).toEqual([expect.objectContaining({ source: 'source', target: created.id })]);
    await expect(page.locator('.node-inspector .rich-mention')).toHaveText('@引用来源');
    await expect(page.getByRole('button', { name: '制作设置' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'MV 工作台' })).toHaveCount(0);
    await expect(page.locator('.node-inspector')).not.toContainText('制作变量');
  });
}

test('copies selected text natively while preserving node copy and paste', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const graph = await openCanvas(page);
  const source = page.locator('.react-flow__node[data-id="source"]');
  await expect(source.locator('header, footer')).toHaveCount(0);
  await source.click({ position: { x: 8, y: 8 } });
  await page.keyboard.press('Control+c');
  await page.keyboard.press('Control+v');
  await expect.poll(() => graph().nodes.length).toBe(2);
  await source.locator('.flow-text-input-preview p').evaluate(element => {
    const range = document.createRange(); range.selectNodeContents(element);
    window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(range);
  });
  await page.keyboard.press('Control+c');
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('复制这段正文，不复制节点。');
  const name = page.getByRole('textbox', { name: '节点名称', exact: true });
  await name.fill('可复制名称');
  await name.selectText();
  await page.keyboard.press('Control+c');
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('可复制名称');
  expect(graph().nodes).toHaveLength(2);
});

test('cancels reference creation and offers keyboard-accessible actions near the window edge', async ({ page }) => {
  const graph = await openCanvas(page);
  await dragReferenceToBlank(page);
  await expect(page.getByRole('menu')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);
  expect(graph().nodes).toHaveLength(1);
  const pane = (await page.locator('.react-flow__pane').boundingBox())!;
  await page.mouse.click(pane.x + pane.width - 5, pane.y + pane.height - 160, { button: 'right' });
  const menu = page.getByRole('menu', { name: '画布操作' });
  await expect(menu.getByRole('menuitem', { name: '添加视频生成' })).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: '粘贴节点' })).toBeDisabled();
  const box = (await menu.boundingBox())!;
  expect(box.y + box.height).toBeLessThanOrEqual(900);
  expect(box.x + box.width).toBeLessThanOrEqual(1440);
  await page.keyboard.press('ArrowDown');
  await expect(menu.getByRole('menuitem', { name: '添加参考素材' })).toBeFocused();
  await menu.getByRole('menuitem', { name: '添加图片生成' }).click();
  await expect.poll(() => graph().nodes.length).toBe(2);
  expect(graph().nodes[1]?.type).toBe('generate.image');
});

test('renames and duplicates a node from its context menu', async ({ page }) => {
  const graph = await openCanvas(page);
  const source = page.locator('.react-flow__node[data-id="source"]');
  const menu = page.getByRole('menu', { name: '节点操作' });
  const openMenu = () => source.click({ button: 'right', position: { x: 8, y: 8 } });
  await openMenu();
  await menu.getByRole('menuitem', { name: '重命名', exact: true }).click();
  const name = page.getByRole('textbox', { name: '节点名称', exact: true });
  await expect(name).toBeFocused();
  await name.fill('重命名正文');
  await source.click({ position: { x: 8, y: 8 } });
  await openMenu();
  await menu.getByRole('menuitem', { name: /^创建副本/ }).click();
  await expect.poll(() => graph().nodes.length).toBe(2);
  const duplicate = graph().nodes.find(node => node.id !== 'source')!;
  expect(duplicate.name).toContain('重命名正文');
  expect(duplicate.config).toMatchObject({ text: '复制这段正文，不复制节点。' });
  expect(duplicate.height).toBe(98);
  await page.getByRole('button', { name: '适应画布', exact: true }).click();
});
