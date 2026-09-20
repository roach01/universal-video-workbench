import { expect, test } from '@playwright/test';
import { AUTO_DL_MODEL_CAPABILITIES, compileComfyUiWorkflowTemplate } from '@uvb/contracts';

test.beforeEach(async ({ page }) => {
  const now = new Date().toISOString();
  const user = { id: 'admin', email: 'test@example.com', displayName: 'Test', role: 'ADMIN', createdAt: now };
  const workflow = { '1': { class_type: 'CLIPTextEncode', inputs: { text: '测试提示词' } } };
  const responses: Record<string, unknown> = {
    'setup/status': { state: 'READY', runtime: 'docker', databaseKind: 'sqlite', storageKind: 'local', issue: null },
    'auth/refresh': { accessToken: 'test-token', user },
    'auth/me': user,
    'generation-defaults': { text: null, image: null, video: null },
    'system-settings/generation': { concurrency: 8 },
    'text-provider-configs/media-naming-preference': { textProviderConfigId: null, textModelId: null },
    'text-provider-configs': [{
      id: 'text', name: 'DeepSeek', kind: 'deepseek', baseUrl: 'https://api.deepseek.com', apiKeyHint: 'test-***',
      models: [], modelsFetchedAt: null, createdAt: now, updatedAt: now,
    }],
    'image-provider-configs': [{
      id: 'image', name: '验收生图', protocol: 'openai-images', baseUrl: 'https://image.example/v1',
      apiKeyHint: 'test-***', models: ['test-image'], enabled: true,
    }],
    'autodl-config': {
      id: 'autodl', apiTokenHint: 'test-***', enabled: true, models: Object.keys(AUTO_DL_MODEL_CAPABILITIES), createdAt: now, updatedAt: now,
    },
    'video-integrations/scail/config': { baseUrl: 'http://host.docker.internal:8000', enabled: true, hasToken: true },
    'comfyui-configs': [{
      id: 'comfy', name: '验收 ComfyUI', serverUrl: 'http://localhost:8188', workflow,
      template: compileComfyUiWorkflowTemplate(workflow), createdAt: now, updatedAt: now,
    }],
  };
  await page.route('**/api/v1/**', route => {
    const path = new URL(route.request().url()).pathname.replace('/api/v1/', '');
    if (path === 'system-settings/generation' && route.request().method() === 'PUT') responses[path] = route.request().postDataJSON();
    return route.fulfill({ json: path in responses ? responses[path] : [] });
  });
});

test('saves generation concurrency in system settings and retains it after reload', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/settings');
  const input = page.getByRole('spinbutton', { name: '生成任务并发数' });
  await expect(input).toHaveValue('8');
  await input.fill('3');
  await page.getByRole('button', { name: '保存并发设置' }).click();
  await expect(page.getByText('生成任务并发数已保存')).toBeVisible();
  await page.reload();
  await expect(input).toHaveValue('3');
  await input.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath('generation-settings.png') });
});

const editors = [
  { button: '编辑 DeepSeek', dialog: '编辑 DeepSeek', field: 'API Key' },
  { button: '编辑 验收生图', dialog: '编辑生图服务', field: '名称' },
  { button: '编辑 AutoDL', dialog: '编辑 AutoDL', field: 'AutoDL Token' },
  { button: '配置 Scail Web', dialog: '配置 Scail Web', field: 'Scail Web 地址' },
  { button: '编辑 验收 ComfyUI', dialog: '编辑 ComfyUI', field: '名称' },
];

test('only exposes Ext for APIMart and preserves the default image version', async ({ page }, testInfo) => {
  const provider = { id: 'apimart', name: 'APIMart', protocol: 'apimart-async', baseUrl: 'https://api.apimart.ai/v1', apiKeyHint: 'test', models: ['gpt-image-2.5-ext'], enabled: true };
  let defaults = { text: null, image: { imageProviderConfigId: 'apimart', imageModelId: 'gpt-image-2.5-ext', imageVersion: 'sunburst' }, video: null };
  await page.route('**/api/v1/image-provider-configs', route => route.fulfill({ json: [provider] }));
  await page.route('**/api/v1/generation-defaults', route => {
    if (route.request().method() === 'PUT') defaults = route.request().postDataJSON();
    return route.fulfill({ json: defaults });
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/settings');
  await expect(page.getByRole('combobox', { name: '默认生图模型' })).toContainText('gpt-image-2.5-ext');
  await expect(page.getByRole('combobox', { name: '默认图片版本' })).toContainText('Sunburst');
  await expect(page.getByRole('button', { name: '保存默认项' })).toBeDisabled();
  await page.getByRole('combobox', { name: '默认图片版本' }).click();
  await page.getByRole('option', { name: 'Flare', exact: true }).click();
  await page.getByRole('button', { name: '保存默认项' }).click();
  await expect.poll(() => defaults.image.imageVersion).toBe('flare');
  await page.reload();
  await expect(page.getByRole('combobox', { name: '默认图片版本' })).toContainText('Flare');
  await page.screenshot({ path: testInfo.outputPath('apimart-defaults.png') });
  await page.getByRole('button', { name: '新增生图服务', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '新增生图服务', exact: true });
  await expect(dialog.getByLabel('模型列表')).toHaveValue('gpt-image-2.5-ext');
  await expect(dialog.getByLabel('模型列表')).not.toBeEditable();
  await expect(dialog.getByText('添加 2.5 模型')).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('apimart-provider.png') });
});

