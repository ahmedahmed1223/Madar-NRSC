import { expect, test, type Request, type Response } from '@playwright/test';
import { signIn } from './helpers';

test('personal tasks and pinned notes survive offline reopening and sync once with conflict review', async ({ browser }) => {
  const account = 'journalist@akhbar.tv';
  const employee = await signIn(browser, account, { viewport: { width: 390, height: 800 } });
  const { page } = employee;
  const context = page.context();
  const title = `إفادة ميدانية ${Date.now()}`;
  const note = `ملاحظة ميدانية ${Date.now()}`;
  const initialNote = 'محتوى قبل الانقطاع';
  const workspace = page.getByRole('dialog', { name: 'مساحة العمل دون اتصال', exact: true });
  const select = (value: string) => page.getByRole('combobox', { name: 'أقسام العمل دون اتصال', exact: true }).selectOption(value);
  try {
    const data = await (await page.request.get('/api/v1/data/personal-workspace')).json();
    await page.request.post('/api/v1/data/sync', { headers: { 'X-NRCS-Client': 'web' }, data: {
      offlineWorkspace: { userId: data.userId, dbId: data.dbId },
      ops: [{ c: 'personalNotes', id: 'field-e2e-note', op: 'upsert', d: { title: note, body: initialNote, pinned: true } }],
    } }).then(async response => expect((await response.json()).results[0].ok).toBe(true));
    await page.goto('/personal-tasks');
    await expect(page.getByRole('status').filter({ hasText: 'بيانات العمل جاهزة على هذا الجهاز' })).toBeVisible();
    await page.getByRole('button', { name: 'مساحة العمل دون اتصال', exact: true }).click();
    await expect(workspace.getByRole('button', { name: 'مهمة شخصية جديدة', exact: true })).toBeVisible();
    await expect.poll(() => page.evaluate(async () => Boolean(await caches.match('/active-app', { cacheName: 'madar-control-app' })))).toBe(true);
    await context.setOffline(true);
    await page.reload();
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

test('a new offline note appears in online My Notes after a confirmed write even without realtime updates', async ({ browser }) => {
  const employee = await signIn(browser, 'journalist@akhbar.tv', { viewport: { width: 390, height: 800 } });
  const { page } = employee;
  const context = page.context();
  const title = 'ملاحظة جديدة دون اتصال · فحص العودة';
  const body = 'محتوى تجريبي لا يخص أي مستخدم';
  const workspace = page.getByRole('dialog', { name: 'مساحة العمل دون اتصال', exact: true });
  const choose = (tab: string) => workspace.getByRole('combobox', { name: 'أقسام العمل دون اتصال', exact: true }).selectOption(tab);
  const posts: string[] = [];
  const writes = new Map<Request, number>();
  const acknowledgements: Response[] = [];
  let refreshAfterCommit = 0;
  try {
    await page.addInitScript(() => {
      // Leave the HTTP workspace intact and make SSE unable to deliver an update.
      class SilentEventSource extends EventTarget {
        readonly readyState = 1;
        close() {}
      }
      Object.defineProperty(window, 'EventSource', { configurable: true, value: SilentEventSource });
    });
    // A service-worker-controlled WebKit page can bypass route handlers. Observe
    // the real HTTP exchange, keeping both the service worker and reconnect intact.
    page.on('request', request => {
      const path = new URL(request.url()).pathname;
      if (path === '/api/v1/data/changes' && acknowledgements.length) refreshAfterCommit++;
      if (path !== '/api/v1/data/sync' || request.method() !== 'POST') return;
      const input = request.postDataJSON();
      if (!input?.offlineWorkspace || !Array.isArray(input.ops)) return;
      const index = input.ops.findIndex((op: { c: string; d?: { title: string } }) =>
        op.c === 'personalNotes' && op.d?.title === title);
      if (index < 0) return;
      posts.push(input.ops[index].id);
      writes.set(request, index);
    });
    page.on('response', response => {
      if (writes.has(response.request()) && response.ok()) acknowledgements.push(response);
    });
    await page.goto('/personal-notes');
    await expect(page.getByRole('status').filter({ hasText: 'بيانات العمل جاهزة على هذا الجهاز' })).toBeVisible();
    await page.getByRole('button', { name: 'مساحة العمل دون اتصال', exact: true }).click();
    await choose('notes');
    await context.setOffline(true);
    await workspace.getByRole('button', { name: 'ملاحظة جديدة', exact: true }).click();
    await page.getByLabel('العنوان', { exact: true }).fill(title, { timeout: 5_000 });
    await page.getByLabel('نص الملاحظة').fill(body);
    await page.getByRole('button', { name: 'حفظ الملاحظة', exact: true }).click();
    await expect(workspace.getByRole('button', { name: title, exact: true })).toBeVisible();
    expect(posts).toEqual([]);
    await context.setOffline(false);
    await choose('sync');
    await expect(workspace.getByText('لا توجد تغييرات شخصية تنتظر المزامنة.')).toBeVisible({ timeout: 10_000 });
    await expect.poll(() => acknowledgements.length).toBe(1);
    const response = acknowledgements[0];
    const result = (await response.json()).results[writes.get(response.request())!];
    expect(result.ok).toBe(true);
    const committedId = result.row.id;
    expect(committedId).toBeTruthy();
    await expect.poll(() => refreshAfterCommit).toBeGreaterThan(0);
    await workspace.getByRole('button', { name: 'العودة إلى مدار', exact: true }).click();
    const note = page.getByRole('button', { name: title, exact: true });
    await expect(note).toHaveCount(1, { timeout: 6_000 });
    await expect(note).toBeVisible();
    await page.getByRole('button', { name: 'مساحة العمل دون اتصال', exact: true }).click();
    await choose('sync');
    await workspace.getByRole('button', { name: 'المزامنة الآن', exact: true }).click();
    await expect(workspace.getByText('لا توجد تغييرات شخصية تنتظر المزامنة.')).toBeVisible();
    await workspace.getByRole('button', { name: 'العودة إلى مدار', exact: true }).click();
    await note.click();
    await expect(page.getByLabel('نص الملاحظة')).toHaveValue(body);
    const server = await (await page.request.get('/api/v1/data/personal-workspace')).json();
    expect(server.collections.personalNotes.filter((row: { id: string; d: { title: string } }) => row.d.title === title))
      .toEqual([expect.objectContaining({ id: committedId, v: 1, d: expect.objectContaining({ body }) })]);
    expect(posts).toEqual([committedId]);
  } finally {
    await context.setOffline(false).catch(() => {});
    await context.close().catch(() => {});
  }
});
