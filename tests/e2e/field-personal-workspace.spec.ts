import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('personal tasks and pinned notes survive offline reopening and sync once with conflict review', async ({ browser }) => {
  const account = 'journalist@akhbar.tv';
  const employee = await signIn(browser, account, { viewport: { width: 390, height: 800 } });
  const { page } = employee;
  const context = page.context();
  const title = `إفادة ميدانية ${Date.now()}`;
  const note = `ملاحظة ميدانية ${Date.now()}`;
  const initialNote = 'محتوى قبل الانقطاع';
  const workspace = page.getByRole('region', { name: 'مساحة العمل دون اتصال', exact: true });
  const select = (value: string) => page.getByRole('combobox', { name: 'أقسام العمل دون اتصال', exact: true }).selectOption(value);
  const openOffline = async () => {
    await page.getByRole('button', { name: 'فتح سجل العمل دون اتصال', exact: true }).click();
    await page.getByRole('button', { name: 'فتح السجل', exact: true }).click();
  };
  try {
    const data = await (await page.request.get('/api/v1/data/personal-workspace')).json();
    await page.request.post('/api/v1/data/sync', { headers: { 'X-NRCS-Client': 'web' }, data: {
      offlineWorkspace: { userId: data.userId, dbId: data.dbId },
      ops: [{ c: 'personalNotes', id: 'field-e2e-note', op: 'upsert', d: { title: note, body: initialNote, pinned: true } }],
    } }).then(async response => expect((await response.json()).results[0].ok).toBe(true));
    await page.goto('/personal-tasks');
    await page.getByRole('button', { name: 'مساحة العمل دون اتصال', exact: true }).click();
    await page.getByRole('button', { name: 'تجهيز السجل', exact: true }).click();
    await expect(workspace.getByRole('button', { name: 'مهمة شخصية جديدة', exact: true })).toBeVisible();
    await expect.poll(() => page.evaluate(async () => Boolean(await caches.match('/active-app', { cacheName: 'madar-control-app' })))).toBe(true);
    await context.setOffline(true);
    await page.reload();
    await openOffline();
    await select('tasks');
    await page.getByRole('button', { name: 'مهمة شخصية جديدة', exact: true }).click();
    await page.getByLabel('عنوان المهمة').fill(title);
    await page.getByRole('button', { name: 'حفظ المهمة', exact: true }).click();
    await expect(page.getByText(/حُفظ التغيير على هذا الجهاز/)).toBeVisible();
    await select('notes');
    await page.getByRole('button', { name: note, exact: true }).click();
    await page.getByLabel('نص الملاحظة').fill('نسخة محفوظة من الميدان');
    await page.evaluate(() => {
      const nativeBack = history.back.bind(history);
      history.back = () => {
        document.body.dataset.pendingFormBack = 'true';
        window.addEventListener('finish-test-form-back', nativeBack, { once: true });
      };
    });
    await page.getByRole('button', { name: 'حفظ الملاحظة', exact: true }).click();
    await expect(page.locator('body')).toHaveAttribute('data-pending-form-back', 'true');
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(null)))));
    await expect(workspace.getByRole('heading', { name: 'مساحة العمل دون اتصال', exact: true })).toBeHidden({ timeout: 300 });
    await page.evaluate(() => window.dispatchEvent(new Event('finish-test-form-back')));
    await expect(page.getByText('نسخة محفوظة من الميدان', { exact: true })).toBeVisible();
    await page.reload();
    await openOffline();
    await select('notes');
    await expect(page.getByText('نسخة محفوظة من الميدان', { exact: true })).toBeVisible();

    const otherDevice = await signIn(browser, account);
    try {
      const server = await (await otherDevice.page.request.get('/api/v1/data/personal-workspace')).json();
      const row = server.collections.personalNotes.find((item: { id: string }) => item.id === 'field-e2e-note');
      await otherDevice.page.request.post('/api/v1/data/sync', { headers: { 'X-NRCS-Client': 'web' }, data: {
        ops: [{ c: 'personalNotes', id: row.id, op: 'upsert', baseV: row.v, d: { ...row.d, body: 'مراجعة من جهاز آخر' } }],
      } }).then(async response => expect((await response.json()).results[0].ok).toBe(true));
    } finally { await otherDevice.close(); }

    await context.setOffline(false);
    await select('sync');
    await expect(page.getByText('نسخة محفوظة من الميدان', { exact: true })).toBeVisible({ timeout: 25_000 });
    await expect(page.getByText('مراجعة من جهاز آخر', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'إرسال تغيير الجهاز', exact: true }).click();
    const retry = page.getByRole('button', { name: 'المزامنة الآن', exact: true });
    if (await retry.isEnabled()) await retry.click();
    await expect.poll(async () => {
      const result = await (await page.request.get('/api/v1/data/personal-workspace')).json();
      return {
        tasks: result.collections.personalTasks.filter((row: { d: { title: string } }) => row.d.title === title).length,
        note: result.collections.personalNotes.find((row: { id: string }) => row.id === 'field-e2e-note').d.body,
      };
    }, { timeout: 30_000 }).toEqual({ tasks: 1, note: 'نسخة محفوظة من الميدان' });
  } finally {
    await context.setOffline(false);
    await context.close();
  }
});
