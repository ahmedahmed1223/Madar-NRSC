import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('edits an already-open assigned task offline and recovers its exact save receipt', async ({ browser }) => {
  const { page } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 } });
  const taskId = 'offline-mobile-existing-task';
  const title = 'مهمة قائمة للتحرير في الجوال';
  const description = 'وصف محفوظ بعد عودة الاتصال';
  const web = { 'X-NRCS-Client': 'web' };
  const tasks = async () => (await (await page.request.get('/api/v1/data')).json()).collections.tasks;
  try {
    const seed = await page.request.post('/api/v1/data/sync', { headers: web, data: { ops: [{
      c: 'tasks', id: taskId, op: 'upsert', d: { id: taskId, title, description: 'وصف قديم', status: 'TODO', priority: 'NORMAL', assigneeId: 'usr-1' },
    }] } });
    expect((await seed.json()).results[0]).toMatchObject({ ok: true, row: { v: 1 } });
    await page.goto('/tasks');
    await page.getByRole('button', { name: 'قائمة', exact: true }).click();
    await page.getByRole('button', { name: 'تعديل المهمة: ' + title, exact: true }).click();
    const save = page.getByRole('button', { name: 'حفظ المهمة', exact: true });
    await expect(save).toBeVisible();

    await page.evaluate(({ id, expected }) => {
      const fetchOriginal = window.fetch.bind(window);
      const attempts: { body: unknown; result: unknown }[] = [];
      Object.defineProperty(window, 'capturedTaskEditReceipts', { value: attempts });
      window.fetch = async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : String(input), location.href);
        if (url.pathname !== '/api/v1/data/sync' || init?.method !== 'POST' || typeof init.body !== 'string') return fetchOriginal(input, init);
        const body = JSON.parse(init.body);
        const index = body.ops?.findIndex((op: { id: string; d?: { description?: string } }) => op.id === id && op.d?.description === expected) ?? -1;
        if (index < 0) return fetchOriginal(input, init);
        const response = await fetchOriginal(input, init);
        const replies = await response.clone().json().catch(() => null);
        attempts.push({ body: { op: body.ops[index], scope: body.syncScope }, result: replies?.results?.[index] });
        if (attempts.length === 1 && response.ok) throw new TypeError('Synthetic interruption after editing task commit');
        return response;
      };
    }, { id: taskId, expected: description });

    await page.context().setOffline(true);
    await page.getByPlaceholder('وصف المطلوب، الخطوات الأساسية، وأي ملاحظات تنفيذية...').fill(description);
    await save.click();
    await expect(page.getByText('سيُرسل تلقائياً عند عودة الاتصال.', { exact: false }).first()).toBeVisible();
    expect((await tasks()).find((row: { id: string }) => row.id === taskId)).toMatchObject({ v: 1, d: { description: 'وصف قديم' } });
    await page.context().setOffline(false);
    await expect.poll(() => page.evaluate(() => Reflect.get(window, 'capturedTaskEditReceipts').length), { timeout: 25_000 }).toBe(2);
    const [original, replay] = await page.evaluate(() => Reflect.get(window, 'capturedTaskEditReceipts'));
    expect(replay).toEqual(original);
    expect(original.body.op).toMatchObject({ id: taskId, baseV: 1, requestId: expect.stringMatching(/^[a-f0-9]{32}$/) });
    expect(original.result).toMatchObject({ ok: true, row: { id: taskId, v: 2, d: { description } } });
    await expect(page.locator('[data-form-save-bar]')).toContainText('حُفظت المهمة على الخادم');
    const rows = (await tasks()).filter((row: { id: string }) => row.id === taskId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ v: 2, d: { description } });
    await page.goto('/tasks/' + taskId);
    await expect(page.getByText(description, { exact: true }).first()).toBeVisible();
  } finally { await page.context().setOffline(false); await page.context().close(); }
});

test('keeps personal offline sidebar separate from team assignment and publishing controls', async ({ browser }) => {
  const { page } = await signIn(browser, 'journalist@akhbar.tv', { viewport: { width: 360, height: 800 } });
  const context = page.context();
  try {
    await page.goto('/personal-tasks');
    await expect(page.getByRole('status').filter({ hasText: 'بيانات العمل جاهزة على هذا الجهاز' })).toBeVisible();
    await expect.poll(() => page.evaluate(async () => Boolean(await caches.match('/active-app', { cacheName: 'madar-control-app' })))).toBe(true);
    await context.setOffline(true);
    await page.reload();
    const workspace = page.getByRole('dialog', { name: 'مساحة العمل دون اتصال', exact: true });
    await expect(workspace.getByRole('button', { name: 'مهمة شخصية جديدة', exact: true })).toBeVisible();
    await expect(page.locator('#workspace-navigation:visible')).toHaveCount(0);
    const sections = workspace.getByRole('combobox', { name: 'أقسام العمل دون اتصال' });
    for (const unavailable of ['إدارة المهام', 'النشر', 'الأخبار']) {
      await expect(sections.getByRole('option', { name: unavailable, exact: true })).toHaveCount(0);
    }
    await expect(workspace.getByRole('button', { name: 'إسناد مهمة جديدة', exact: true })).toHaveCount(0);
    await expect(workspace.getByRole('button', { name: 'نشر الخبر', exact: true })).toHaveCount(0);
  } finally { await context.close(); }
});

