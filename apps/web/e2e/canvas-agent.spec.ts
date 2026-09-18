import { expect, test, type Page } from '@playwright/test';
import { canvasGraphSchema, type CanvasAgentEventDto } from '@uvb/contracts';

async function mockApp(page: Page, options: { disconnected?: boolean; modelFailure?: boolean; events?: CanvasAgentEventDto[]; childName?: string } = {}) {
  const now = new Date().toISOString();
  const brain = { provider: 'codex', modelId: 'test-model', reasoningEffort: 'high' };
  let settings = { brain }, modelCalls = 0;
  let modelFailure = options.modelFailure;
  const messages: Array<{ text: string; selectedNodeIds: string[] }> = [];
  const canvas = { id: 'canvas', projectId: 'project', name: '画布', revision: 0, sortOrder: 0, deletedAt: null, updatedAt: now, productionContext: {},
    graph: canvasGraphSchema.parse({ nodes: [{ id: 'source', name: '风格参考', type: 'input.text', position: { x: 80, y: 100 }, config: { text: '低饱和，柔和光线' } }], edges: [], viewport: { x: 0, y: 0, zoom: 1 } }) };
  const session = { id: 'session', title: '参考人物的故事与分镜', projectId: 'project', canvasId: 'canvas', brain, status: 'IDLE', createdAt: now, updatedAt: now, questions: [], threads: [
    { id: 'root', parentThreadId: null, name: '主智能体', status: 'DONE' },
    ...(options.events ? [{ id: 'child', parentThreadId: 'root', name: options.childName ?? '方案设计', status: 'DONE' }] : []),
    ...(options.events?.some(event => event.threadId === 'grandchild') ? [{ id: 'grandchild', parentThreadId: 'child', name: '素材调研', status: 'DONE' }] : []),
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
    if (path === 'canvas-agent/sessions') return route.fulfill({ json: request.method() === 'POST' ? session : options.events ? [session, { ...session, id: 'history', title: '城市夜景风格探索', status: 'STOPPED', threads: [] }] : [] });
    if (path === 'canvas-agent/sessions/session/messages') { messages.push(request.postDataJSON()); return route.fulfill({ json: session }); }
    if (path === 'canvas-agent/sessions/session/events') return route.fulfill({ contentType: 'text/event-stream', body: [{ type: 'snapshot', session }, ...(options.events ?? []).map(event => ({ type: 'event', event }))].map(payload => 'data: ' + JSON.stringify(payload) + '\n\n').join('') });
    if (path === 'canvas-agent/sessions/history/events') return route.fulfill({ contentType: 'text/event-stream', body: 'data: ' + JSON.stringify({ type: 'snapshot', session: { ...session, id: 'history', title: '城市夜景风格探索', status: 'STOPPED', threads: [] } }) + '\n\ndata: ' + JSON.stringify({ type: 'event', event: { id: 101, type: 'user.message', threadId: null, data: { text: '探索城市的夜景风格' }, createdAt: now } }) + '\n\n' });
    return route.fulfill({ json: [] });
  });
  return { messages, settings: () => settings, modelCalls: () => modelCalls, restoreCatalog: () => { modelFailure = false; } };
}

