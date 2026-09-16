import { expect, test } from '@playwright/test';
import { applyCanvasChanges, canvasGraphSchema, type CanvasChangeSet } from '@uvb/contracts';

test('abandons an uncertain submission on the canvas and runs the edited node', async ({ page }, testInfo) => {
  const now = new Date().toISOString();
  const canvas = { id: 'canvas', projectId: 'project', name: '画布', revision: 0, sortOrder: 0, deletedAt: null, updatedAt: now,
    graph: canvasGraphSchema.parse({ nodes: [
      { id: 'shot', name: '02 | 00:09–00:18 镂空栏位', type: 'generate.video', position: { x: 80, y: 100 },
        config: { provider: 'autodl', autoDlModel: 'minimax_h3_lightx2v_v5_15s', prompt: '原提示词', durationSeconds: 9, resolution: '768p', aspectRatio: '16:9' } },
      { id: 'text', name: '分镜说明', type: 'input.text', position: { x: 80, y: 340 }, config: { text: '镜头沿栏杆缓慢推进。' } },
    ], edges: [], viewport: { x: 0, y: 0, zoom: 1 } }) };
  const changes: CanvasChangeSet[] = [];
  let abandoned = false;
  let abandonCalls = 0;
  const submissions: { prompt: string; mode: string }[] = [];
  const runtime = () => ({ id: 'nr-shot', runId: 'run', nodeId: 'shot', nodeType: 'generate.video', attempt: 1, provider: 'autodl', providerTaskId: null,
    status: abandoned ? 'CANCELLED' : 'NEEDS_REVIEW', errorCategory: abandoned ? 'PROVIDER_SUBMISSION_ABANDONED' : 'AMBIGUOUS_SUBMISSION',
    errorMessage: abandoned ? '已放弃本次提交' : 'AutoDL 提交超时，未收到任务回执', diagnostic: null, input: null, output: null, artifacts: [],
    startedAt: now, finishedAt: now, updatedAt: now });
  const run = () => ({ id: 'run', projectId: 'project', canvasId: 'canvas', mode: 'NODE', targetNodeId: 'shot', attempt: 1, progress: 100,
    status: runtime().status, errorCategory: runtime().errorCategory, errorMessage: runtime().errorMessage, diagnostic: null,
    createdAt: now, updatedAt: now, nodeRuns: [runtime()], artifacts: [] });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => localStorage.setItem('uvb-session', JSON.stringify({ state: { accessToken: 'test-token' }, version: 0 })));
  await page.route('**/api/v1/**', async route => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace('/api/v1/', '');
    if (path === 'setup/status') return route.fulfill({ json: { state: 'READY', runtime: 'docker', databaseKind: 'sqlite', storageKind: 'local', issue: null } });
    if (path.startsWith('auth/')) return route.fulfill({ json: { id: 'user', email: 'test@example.com', role: 'USER', displayName: 'Test' } });
    if (path === 'projects') return route.fulfill({ json: [{ id: 'project', name: '提交处理验收', settingsRevision: 0, productionContext: {}, deletedAt: null, createdAt: now, updatedAt: now }] });
    if (path === 'projects/project/canvases') return route.fulfill({ json: [canvas] });
    if (path === 'projects/project/canvases/canvas/operations') {
      const input = request.postDataJSON();
      canvas.graph = applyCanvasChanges(canvas.graph, input.changes);
      const result = { requestId: input.requestId, baseRevision: canvas.revision, revision: ++canvas.revision, changes: input.changes, idMap: {}, diagnostics: [] };
      changes.push(result);
      return route.fulfill({ json: result });
    }
    if (path === 'projects/project/canvases/canvas/changes') return route.fulfill({ json: changes.filter(change => change.revision > Number(url.searchParams.get('after'))) });
    if (path === 'projects/project/canvases/canvas') return route.fulfill({ json: canvas });
    if (path === 'assets') return route.fulfill({ json: { items: [], total: 0, page: 1, pageSize: 100 } });
    if (path === 'generation-defaults') return route.fulfill({ json: { text: null, image: null, video: null } });
    if (path === 'autodl-config') return route.fulfill({ json: { id: 'autodl', enabled: true, apiTokenHint: 'configured', models: ['minimax_h3_lightx2v_v5_15s'], createdAt: now, updatedAt: now } });
    if (path === 'runs/node-runtimes') return route.fulfill({ json: [runtime()] });
    if (path === 'runs/run/nodes/nr-shot/abandon-submission') {
      expect(request.postDataJSON()).toEqual({ attempt: 1 });
      abandoned = true; abandonCalls++;
      return route.fulfill({ json: run() });
    }
    if (path === 'runs' && request.method() === 'POST') {
      const shot = canvas.graph.nodes.find(node => node.id === 'shot')!;
      submissions.push({ prompt: shot.type === 'generate.video' ? shot.config.prompt : '', mode: request.postDataJSON().mode });
      return route.fulfill({ json: { ...run(), id: 'new-run', status: 'QUEUED' } });
    }
    if (path === 'runs') return route.fulfill({ json: [run()] });
    if (path === 'runs/run' || path === 'runs/new-run') return route.fulfill({ json: run() });
    return route.fulfill({ json: [] });
  });
  await page.goto('/projects/project/canvases/canvas');
  const node = page.locator('.react-flow__node[data-id="shot"]');
  await expect(node).toBeVisible();
  await node.hover();
  await expect(node.getByRole('button', { name: '放弃本次提交' })).toHaveCount(0);
  await node.click({ position: { x: 8, y: 8 } });
  const abandon = node.getByRole('button', { name: '放弃本次提交' });
  await expect(abandon).toBeVisible();
  await expect(node.getByRole('button', { name: '运行到此节点' })).toBeDisabled();
  await node.screenshot({ path: testInfo.outputPath('selected-awaiting.png') });
  const viewport = await page.locator('.react-flow__viewport').getAttribute('style');
  await abandon.click();
  await expect(node.getByText('已放弃 · 可重新运行')).toBeVisible();
  expect(abandonCalls).toBe(1);
  expect(submissions).toEqual([]);
  expect(await page.locator('.react-flow__viewport').getAttribute('style')).toBe(viewport);
  await expect(node).toHaveClass(/selected/);
  // Read again from the server; abandonment is not merely a local UI flag.
  await page.reload();
  await expect(node.getByText('已放弃 · 可重新运行')).toBeVisible();
  await node.click({ position: { x: 8, y: 8 } });
  const editor = page.locator('.node-inspector [contenteditable="true"]').first();
  await editor.fill('调整后：镜头沿栏杆平稳推进，人物保持静止。');
  await node.getByRole('button', { name: '运行到此节点' }).click();
  await expect.poll(() => submissions).toEqual([{ prompt: '调整后：镜头沿栏杆平稳推进，人物保持静止。', mode: 'THROUGH' }]);
  await page.screenshot({ path: testInfo.outputPath('canvas-after-abandon.png') });
});