test('a delayed offline task confirmation does not clear a newer unsent draft', async ({ browser }) => {
  const { page } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const context = page.context();
  const id = 'offline-assigned-late-confirmation';
  const title = 'مهمة قائمة بحفظ مؤجل';
  const original = 'الوصف من النسخة الأولى';
  const submitted = 'الوصف الذي تم إرساله عند عودة الاتصال';
  const draft = 'تعديل محلي أحدث لم أضغط حفظه بعد';
  const text = page.getByPlaceholder('وصف المطلوب، الخطوات الأساسية، وأي ملاحظات تنفيذية...');
  const save = page.getByRole('button', { name: 'حفظ المهمة', exact: true });
  const bar = page.locator('[data-form-save-bar]');
  const wire: { requestId: string; baseV: number; description: string; accepted: boolean; resultV: number }[] = [];
  let release: () => void = () => {};
  const confirmationGate = new Promise<void>(resolve => { release = resolve; });
  const open = async () => {
    await page.goto('/tasks');
    await page.getByRole('button', { name: 'قائمة', exact: true }).click();
    await page.getByRole('button', { name: 'تعديل المهمة: ' + title, exact: true }).click();
    await expect(save).toBeEnabled();
  };
  const rows = async () => ((await (await page.request.get('/api/v1/data')).json()).collections.tasks as {
    id: string; v: number; d: { description: string };
  }[]).filter(row => row.id === id);
  try {
    const seed = await page.request.post('/api/v1/data/sync', { headers: { 'X-NRCS-Client': 'web' }, data: { ops: [{
      c: 'tasks', id, op: 'upsert', d: { id, title, description: original, status: 'TODO', priority: 'NORMAL', assigneeId: 'usr-1' },
    }] } });
    expect((await seed.json()).results[0]).toMatchObject({ ok: true, row: { v: 1 } });
    const identity = (await (await page.request.get('/api/v1/auth/me')).json()).user.id;
    const database = (await (await page.request.get('/api/health')).json()).dbId;
    await page.route('**/api/v1/data/sync', async route => {
      if (route.request().method() !== 'POST') return route.continue();
      const payload = route.request().postDataJSON();
      const index = payload?.ops?.findIndex((op: { c: string; id: string }) => op.c === 'tasks' && op.id === id);
      if (!(index >= 0)) return route.continue();
      expect(payload.syncScope).toEqual({ userId: identity, dbId: database });
      const op = payload.ops[index];
      const response = await route.fetch();
      expect(response.ok()).toBe(true);
      const result = (await response.json()).results[index];
      wire.push({ requestId: op.requestId, baseV: op.baseV, description: op.d.description,
        accepted: result.ok, resultV: result.row?.v });
      if (wire.length === 1) await confirmationGate;
      return route.fulfill({ response });
    });
    await open();
    await context.setOffline(true);
    await text.fill(submitted);
    await save.click();
    await expect(page.getByText('سيُرسل تلقائياً عند عودة الاتصال.', { exact: false }).first()).toBeVisible();
    expect(await rows()).toEqual([expect.objectContaining({ v: 1, d: expect.objectContaining({ description: original }) })]);
    await text.fill(draft);
    await expect(bar).toContainText('مسودة محفوظة على هذا الجهاز');
    expect(wire).toEqual([]);

    await context.setOffline(false);
    await expect.poll(() => wire.length).toBe(1);
    expect(wire[0]).toEqual({ requestId: expect.any(String), baseV: 1, description: submitted, accepted: true, resultV: 2 });
    expect(await rows()).toEqual([expect.objectContaining({ v: 2, d: expect.objectContaining({ description: submitted }) })]);
    await expect(bar).not.toContainText('حُفظت المهمة على الخادم');
    release();
    await expect(page.getByRole('status').getByText('تم الإرسال', { exact: true })).toBeVisible();
    await expect(text).toHaveValue(draft);
    await expect(bar).toContainText('مسودة محفوظة على هذا الجهاز');
    await expect(bar).not.toContainText('حُفظت المهمة على الخادم');

    await page.reload();
    await open();
    await expect(text).toHaveValue(draft);
    await expect(bar).toContainText('مسودة محفوظة على هذا الجهاز');
    expect(wire).toHaveLength(1);
    expect(await rows()).toEqual([expect.objectContaining({ v: 2, d: expect.objectContaining({ description: submitted }) })]);

    await save.click();
    await expect.poll(async () => (await rows())[0]?.v).toBe(3);
    expect(wire).toHaveLength(2);
    expect(wire[1]).toEqual({ requestId: expect.any(String), baseV: 2, description: draft, accepted: true, resultV: 3 });
    expect(wire[1].requestId).not.toBe(wire[0].requestId);
    expect(await rows()).toEqual([expect.objectContaining({ id, v: 3, d: expect.objectContaining({ description: draft }) })]);
  } finally {
    release();
    await context.setOffline(false).catch(() => {});
    await context.close();
  }
});
