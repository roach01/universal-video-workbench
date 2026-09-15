import { expect, test, type Page } from '@playwright/test';
import { canvasGraphSchema, type CanvasAgentEventDto } from '@uvb/contracts';

async function mockApp(page: Page, options: { disconnected?: boolean; modelFailure?: boolean; events?: CanvasAgentEventDto[] } = {}) {
  const now = new Date().toISOString();
  const brain = { provider: 'codex', modelId: 'test-model', reasoningEffort: 'high' };
  let settings = { brain }, modelCalls = 0;
  let modelFailure = options.modelFailure;
  const messages: Array<{ text: string; selectedNodeIds: string[] }> = [];
  const canvas = { id: 'canvas', projectId: 'project', name: '画布', revision: 0, sortOrder: 0, deletedAt: null, updatedAt: now, productionContext: {},
    graph: canvasGraphSchema.parse({ nodes: [{ id: 'source', name: '风格参考', type: 'input.text', position: { x: 80, y: 100 }, config: { text: '低饱和，柔和光线' } }], edges: [], viewport: { x: 0, y: 0, zoom: 1 } }) };
  const session = { id: 'session', projectId: 'project', canvasId: 'canvas', brain, status: 'IDLE', createdAt: now, updatedAt: now, questions: [], threads: [
    { id: 'root', parentThreadId: null, name: '主智能体', status: 'DONE' },
    ...(options.events ? [{ id: 'child', parentThreadId: 'root', name: '方案设计', status: 'DONE' }] : []),
  ] };
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(hasSession => {
    localStorage.setItem('uvb-session', JSON.stringify({ state: { accessToken: 'test-token' }, version: 0 }));
    if (hasSession) localStorage.setItem('canvas-agent:canvas', 'session');
  }, Boolean(options.events));
  await page.route('**/api/v1/**', async route => {
    const request = route.request(), path = new URL(request.url()).pathname.replace('/api/v1/', '');
    if (path === 'setup/status') return route.fulfill({ json: { state: 'READY', runtime: 'docker', databaseKind: 'sqlite', storageKind: 'local', issue: null } });
    if (path.startsWith('auth/')) return route.fulfill({ json: { id: 'user', email: 'test@example.com', role: 'ADMIN', displayName: 'Test' } });
    if (path === 'projects') return route.fulfill({ json: [{ id: 'project', name: '验收项目', settingsRevision: 0, productionContext: {}, deletedAt: null, createdAt: now, updatedAt: now }] });
    if (path === 'projects/project/canvases') return route.fulfill({ json: [canvas] });
    if (path === 'projects/project/canvases/canvas') return route.fulfill({ json: canvas });
    if (path === 'assets') return route.fulfill({ json: { items: [], total: 0, page: 1, pageSize: 100 } });
    if (path === 'generation-defaults') return route.fulfill({ json: { text: null, image: null, video: null } });
    if (path === 'autodl-config') return route.fulfill({ json: null });
    if (path === 'video-integrations/scail/config') return route.fulfill({ json: { baseUrl: '', enabled: false, hasToken: false } });
    if (path === 'text-provider-configs/media-naming-preference') return route.fulfill({ json: { textProviderConfigId: null, textModelId: null } });
    if (path === 'canvas-agent/settings') {
      if (request.method() === 'PUT') settings = request.postDataJSON();
      return route.fulfill({ json: settings });
    }
    if (path === 'agent-providers/codex') return route.fulfill({ json: { state: options.disconnected ? 'DISCONNECTED' : 'CONNECTED', account: null, login: null, issue: null, proxyUrl: null, preferences: brain } });
    if (path === 'agent-providers/codex/models') {
      modelCalls++;
      if (modelFailure) return route.fulfill({ status: 502, json: { error: { code: 'MODELS_FAILED', message: '模型服务暂时不可用' } } });
      return route.fulfill({ json: ['test-model', 'other-model'].map((id, index) => ({ id, displayName: index ? '另一个模型' : '验收模型', isDefault: !index, defaultReasoningEffort: 'high', supportedReasoningEfforts: [{ effort: 'high', description: '' }, { effort: 'low', description: '' }] })) });
    }
    if (path === 'canvas-agent/sessions') return route.fulfill({ json: request.method() === 'POST' ? session : options.events ? [session] : [] });
    if (path === 'canvas-agent/sessions/session/messages') { messages.push(request.postDataJSON()); return route.fulfill({ json: session }); }
    if (path === 'canvas-agent/sessions/session/events') return route.fulfill({ contentType: 'text/event-stream', body: [{ type: 'snapshot', session }, ...(options.events ?? []).map(event => ({ type: 'event', event }))].map(payload => 'data: ' + JSON.stringify(payload) + '\n\n').join('') });
    return route.fulfill({ json: [] });
  });
  return { messages, settings: () => settings, modelCalls: () => modelCalls, restoreCatalog: () => { modelFailure = false; } };
}

