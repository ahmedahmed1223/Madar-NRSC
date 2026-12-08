import { chromium, expect, test, type APIRequestContext, type BrowserContext, type Page } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEMO_PASSWORD, enterWorkspace } from './helpers';

const headers = { 'X-NRCS-Client': 'web' };
const panel = (page: Page) => page.getByRole('dialog', { name: 'مساحة العمل دون اتصال', exact: true });
const tab = (page: Page) => panel(page).getByRole('combobox', { name: 'أقسام العمل دون اتصال' });
const owner = 'journalist@akhbar.tv';
const other = 'reporter@akhbar.tv';

async function loginPage(page: Page, email: string) {
  await page.locator('#login-email').fill(email);
  await page.locator('#login-password').fill(DEMO_PASSWORD);
  await page.locator('button[type=submit]').click();
  await enterWorkspace(page);
}

async function openPanel(page: Page, name: string) {
  await expect(page.getByRole('status').filter({ hasText: 'بيانات العمل جاهزة على هذا الجهاز' })).toBeVisible();
  await page.getByRole('button', { name: 'مساحة العمل دون اتصال', exact: true }).click();
  await tab(page).selectOption(name);
}

async function personalTasks(api: APIRequestContext) {
  const response = await api.get('/api/v1/data/personal-workspace');
  expect(response.ok()).toBe(true);
  return (await response.json()).collections.personalTasks as { id: string; v: number; d: { title: string; notes: string } }[];
}

test('W04: retains a personal task conflict after a browser restart and does not expose it to another account', async ({ playwright, baseURL, launchOptions }) => {
  const profile = await mkdtemp(join(tmpdir(), 'madar-w04-profile-'));
  const independent = await playwright.request.newContext({ baseURL });
  const launch = () => chromium.launchPersistentContext(profile, {
    ...launchOptions, baseURL, locale: 'ar', viewport: { width: 390, height: 844 },
  });
  let device: BrowserContext | undefined;
  const id = crypto.randomUUID();
  const title = 'مهمة تعارض شخصية ' + id.slice(0, 8);
  const original = 'نسخة المهمة قبل التعارض';
  const local = 'ملاحظات محفوظة على الجهاز دون اتصال';
  const remote = 'ملاحظات مؤكدة من جهاز آخر';
  const write = async (notes: string, baseV?: number) => {
    const response = await independent.post('/api/v1/data/sync', { headers, data: { ops: [{
      c: 'personalTasks', id, op: 'upsert', baseV,
      d: { title, notes, dueAt: null, reminderAt: null, completed: false },
    }] } });
    expect(response.ok()).toBe(true);
    const [result] = (await response.json()).results;
    expect(result).toMatchObject({ ok: true, row: { id, v: (baseV ?? 0) + 1, d: { notes } } });
  };
  try {
    device = await launch();
    const login = await independent.post('/api/v1/auth/login', { headers, data: { email: owner, password: DEMO_PASSWORD } });
    expect(login.ok()).toBe(true);
    await write(original);
    let page = device.pages()[0];
    await page.goto('/personal-tasks');
    await loginPage(page, owner);
    await page.goto('/personal-tasks');
    await openPanel(page, 'tasks');
    const task = panel(page).getByRole('button', { name: title, exact: true });
    await expect(task).toBeVisible();
    await device.setOffline(true);
    await task.click();
    await page.getByRole('textbox', { name: 'ملاحظات', exact: false }).fill(local);
    await page.getByRole('button', { name: 'حفظ المهمة', exact: true }).click();
    await expect(panel(page).getByText(local, { exact: true })).toBeVisible();
    await tab(page).selectOption('sync');
    await expect(panel(page).getByText('محفوظ على الجهاز · بانتظار تأكيد الخادم', { exact: true })).toBeVisible();
    expect((await personalTasks(independent)).find(row => row.id === id)).toMatchObject({ v: 1, d: { notes: original } });
    await write(remote, 1);

    const response = page.waitForResponse(reply => {
      const req = reply.request();
      return new URL(reply.url()).pathname === '/api/v1/data/sync' && req.method() === 'POST' &&
        req.postDataJSON()?.ops?.some((op: { id: string }) => op.id === id);
    });
    await device.setOffline(false);
    const reply = await response;
    expect(reply.ok()).toBe(true);
    const operations = reply.request().postDataJSON().ops as { id: string; baseV?: number }[];
    const index = operations.findIndex(op => op.id === id);
    expect(operations[index]).toMatchObject({ c: 'personalTasks', id, baseV: 1, d: { notes: local } });
    expect((await reply.json()).results[index]).toMatchObject({
      ok: false, code: 'CONFLICT', current: { id, v: 2, d: { notes: remote } },
    });
    const conflict = () => panel(page).getByRole('article').filter({ has: page.getByRole('heading', { name: title, exact: true }) });
    const expectConflict = async () => {
      await expect(conflict().getByRole('heading', { name: 'نسخة الجهاز', exact: true }).locator('..')).toContainText(local);
      await expect(conflict().getByRole('heading', { name: 'نسخة الخادم', exact: true }).locator('..')).toContainText(remote);
    };
    await expectConflict();

    await device.close();
    device = await launch();
    page = device.pages()[0];
    await page.goto('/personal-tasks');
    if (await page.locator('#login-email').isVisible()) await loginPage(page, owner);
    await openPanel(page, 'sync');
    await expectConflict();
    expect((await personalTasks(independent)).find(row => row.id === id)).toMatchObject({ v: 2, d: { notes: remote } });

    // A different authenticated identity uses the same Chromium on-disk profile.
    await device.clearCookies();
    await device.close();
    device = await launch();
    page = device.pages()[0];
    await page.goto('/');
    await loginPage(page, other);
    await page.getByRole('button', { name: 'مساحة العمل دون اتصال', exact: true }).click();
    await panel(page).getByRole('button', { name: 'فتح السجل', exact: true }).click();
    await expect(panel(page).getByRole('alert')).toContainText('النسخة على هذا الجهاز تخص حسابًا آخر.');
    await expect(tab(page)).toHaveCount(0);
    for (const secret of [title, local, remote]) {
      await expect(page.getByText(secret, { exact: true })).toHaveCount(0);
    }
    expect((await personalTasks(page.request)).some(row => row.id === id)).toBe(false);
    expect((await personalTasks(independent)).find(row => row.id === id)).toMatchObject({ v: 2, d: { notes: remote } });

    // Denial did not delete the encrypted conflict; only its owner can reopen it.
    await device.clearCookies();
    await device.close();
    device = await launch();
    page = device.pages()[0];
    await page.goto('/');
    await loginPage(page, owner);
    await openPanel(page, 'sync');
    await expectConflict();
  } finally {
    await device?.close().catch(() => {});
    await independent.dispose();
    await rm(profile, { recursive: true, force: true });
  }
});
