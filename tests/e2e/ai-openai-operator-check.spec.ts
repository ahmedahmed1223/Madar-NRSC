import { expect, test, type Page } from '@playwright/test';
import { signIn } from './helpers';

const endpoint = '**/api/v1/admin/ai/providers/openai/check';
const title = 'فحص اتصال OpenAI';
const action = 'فحص الاتصال';

async function simulateRuntime(page: Page, advertised?: string) {
  await page.route('**/api/v1/admin/runtime', async route => {
    const response = await route.fetch();
    const body = await response.json();
    if (advertised === undefined) delete body.data.openAiConnectionCheck;
    else body.data.openAiConnectionCheck = advertised;
    await route.fulfill({ response, json: body });
  });
  await page.goto('/settings');
  await expect(page.getByRole('heading', { name: 'حالة الأمان والخادم' })).toBeVisible();
}

test('mobile disabled or absent capability does not offer or send an OpenAI check', async ({ browser }, info) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  try {
    let sent = 0;
    await page.route(endpoint, route => { sent++; return route.abort(); });
    await simulateRuntime(page, 'disabled');
    const panel = page.getByRole('region', { name: title });
    await expect(panel.getByText('فحص الاتصال معطّل في إعدادات الخادم.')).toBeVisible();
    await expect(panel.getByRole('button', { name: action })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await panel.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath('openai-check-disabled-390.png') });
    await page.unroute('**/api/v1/admin/runtime');
    await simulateRuntime(page, undefined);
    await expect(page.getByText('كوكي الاتصال الآمن')).toBeVisible();
    await expect(panel).toHaveCount(0);
    expect(sent).toBe(0);
  } finally { await close(); }
});

test('admin explicitly triggers a metadata-only check and sees safe timeout, readiness and authorization statuses', async ({ browser }, info) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
  try {
    let code = 200, reply = 'timeout';
    const submissions: unknown[] = [];
    await page.route(endpoint, route => {
      const request = route.request();
      expect(request.method()).toBe('POST');
      expect(request.headers()['x-nrcs-client']).toBe('web');
      submissions.push(request.postDataJSON());
      return route.fulfill({ status: code, json: code === 200
        ? { success: true, check: { provider: 'openai', capability: 'model-lookup', state: reply, data: 'internal detail' } }
        : { success: false, error: 'internal detail' } });
    });
    await simulateRuntime(page, 'available');
    const panel = page.getByRole('region', { name: title });
    const button = panel.getByRole('button', { name: action, exact: true });
    await expect(panel.getByText(/معرّف النموذج المضبوط/)).toContainText('لا يُرسل محتوى تحريريًا');
    expect(submissions).toEqual([]);
    await button.focus();
    await page.keyboard.press('Space');
    await expect(panel.getByRole('status')).toContainText('انتهت مهلة الفحص');
    expect(submissions).toEqual([{}]);
    reply = 'verified';
    await button.click();
    await expect(panel.getByRole('status')).toContainText('استجاب OpenAI للنموذج المضبوط');
    await panel.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath('openai-check-verified-1440.png') });
    code = 404;
    await button.click();
    await expect(panel.getByRole('status')).toContainText('الفحص غير متاح على هذا الإصدار');
    await expect(button).toHaveCount(0);
    expect(submissions).toHaveLength(3);
    await page.reload();
    await expect(button).toBeVisible();
    code = 403;
    await button.click();
    await expect(panel.getByRole('status')).toContainText('لا تملك صلاحية فحص الاتصال');
    await expect(button).toHaveCount(0);
    await expect(panel).not.toContainText('internal detail');
    expect(submissions).toHaveLength(4);
  } finally { await close(); }
});
