import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

const endpoint = '/api/v1/admin/ai/workspace-assistant';
const chat = '/api/v1/admin/ai/workspace-local-settings';
const name = 'إتاحة مساعد مساحة العمل';
const section = '#settings-panel-ai-workspace-assistant';

test('administrator can reach and change local guidance independently of the saved chat policy', async ({ browser }) => {
  const { page, close, errors } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  const read = async (path: string) => {
    const response = await page.request.get(path);
    expect(response.ok()).toBeTruthy();
    return (await response.json()).data;
  };
  const before = await read(endpoint);
  try {
    await page.goto('/settings/ai');
    await page.getByRole('navigation', { name: 'الانتقال داخل القسم' })
      .getByRole('button', { name: 'مساعد مساحة العمل', exact: true }).click();
    const panel = page.locator(section);
    await expect(panel).toBeFocused();
    const toggle = panel.getByRole('switch', { name });
    await expect(toggle).toBeChecked({ checked: before.available });
    if (!before.deploymentEnabled) {
      await expect(toggle).toBeDisabled();
      await expect(panel.getByText(/معطّل من إعدادات الخادم/)).toBeVisible();
      return;
    }
    const chatVersion = (await read(chat)).version;
    await page.evaluate(() => {
      window.addEventListener('madar:workspace-assistant-changed', () => {
        document.documentElement.dataset.assistantChanges = String(Number(document.documentElement.dataset.assistantChanges || 0) + 1);
      });
    });
    await toggle.click();
    await expect(panel.getByRole('status')).toHaveText(before.enabled ? 'تم إيقاف المساعد.' : 'تم تفعيل المساعد.');
    await expect(page.locator('html')).toHaveAttribute('data-assistant-changes', '1');
    expect((await read(endpoint)).enabled).toBe(!before.enabled);
    expect((await read(chat)).version).toBe(chatVersion);
    expect((await (await page.request.get('/api/v1/workspace-assistant')).json()).available).toBe(!before.enabled);
    await page.reload();
    await expect(toggle).toBeChecked({ checked: !before.enabled });
    expect(errors).toEqual([]);
  } finally {
    try {
      const current = await read(endpoint);
      if (current.enabled !== before.enabled) {
        const restore = await page.request.put(endpoint, { headers: { 'X-NRCS-Client': 'web' },
          data: { enabled: before.enabled, expectedVersion: current.version } });
        expect(restore.ok()).toBeTruthy();
      }
    } finally { await close(); }
  }
});

test('stale save and unavailable deployment leave no false confirmation on mobile', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv',
    { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  let writes = 0;
  try {
    await page.route('**' + endpoint, route => {
      if (route.request().method() === 'PUT') {
        writes++;
        return route.fulfill({ status: 409, json: { code: 'WORKSPACE_ASSISTANT_SETTINGS_CHANGED' } });
      }
      return route.fulfill({ json: { success: true, data: {
        enabled: true, available: writes === 0, deploymentEnabled: writes === 0, version: String(writes).repeat(64),
      } } });
    });
    await page.goto('/settings/ai');
    const panel = page.locator(section);
    const toggle = panel.getByRole('switch', { name });
    await expect(toggle).toBeChecked();
    await toggle.click();
    await expect(panel.getByRole('alert')).toContainText('تغيّر الإعداد');
    await expect(panel.getByRole('status')).toBeEmpty();
    await panel.getByRole('button', { name: 'تحديث الحالة' }).click();
    await expect(toggle).toBeDisabled();
    await expect(toggle).not.toBeChecked();
    await expect(panel.getByText(/معطّل من إعدادات الخادم/)).toBeVisible();
    expect(writes).toBe(1);
    expect(await panel.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  } finally { await close(); }
});
