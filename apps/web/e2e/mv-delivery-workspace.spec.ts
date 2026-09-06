import { expect, test } from '@playwright/test';
import { canvasGraphSchema } from '@uvb/contracts';

const now = '2026-09-06T09:00:00.000Z';

test('shows MV delivery next steps and resolves a deferred tail frame from its runtime', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  let extracted = false;
  const project = { id: 'project-mv', name: '夜行 · 成片工作台', settingsRevision: 0, productionContext: { visualStyle: '', cameraLanguage: '', audioBaseline: '', qualityRules: '', negativePrompt: '', characters: [] }, deletedAt: null, createdAt: now, updatedAt: now };
  const graph = canvasGraphSchema.parse({
    nodes: [
      { id: 'mv-master-audio', type: 'asset.reference', name: '原曲 · 夜行', position: { x: 0, y: -200 }, config: { assetIds: ['master-audio'] } },
      { id: 'opening', type: 'generate.video', name: '沿街前行', position: { x: 0, y: 0 }, config: { prompt: '夜晚街道中的人物', durationSeconds: 5, mv: { takeId: 'S01', event: '人物沿雨后的街道缓慢前行', audienceInformation: '建立夜晚归途的情绪' }, editMapping: { timelineStartMs: 0, timelineEndMs: 5000, sourceStartMs: 0, sourceEndMs: 5000 } } },
      { id: 'tail-frame', type: 'asset.reference', name: '上一镜尾帧', position: { x: 300, y: 0 }, config: { assetIds: [], videoFrame: { sourceNodeId: 'opening', selection: { position: 'last' } } } },
      { id: 'following', type: 'generate.video', name: '走向路灯', position: { x: 600, y: 0 }, config: { prompt: '承接上一镜人物走向路灯', durationSeconds: 5, mv: { takeId: 'S02', event: '人物沿原有方向走向路灯', audienceInformation: '保持服装和运动方向连续', startState: '人物位于画面左侧', endState: '人物进入暖光区域' }, editMapping: { timelineStartMs: 5000, timelineEndMs: 10000, sourceStartMs: 0, sourceEndMs: 5000 } } },
    ],
    edges: [{ id: 'opening-tail', source: 'opening', target: 'tail-frame', referenceRole: 'motion' }, { id: 'tail-following', source: 'tail-frame', target: 'following', referenceRole: 'keyframe' }], groups: [], viewport: { x: 0, y: 0, zoom: 1 },
  });
  const canvas = { id: 'canvas-mv', projectId: 'project-mv', name: 'MV 主场景', sortOrder: 0, revision: 1, productionContext: { location: '', geo: '', lighting: '', axis: '', ambience: '', characterIds: [] }, deletedAt: null, graph, updatedAt: now };
  const frameUrl = 'http://127.0.0.1:55100/fixtures/runtime-tail-frame.svg';
  await page.route('**/fixtures/runtime-tail-frame.svg', route => route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="960" height="540"><rect width="960" height="540" fill="#252b2d"/><path d="M0 500 650 170 960 400" fill="none" stroke="#71847e" stroke-width="3"/><circle cx="710" cy="120" r="35" fill="#d8c89d"/><text x="40" y="80" fill="#dce1de" font-size="32">上一镜尾帧 · 运行结果</text></svg>' }));
  await page.route('**/api/v1/**', async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace('/api/v1/', '');
    const user = { id: 'user-1', email: 'mv@example.com', displayName: 'MV User', role: 'USER', createdAt: now };
    if (path === 'setup/status') return route.fulfill({ json: { state: 'READY', runtime: 'local', databaseKind: 'sqlite', storageKind: 'local', issue: null } });
    if (path === 'auth/register') return route.fulfill({ json: { accessToken: 'mv-access-token', user } });
    if (path === 'auth/me') return route.fulfill({ json: user });
    if (path === 'projects') return route.fulfill({ json: [project] });
    if (path === 'projects/project-mv/canvases') { const { graph: _graph, ...summary } = canvas; return route.fulfill({ json: [summary] }); }
    if (path === 'projects/project-mv/canvases/canvas-mv' || path === 'projects/project-mv/canvas') return route.fulfill({ json: canvas });
    if (path === 'projects/project-mv/canvases/canvas-mv/agent-sessions/active') return route.fulfill({ json: null });
    if (path === 'projects/project-mv/canvases/canvas-mv/agent-sessions') return route.fulfill({ json: [] });
    if (path === 'runs/node-runtimes') return route.fulfill({ json: [{ nodeId: 'tail-frame', status: extracted ? 'SUCCEEDED' : 'RUNNING', input: null, output: extracted ? { assetIds: ['runtime-tail-image'] } : null, candidateAssetIds: extracted ? ['runtime-tail-image'] : [], errorMessage: null, artifacts: extracted ? [{ assetId: 'runtime-tail-image', kind: 'IMAGE', name: '夜行上一镜尾帧.png', url: frameUrl }] : [] }] });
    if (path === 'assets') return route.fulfill({ json: { items: [], total: 0, page: 1, pageSize: 100 } });
    if (['skills', 'comfyui-configs', 'text-provider-configs', 'image-provider-configs', 'runs'].includes(path)) return route.fulfill({ json: [] });
    if (path === 'generation-defaults') return route.fulfill({ json: { text: null, image: null, video: null } });
    if (path === 'agent-providers/codex') return route.fulfill({ json: { state: 'DISCONNECTED', account: null, login: null, preferences: { modelId: '', reasoningEffort: 'medium' }, proxyUrl: null, issue: null } });
    return route.fulfill({ status: 404, json: { code: 'NOT_MOCKED', message: path, requestId: 'mv-workspace-e2e' } });
  });
  await page.goto('/auth/register');
  await page.getByLabel('显示名称').fill('MV User');
  await page.getByLabel('邮箱').fill('mv@example.com');
  await page.getByLabel('密码').fill('password-123');
  await page.getByRole('button', { name: '创建账号' }).click();
  await page.goto('/projects/project-mv/canvas');
  await page.getByRole('button', { name: 'MV 工作台', exact: true }).click();
  const progress = page.getByLabel('成片进度', { exact: true });
  await expect(progress).toBeVisible();
  await expect(progress).toContainText('分镜 2');
  await expect(progress.getByRole('status')).toContainText('等待生成');
  await expect(progress.getByRole('button', { name: '查看镜头' })).toBeVisible();
  await expect(page.getByRole('button', { name: '导出完整 MV', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: '02 走向路灯', exact: true }).click();
  await page.getByText('本镜参考', { exact: true }).click();
  await expect(page.locator('.mv-reference')).toContainText('上一镜尾帧');
  await expect(page.getByText('等待来源视频就绪，生成时自动提取', { exact: true })).toBeVisible();
  await expect(page.getByAltText('上一镜尾帧', { exact: true })).toHaveCount(0);
  extracted = true;
  const image = page.getByAltText('上一镜尾帧', { exact: true });
  await expect(image).toHaveAttribute('src', frameUrl, { timeout: 7000 });
  await expect.poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth)).toBe(960);
  await expect(image).toHaveCSS('object-fit', 'contain');
  await expect(page.getByLabel('上一镜尾帧参考候选', { exact: true })).toHaveValue('runtime-tail-image');
  await expect(page.getByText('等待来源视频就绪，生成时自动提取', { exact: true })).toHaveCount(0);
  await expect(page.locator('.mv-timeline')).toContainText('原曲 · 夜行');
  await expect(page.locator('.mv-timeline')).toContainText('预览暂不可用');
  await expect(page.locator('.mv-timeline')).not.toContainText('尚未导入原曲');
  await expect(page.getByRole('button', { name: '预览剪辑', exact: true })).toBeDisabled();
  await page.screenshot({ path: '/tmp/uvb-mv-workbench.png' });
});