test('collapses both panels while retaining the Agent draft, node selection and viewport', async ({ page }) => {
  await mockApp(page);
  await page.goto('/projects/project/canvases/canvas');
  const source = page.locator('.react-flow__node[data-id="source"]');
  await source.click({ position: { x: 8, y: 8 } });
  await page.getByRole('tab', { name: '智能体', exact: true }).click();
  const editor = page.locator('.canvas-agent-composer .tiptap[contenteditable="true"]');
  await editor.fill('分析音频的节奏，保留这条草稿');
  const stage = page.locator('.flow-stage');
  const originalWidth = (await stage.boundingBox())!.width;
  const viewport = await page.locator('.react-flow__viewport').getAttribute('style');
  for (const side of ['左', '右']) {
    await page.getByRole('button', { name: `收起${side}侧面板`, exact: true }).click();
    await expect(page.getByRole('button', { name: `展开${side}侧面板`, exact: true })).toHaveAttribute('aria-expanded', 'false');
  }
  await expect(page.locator('.palette-slot')).toBeHidden();
  await expect(page.locator('.canvas-side-panel')).toBeHidden();
  expect((await stage.boundingBox())!.width).toBeGreaterThan(originalWidth + 600);
  await page.screenshot({ path: '../../artifacts/canvas-focus.png' });
  for (const side of ['左', '右']) await page.getByRole('button', { name: `展开${side}侧面板`, exact: true }).click();
  await expect(editor).toBeVisible();
  await expect(editor).toHaveText('分析音频的节奏，保留这条草稿');
  await expect(source).toHaveClass(/selected/);
  expect(await page.locator('.react-flow__viewport').getAttribute('style')).toBe(viewport);
  expect((await stage.boundingBox())!.width).toBe(originalWidth);
  await page.screenshot({ path: '../../artifacts/canvas-panels-restored.png' });
  await page.setViewportSize({ width: 1000, height: 800 });
  for (const side of ['左', '右']) {
    const button = page.getByRole('button', { name: `收起${side}侧面板`, exact: true });
    await expect(button).toBeInViewport();
    await button.click();
  }
  await expect(editor).toBeHidden();
});