test('shows Codex models before login and saves defaults from the shared settings modal', async ({ page }) => {
  const app = await mockApp(page, { disconnected: true });
  await page.goto('/settings#canvas-agent-settings');
  await page.getByRole('button', { name: '配置智能体', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '配置画布智能体', exact: true });
  await expect(dialog).toContainText('Codex 账号 · 未登录');
  await dialog.getByRole('combobox', { name: '智能体模型', exact: true }).click();
  await expect(page.getByRole('option', { name: '验收模型', exact: true })).toBeVisible();
  await page.getByRole('option', { name: '另一个模型', exact: true }).click();
  await expect(dialog.getByRole('button', { name: '设备码登录', exact: true })).toBeVisible();
  await expect(dialog.locator('footer').getByRole('button', { name: '保存配置' })).toBeInViewport();
  await page.screenshot({ path: '../../artifacts/agent-settings-models.png' });
  await dialog.getByRole('button', { name: '保存配置', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(app.settings().brain.modelId).toBe('other-model');
  expect(app.modelCalls()).toBeGreaterThan(0);
});

test('shows a failed model request and recovers on explicit retry', async ({ page }) => {
  const app = await mockApp(page, { disconnected: true, modelFailure: true });
  await page.goto('/settings');
  await page.getByRole('button', { name: '配置智能体', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '配置画布智能体' });
  await expect(dialog).toContainText('模型列表加载失败');
  app.restoreCatalog();
  const previousCalls = app.modelCalls();
  await dialog.getByRole('button', { name: '刷新模型', exact: true }).click();
  await expect(dialog.getByRole('combobox', { name: '智能体模型', exact: true })).toContainText('验收模型');
  expect(app.modelCalls()).toBe(previousCalls + 1);
});

test('switches to the node inspector on repeated node clicks and retains a Tiptap mention draft', async ({ page }) => {
  const app = await mockApp(page);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/projects/project/canvases/canvas');
  const source = page.locator('.react-flow__node[data-id="source"]');
  const agentTab = page.getByRole('tab', { name: '智能体', exact: true });
  await source.click({ position: { x: 8, y: 8 } });
  await agentTab.click();
  const editor = page.locator('.canvas-agent-composer .tiptap[contenteditable="true"]');
  await editor.fill('基于 @');
  await page.locator('.mention-suggestions button').filter({ hasText: '风格参考' }).click();
  await expect(editor.locator('.rich-mention')).toContainText('@风格参考');
  await page.keyboard.insertText(' 做三个方案');
  await source.click({ position: { x: 8, y: 8 } });
  await expect(page.getByRole('tab', { name: '节点', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('textbox', { name: '节点名称', exact: true })).toHaveValue('风格参考');
  await agentTab.click();
  await expect(editor).toContainText('做三个方案');
  await expect(editor.locator('.rich-mention')).toContainText('@风格参考');
  await expect(page.getByRole('combobox', { name: '智能体模型', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: '发送', exact: true }).click();
  await expect.poll(() => app.messages.length).toBe(1);
  expect(app.messages[0]).toMatchObject({ text: expect.stringContaining('{{node:source}}'), selectedNodeIds: ['source'] });
  await expect(editor).toHaveText('');
  await page.getByRole('tab', { name: '节点', exact: true }).click();
  await page.keyboard.press('ArrowRight');
  await expect(agentTab).toBeFocused();
  expect(errors).toEqual([]);
});

test('expands tool arguments/results and opens a child conversation with its task and tools', async ({ page }) => {
  const event = (id: number, type: string, threadId: string, data: Record<string, unknown>): CanvasAgentEventDto => ({ id, type, threadId, data, createdAt: '2026-09-15T12:00:00Z' });
  await mockApp(page, { events: [
    event(1, 'user.message', 'root', { text: '参考 {{node:source}}', references: [{ nodeId: 'source', name: '风格参考' }] }),
    event(2, 'tool.started', 'root', { callId: 'read', tool: 'canvas_inspect', arguments: { nodeIds: ['source'] } }),
    event(3, 'tool.completed', 'root', { callId: 'read', tool: 'canvas_inspect', success: true, durationMs: 125, output: [{ type: 'text', text: '{"reference":"低饱和，柔和光线"}' }] }),
    event(4, 'collaboration', 'root', { itemId: 'delegate', tool: 'spawnAgent', status: 'completed', receiverThreadIds: ['child'], prompt: '请设计三个构图方案' }),
    event(5, 'thread.task', 'child', { itemId: 'task', text: '请设计三个构图方案' }),
    event(6, 'tool.started', 'child', { callId: 'write', tool: 'canvas_apply', arguments: { baseRevision: 0, operations: [{ type: 'node.create', name: '方案一' }] } }),
    event(7, 'tool.completed', 'child', { callId: 'write', tool: 'canvas_apply', success: true, durationMs: 210, output: [{ type: 'text', text: '{"revision":1}' }] }),
    event(8, 'message.delta', 'child', { itemId: 'reply', text: '三个方案' }),
    event(9, 'message', 'child', { itemId: 'reply', text: '三个方案已完成。' }),
  ] });
  await page.goto('/projects/project/canvases/canvas');
  await page.getByRole('tab', { name: '智能体', exact: true }).click();
  const pane = page.getByRole('tabpanel', { name: '智能体', exact: true });
  await expect(pane).toContainText('参考 @风格参考');
  const tool = pane.locator('.canvas-agent-tool').filter({ has: page.locator('summary', { hasText: '查看画布' }) });
  await expect(tool).toHaveCount(1);
  await tool.locator('summary').first().click();
  await tool.getByText('调用参数', { exact: true }).click();
  await expect(tool.locator('pre').filter({ hasText: 'nodeIds' })).toContainText('source');
  await tool.getByText('返回结果', { exact: true }).click();
  await expect(tool).toContainText('低饱和，柔和光线');
  await pane.locator('.canvas-agent-team button').filter({ hasText: '方案设计' }).click();
  await expect(pane.locator('.canvas-agent-thread-header')).toContainText('方案设计');
  await expect(pane).toContainText('请设计三个构图方案');
  await expect(pane.locator('.canvas-agent-message.agent')).toHaveText('方案设计三个方案已完成。');
  await pane.locator('.canvas-agent-tool > summary').filter({ hasText: '修改画布' }).click();
  await pane.getByText('调用参数', { exact: true }).click();
  await expect(pane.locator('pre').filter({ hasText: 'node.create' })).toContainText('方案一');
  await page.screenshot({ path: '../../artifacts/agent-child-tools.png' });
  await pane.getByRole('button', { name: '返回主对话' }).click();
  await expect(pane).toContainText('参考 @风格参考');
  await expect(pane.locator('.canvas-agent-message.agent')).toHaveCount(0);
});