test('keeps actions visible while long dialog content scrolls', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 600 });
  await page.goto('/settings');
  await page.getByRole('button', { name: '编辑 验收 ComfyUI', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '编辑 ComfyUI', exact: true });
  await expect(dialog.getByRole('button', { name: '取消', exact: true })).toBeInViewport();
  await expect(dialog.getByRole('button', { name: '保存配置', exact: true })).toBeInViewport();
  const footer = dialog.locator('footer');
  const before = await footer.boundingBox();
  const body = dialog.locator('.modal-body');
  await body.hover({ position: { x: 5, y: 40 } });
  await page.mouse.wheel(0, 1500);
  await expect.poll(() => body.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
  expect(await footer.boundingBox()).toEqual(before);
});

test('blocks background scrolling while a dialog is open and restores it on close', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 800 });
  await page.goto('/settings');
  const content = page.locator('.portal-content');
  const opener = page.getByRole('button', { name: '配置 Scail Web', exact: true });
  await opener.scrollIntoViewIfNeeded();
  const scrollTop = await content.evaluate(element => element.scrollTop);
  await opener.click();
  const dialog = page.getByRole('dialog', { name: '配置 Scail Web', exact: true });
  await expect(dialog).toBeVisible();
  await page.mouse.move(250, 100);
  await page.mouse.wheel(0, -600);
  // Wheel dispatch returns before the browser applies scrolling.
  await page.waitForTimeout(250);
  expect(await content.evaluate(element => element.scrollTop)).toBe(scrollTop);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(opener).toBeFocused();
  expect(await content.evaluate(element => element.scrollTop)).toBe(scrollTop);
  await page.mouse.move(400, 200);
  await page.mouse.wheel(0, -600);
  await expect.poll(() => content.evaluate(element => element.scrollTop)).toBeLessThan(scrollTop);
});

test('keeps keyboard focus inside the modal and supports its portaled select menu', async ({ page }) => {
  await page.goto('/settings');
  const opener = page.getByRole('button', { name: '新增生图服务', exact: true });
  await opener.click();
  const dialog = page.getByRole('dialog', { name: '新增生图服务', exact: true });
  await dialog.getByRole('button', { name: '关闭', exact: true }).focus();
  await page.keyboard.press('Shift+Tab');
  await expect(dialog.getByRole('button', { name: '保存配置', exact: true })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(dialog.getByRole('button', { name: '关闭', exact: true })).toBeFocused();
  await dialog.getByRole('combobox', { name: '生图接口协议' }).click();
  await page.getByRole('option', { name: /^OpenAI Images 兼容/ }).click();
  await expect(dialog.getByRole('combobox', { name: '生图接口协议' })).toContainText('OpenAI Images 兼容');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(opener).toBeFocused();
});

for (const viewport of [{ width: 1440, height: 1000 }, { width: 390, height: 844 }]) {
  for (const editor of editors) {
    test(`${editor.dialog} preserves settings scroll when opened and closed at ${viewport.width}px`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      await page.goto('/settings');
      const content = page.locator('.portal-content');
      const opener = page.getByRole('button', { name: editor.button, exact: true }).last();
      await expect(opener).toBeVisible();
      await content.evaluate(async element => {
        await Promise.all(element.getAnimations().map(animation => animation.finished));
      });
      await opener.evaluate(element => element.scrollIntoView({ block: 'center' }));
      const scrollTop = await content.evaluate(element => element.scrollTop);
      expect(scrollTop).toBeGreaterThan(100);
      await opener.click();

      const dialog = page.getByRole('dialog', { name: editor.dialog, exact: true });
      await expect(dialog).toBeVisible();
      await expect.poll(() => content.evaluate(element => element.scrollTop)).toBe(scrollTop);
      expect(await page.locator('.modal-backdrop').boundingBox()).toEqual({ x: 0, y: 0, ...viewport });
      const footer = (await dialog.locator('footer').boundingBox())!;
      expect(footer.y).toBeGreaterThan(0);
      expect(footer.y + footer.height).toBeLessThan(viewport.height);
      const field = dialog.getByLabel(editor.field, { exact: true });
      await expect(field).toBeFocused();
      await field.fill('修改草稿');
      await page.keyboard.press('Tab');
      expect(await content.evaluate(element => element.scrollTop)).toBe(scrollTop);

      await dialog.getByRole('button', { name: '关闭', exact: true }).click();
      await expect(dialog).toHaveCount(0);
      expect(await content.evaluate(element => element.scrollTop)).toBe(scrollTop);
      await expect(opener).toBeInViewport();
    });
  }
}
