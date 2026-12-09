import { chromium, expect, test, type APIRequestContext, type BrowserContext, type Page, type Request } from '@playwright/test';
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

test('W04: a saved offline task stays private through an account switch and remains recoverable by its owner', async ({ playwright, baseURL, launchOptions }) => {
  test.setTimeout(90_000);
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

    // Replace only the session cookies; keep the tab, origin and encrypted workspace.
    // Observe outgoing writes as well as responses: a refused foreign replay still fails the test.
    const foreignAttempts: string[] = [];
    const observeReplay = (request: Request) => {
      if (new URL(request.url()).pathname === '/api/v1/data/sync' && request.method() === 'POST' &&
          request.postDataJSON()?.ops?.some((op: { id: string }) => op.id === id)) {
        foreignAttempts.push(request.method());
      }
    };
    const origin = new URL(page.url()).origin;
    await device.clearCookies();
    device.on('request', observeReplay);
    await page.goto('/');
    await loginPage(page, other);
    expect(new URL(page.url()).origin).toBe(origin);
    const foreignIdentity = await page.request.get('/api/v1/auth/me');
    expect(foreignIdentity.ok()).toBe(true);
    expect((await foreignIdentity.json()).user.email).toBe(other);
    await page.goto('/personal-tasks');
    await page.getByRole('button', { name: 'مساحة العمل دون اتصال', exact: true }).click();
    await panel(page).getByRole('button', { name: 'فتح السجل', exact: true }).click();
    await expect(panel(page).getByRole('alert')).toContainText('النسخة على هذا الجهاز تخص حسابًا آخر.');
    await expect(tab(page)).toHaveCount(0);
    for (const secret of [title, local, remote]) {
      await expect(page.getByText(secret, { exact: true })).toHaveCount(0);
    }
    expect((await personalTasks(page.request)).some(row => row.id === id)).toBe(false);
    expect((await personalTasks(independent)).find(row => row.id === id)).toMatchObject({ v: 2, d: { notes: remote } });
    expect(foreignAttempts).toEqual([]);
    device.off('request', observeReplay);

    // The denied account did not discard the conflict. The original owner can publish
    // the exact saved offline text, advancing the canonical row exactly one version.
    await device.clearCookies();
    await page.goto('/');
    await loginPage(page, owner);
    await page.goto('/personal-tasks');
    await openPanel(page, 'sync');
    await expectConflict();
    await conflict().getByRole('button', { name: 'إرسال تغيير الجهاز', exact: true }).click();
    const manual = panel(page).getByRole('button', { name: 'المزامنة الآن', exact: true });
    await expect(manual).toBeEnabled();
    await manual.click();
    await expect(panel(page).getByText('لا توجد تغييرات شخصية تنتظر المزامنة.', { exact: true })).toBeVisible();
    await expect(conflict()).toHaveCount(0);
    const recovered = (await personalTasks(independent)).filter(row => row.id === id);
    expect(recovered).toEqual([expect.objectContaining({ id, v: 3, d: expect.objectContaining({ title, notes: local }) })]);
  } finally {
    await device?.close().catch(() => {});
    await independent.dispose();
    await rm(profile, { recursive: true, force: true });
  }
});