test('saves audio input independently from image capability in provider settings', async ({ page }) => {
  await mockApp(page);
  let saved: Record<string, any> | undefined;
  const provider = { id: 'audio-config', name: '声音模型', kind: 'openai-compatible', baseUrl: 'https://audio.example.test/v1', apiKeyHint: '••••test', models: [{ id: 'audio-model', source: 'discovered', supportsVision: false, supportsAudio: false }] };
  await page.route('**/api/v1/text-provider-configs', route => route.fulfill({ json: [provider] }));
  await page.route('**/api/v1/text-provider-configs/audio-config', route => {
    saved = route.request().postDataJSON();
    provider.models[0]!.supportsAudio = saved!.audioModelIds.includes('audio-model');
    return route.fulfill({ json: provider });
  });
  await page.goto('/settings#text-provider-settings');
  await page.getByRole('button', { name: '编辑 声音模型', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '编辑 声音模型', exact: true });
  await dialog.getByRole('checkbox', { name: 'audio-model 支持音频输入', exact: true }).check();
  await expect(dialog.getByRole('checkbox', { name: 'audio-model 支持图片输入', exact: true })).not.toBeChecked();
  await expect(dialog.getByRole('button', { name: '保存模型能力', exact: true })).toBeInViewport();
  await page.screenshot({ path: '../../artifacts/audio-model-settings.png' });
  await dialog.getByRole('button', { name: '保存模型能力', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(saved).toMatchObject({ audioModelIds: ['audio-model'], visionModelIds: [] });
  await page.getByRole('button', { name: '编辑 声音模型', exact: true }).click();
  await expect(dialog.getByRole('checkbox', { name: 'audio-model 支持音频输入', exact: true })).toBeChecked();
});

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

test('keeps history beside the conversation heading, shows model titles and restores the selected session', async ({ page }) => {
  await mockApp(page, { events: [{ id: 1, type: 'user.message', threadId: 'root', data: { text: '根据人物创作故事分镜' }, createdAt: '2026-09-15T12:00:00Z' }] });
  await page.goto('/projects/project/canvases/canvas');
  await page.getByRole('tab', { name: '智能体', exact: true }).click();
  const pane = page.getByRole('tabpanel', { name: '智能体', exact: true });
  await expect(pane.locator('.canvas-agent-configuration')).toHaveText('Codex · test-model · high');
  await expect(pane.getByRole('link', { name: /设置/ })).toHaveCount(0);
  await expect(pane.locator('.canvas-agent-team')).toHaveCount(0);
  const history = pane.locator('.canvas-agent-header').getByRole('button', { name: '历史', exact: true });
  await history.click();
  const dialog = page.getByRole('dialog', { name: '历史对话', exact: true });
  await expect(dialog.getByRole('button', { name: /参考人物的故事与分镜/ })).toHaveAttribute('aria-current', 'true');
  await page.screenshot({ path: '../../artifacts/agent-session-history.png' });
  await dialog.getByRole('button', { name: /城市夜景风格探索/ }).click();
  await expect(dialog).toHaveCount(0);
  await expect(history).toBeFocused();
  await expect(pane).toContainText('探索城市的夜景风格');
  await expect(pane).not.toContainText('根据人物创作故事分镜');
  expect(await page.evaluate(() => localStorage.getItem('canvas-agent:canvas'))).toBe('history');
  await pane.getByRole('button', { name: '新会话', exact: true }).click();
  await expect(pane).not.toContainText('探索城市的夜景风格');
  expect(await page.evaluate(() => localStorage.getItem('canvas-agent:canvas'))).toBeNull();
});

test('navigates nested autonomous agents inside a single modal starting with the initial prompt', async ({ page }) => {
  const event = (id: number, type: string, threadId: string, data: Record<string, unknown>): CanvasAgentEventDto => ({ id, type, threadId, data, createdAt: '2026-09-15T12:00:00Z' });
  await mockApp(page, { events: [
    event(1, 'collaboration', 'root', { itemId: 'spawn', tool: 'spawnAgent', receiverThreadIds: ['child'], prompt: '设计故事' }),
    event(2, 'thread.status', 'child', { status: 'RUNNING' }),
    event(3, 'tool.started', 'child', { callId: 'read', tool: 'canvas_inspect' }),
    event(4, 'thread.task', 'child', { itemId: 'task', text: '设计故事的初始提示词' }),
    event(5, 'collaboration', 'child', { itemId: 'nested', tool: 'spawnAgent', receiverThreadIds: ['grandchild'], prompt: '查找合适素材' }),
    event(6, 'thread.task', 'grandchild', { itemId: 'nested-task', text: '查找合适素材的初始提示词' }),
    event(7, 'message', 'grandchild', { itemId: 'reply', text: '已找到三个素材' }),
    event(8, 'thread.status', 'grandchild', { status: 'DONE' }),
  ] });
  await page.goto('/projects/project/canvases/canvas');
  await page.getByRole('tab', { name: '智能体', exact: true }).click();
  await page.locator('.canvas-agent-collaborator').filter({ hasText: '方案设计' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.locator('.canvas-agent-thread-transcript > :first-child')).toContainText('设计故事的初始提示词');
  await dialog.getByRole('button', { name: /素材调研/ }).click();
  await expect(dialog).toHaveCount(1);
  await expect(dialog).toHaveAccessibleName('素材调研');
  await expect(dialog).toContainText('查找合适素材的初始提示词');
  await expect(dialog).toContainText('已找到三个素材');
  await expect(dialog.locator('.canvas-agent-state')).toContainText('完成');
  await dialog.getByRole('button', { name: '返回上级智能体' }).click();
  await expect(dialog).toHaveAccessibleName('方案设计');
  await expect(dialog).toContainText('设计故事的初始提示词');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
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

test('aligns the Agent settings card with its heading and other configuration sections', async ({ page }) => {
  await mockApp(page);
  await page.goto('/settings');
  const card = page.locator('#canvas-agent-settings .comfy-config-card');
  for (const width of [1664, 1280]) {
    await page.setViewportSize({ width, height: 960 });
    await expect(card).toBeVisible();
    const cardBox = (await card.boundingBox())!;
    const headingBox = (await page.locator('#canvas-agent-settings .settings-section-heading').boundingBox())!;
    const defaultsBox = (await page.locator('.generation-defaults-panel > header').boundingBox())!;
    expect(Math.abs(cardBox.x - headingBox.x)).toBeLessThan(1);
    expect(Math.abs(cardBox.width - headingBox.width)).toBeLessThan(1);
    expect(Math.abs(cardBox.x - defaultsBox.x)).toBeLessThan(1);
    expect(Math.abs(cardBox.width - defaultsBox.width)).toBeLessThan(1);
    if (width === 1664) await page.screenshot({ path: '../../artifacts/agent-settings-alignment.png' });
  }
});

test('renders Markdown and compact AI-named phases without overflowing the sidebar', async ({ page }) => {
  const event = (id: number, type: string, data: Record<string, unknown>, threadId = 'root'): CanvasAgentEventDto => ({ id, type, threadId, data, createdAt: '2026-09-15T12:00:00Z' });
  const longName = 'storyboard_first_half_' + '人物出场与情绪变化'.repeat(12);
  const calls = Array.from({ length: 6 }, (_, index) => [
    event(2 + index * 2, 'tool.started', { callId: 'read-' + index, tool: index ? 'canvas_inspect_asset' : 'music_search', stage: { id: 'root:0', name: '调研歌曲与参考' }, arguments: { query: '测试歌曲' } }),
    event(3 + index * 2, 'tool.completed', { callId: 'read-' + index, success: true, durationMs: 125 }),
  ]).flat();
  await mockApp(page, { childName: longName, events: [
    event(1, 'user.message', { text: '根据这首歌和参考人物，整理故事与分镜。' }), ...calls,
    event(14, 'tool.started', { callId: 'write', tool: 'canvas_apply', stage: { id: 'root:1', name: '写入内容' } }),
    event(15, 'tool.completed', { callId: 'write', success: true, durationMs: 210 }),
    event(16, 'message', { itemId: 'reply', text: '## 故事与分镜已整理\n\n沿用参考人物和 **16:9 写实画风**，完成三个段落。\n\n- 相遇：建立人物关系\n- 等待：情绪逐渐积累\n- 释怀：以远景结束\n\n| 视频配置 | 选择 |\n| --- | --- |\n| 服务 | AutoDL · MiniMax H3 |\n| 分辨率 | 768p |\n\n[歌曲来源](https://lrclib.net/docs)' }),
    event(17, 'thread.task', { itemId: 'task', text: '## 任务\n\n根据参考设计前三个段落，保持人物一致。' }, 'child'),
    event(18, 'message', { itemId: 'child-reply', text: '## 前半段分镜\n\n' + '连续长词_without_spaces_'.repeat(20) + '\n\n```json\n{"prompt":"' + 'long_value_'.repeat(40) + '"}\n```\n\n| 段落 | 描述 |\n| --- | --- |\n| 1 | ' + '画面描述'.repeat(30) + ' |' }, 'child'),
  ] });
  await page.goto('/projects/project/canvases/canvas');
  await page.getByRole('tab', { name: '智能体', exact: true }).click();
  const pane = page.getByRole('tabpanel', { name: '智能体', exact: true });
  const conversation = pane.locator('.canvas-agent-conversation');
  await expect(pane.getByRole('heading', { name: '故事与分镜已整理' })).toBeVisible();
  await expect(pane.locator('.agent-markdown strong')).toHaveText('16:9 写实画风');
  await expect(pane.getByRole('table')).toHaveCount(1);
  const phase = pane.locator('.canvas-agent-activity').filter({ has: page.locator(':scope > summary', { hasText: '调研歌曲与参考' }) });
  await expect(phase).not.toHaveAttribute('open');
  await expect(phase.locator(':scope > summary')).toContainText('6 项');
  await conversation.evaluate(element => { element.scrollTop = 0; });
  await page.screenshot({ path: '../../artifacts/agent-redesign-conversation.png' });
  await phase.locator(':scope > summary').click();
  await expect(phase.locator('.canvas-agent-tool > summary')).toHaveCount(6);
  await phase.locator(':scope > summary').click();
  const noOverflow = () => pane.locator('.canvas-agent-panel, .canvas-agent-conversation, .canvas-agent-team').evaluateAll(elements => elements.every(element => element.scrollWidth <= element.clientWidth + 1));
  expect(await noOverflow()).toBe(true);
  await pane.locator('.canvas-agent-collaborator').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: '前半段分镜' })).toBeVisible();
  expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  expect((await dialog.boundingBox())!.width).toBeGreaterThan(700);
  await expect(dialog.locator('footer').getByRole('button', { name: '关闭' })).toBeInViewport();
  await dialog.locator('.modal-body').evaluate(element => { element.scrollTop = 0; });
  await page.screenshot({ path: '../../artifacts/agent-redesign-long-content.png' });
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
    event(2, 'tool.started', 'root', { callId: 'read', tool: 'canvas_inspect', arguments: { nodeIds: ['source'] }, stage: { id: 'root:0', name: '调研' } }),
    event(3, 'tool.completed', 'root', { callId: 'read', tool: 'canvas_inspect', success: true, durationMs: 125, output: [{ type: 'text', text: '{"reference":"低饱和，柔和光线"}' }] }),
    event(4, 'collaboration', 'root', { itemId: 'delegate', tool: 'spawnAgent', status: 'completed', receiverThreadIds: ['child'], prompt: '请设计三个构图方案' }),
    event(5, 'thread.task', 'child', { itemId: 'task', text: '请设计三个构图方案' }),
    event(6, 'tool.started', 'child', { callId: 'write', tool: 'canvas_apply', arguments: { baseRevision: 0, operations: [{ type: 'node.create', name: '方案一' }] }, stage: { id: 'child:0', name: '写入内容' } }),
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
  await expect(tool).not.toBeVisible();
  await pane.locator('.canvas-agent-activity > summary').filter({ hasText: '调研' }).click();
  await tool.locator('summary').first().click();
  await tool.getByText('调用参数', { exact: true }).click();
  await expect(tool.locator('pre').filter({ hasText: 'nodeIds' })).toContainText('source');
  await tool.getByText('返回结果', { exact: true }).click();
  await expect(tool).toContainText('低饱和，柔和光线');
  const card = pane.locator('.canvas-agent-collaborator').filter({ hasText: '方案设计' });
  await card.click();
  const dialog = page.getByRole('dialog', { name: '方案设计', exact: true });
  await expect(dialog).toContainText('请设计三个构图方案');
  await expect(dialog.locator('.canvas-agent-thread-transcript > article').first()).toContainText('初始提示词');
  await expect(dialog.locator('.canvas-agent-message.agent')).toHaveText('方案设计三个方案已完成。');
  const scrollTop = await page.locator('.canvas-agent-conversation').evaluate(element => element.scrollTop);
  await page.mouse.move(1200, 500);
  await page.mouse.wheel(0, -800);
  expect(await page.locator('.canvas-agent-conversation').evaluate(element => element.scrollTop)).toBe(scrollTop);
  await dialog.locator('.canvas-agent-activity > summary').filter({ hasText: '写入内容' }).click();
  await dialog.locator('.canvas-agent-tool > summary').filter({ hasText: '修改画布' }).click();
  await dialog.getByText('调用参数', { exact: true }).click();
  await expect(dialog.locator('pre').filter({ hasText: 'node.create' })).toContainText('方案一');
  await page.screenshot({ path: '../../artifacts/agent-child-tools.png' });
  await dialog.locator('footer').getByRole('button', { name: '关闭' }).click();
  await expect(card).toBeFocused();
  expect(await pane.locator('.canvas-agent-conversation').evaluate(element => element.scrollTop)).toBe(scrollTop);
  await expect(pane).toContainText('参考 @风格参考');
  await expect(pane.locator('.canvas-agent-message.agent')).toHaveCount(0);
});
