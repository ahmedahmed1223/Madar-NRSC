import { expect, test, type Page } from '@playwright/test';
import { signIn } from './helpers';

type NoteRow = { id: string; v: number; d: { id: string; ownerId: string; title: string; body: string } };
const workspacePath = '/api/v1/data/personal-workspace';
const workspace = async (page: Page) => {
  const response = await page.request.get(workspacePath);
  expect(response.status()).toBe(200);
  const source = await response.json();
  return source.data ?? source;
};

test('only notes are marked ready when the prepared account has no other offline modules', async ({ browser }) => {
  const { page } = await signIn(browser, 'journalist@akhbar.tv', {
    viewport: { width: 390, height: 844 }, serviceWorkers: 'block',
    beforeNavigate: async page => {
      await page.route(/\/api\/v1\/(data\/personal-workspace|work-log\?metadataOnly=1.*)$/, async route => {
        const response = await route.fetch();
        const json = await response.json();
        const value = json.data ?? json;
        if (route.request().url().includes('work-log')) value.configuration = null;
        else Object.assign(value, { tasks: false, media: false, roster: false });
        await route.fulfill({ response, json });
      });
    },
  });
  try {
    await expect(page.getByRole('status').filter({ hasText: 'بيانات العمل جاهزة' })).toHaveText('بيانات العمل جاهزة على هذا الجهاز للأقسام التالية فقط · ملاحظاتي');
    await page.getByRole('button', { name: 'مساحة العمل دون اتصال', exact: true }).click();
    await page.getByRole('combobox', { name: 'أقسام العمل دون اتصال' }).selectOption('sync');
    const modules = page.getByRole('list', { name: 'جاهزية الأقسام دون اتصال' });
    await expect(modules.getByText('ملاحظاتي · جاهز')).toBeVisible();
    await expect(modules.getByText(/غير مجهّز/)).toHaveCount(4);
  } finally { await page.context().close(); }
});

test('three private drafts survive reopening offline and each reaches the second device once', async ({ browser }) => {
  test.setTimeout(80_000);
  const { page } = await signIn(browser, 'journalist@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'allow' });
  const peer = await signIn(browser, 'journalist@akhbar.tv', { serviceWorkers: 'block' });
  const titles = [1, 2, 3].map(index => 'مسودة ' + index + ' ' + crypto.randomUUID().slice(0, 8));
  const panel = page.getByRole('dialog', { name: 'مساحة العمل دون اتصال', exact: true });
  const tabs = panel.getByRole('combobox', { name: 'أقسام العمل دون اتصال' });
  const saved = async () => ((await workspace(peer.page)).collections.personalNotes as NoteRow[]).filter(r => titles.includes(r.d.title));
  try {
    await page.goto('/personal-notes');
    await expect(page.getByRole('status').filter({ hasText: 'بيانات العمل جاهزة على هذا الجهاز' })).toContainText('ملاحظاتي');
    await expect.poll(() => page.evaluate(async () => Boolean(
      navigator.serviceWorker.controller && await caches.match('/active-app', { cacheName: 'madar-control-app' }),
    ))).toBe(true);
    await page.context().setOffline(true);
    await page.reload();
    await tabs.selectOption('notes');
    for (const title of titles) {
      await panel.getByRole('button', { name: 'ملاحظة جديدة', exact: true }).click();
      await page.getByRole('textbox', { name: 'العنوان', exact: true }).fill(title);
      await page.getByLabel('نص الملاحظة', { exact: true }).fill('تفاصيل ' + title);
      await expect(page.getByText('المسودة محفوظة على هذا الجهاز.', { exact: true })).toBeVisible();
      await page.getByRole('button', { name: 'إغلاق', exact: true }).last().click();
    }
    await page.reload();
    await tabs.selectOption('notes');
    await expect(panel.getByRole('button', { name: 'متابعة المسودة' })).toHaveCount(3);
    for (const title of titles) {
      await panel.getByText(title, { exact: true }).locator('..').getByRole('button', { name: 'متابعة المسودة' }).click();
      await expect(page.getByLabel('نص الملاحظة', { exact: true })).toHaveValue('تفاصيل ' + title);
      await page.getByRole('button', { name: 'حفظ الملاحظة', exact: true }).click();
    }
    await tabs.selectOption('sync');
    expect(await saved()).toHaveLength(0);
    await page.context().setOffline(false);
    await expect.poll(async () => (await saved()).length, { timeout: 20_000 }).toBe(3);
    await expect(panel.getByText('إيصالات الإرسال المؤكدة (3)')).toBeVisible();
    await peer.page.goto('/personal-notes');
    for (const title of titles) {
      await expect(peer.page.getByRole('list', { name: 'قائمة الملاحظات' }).getByText(title, { exact: true })).toHaveCount(1);
    }
    expect((await saved()).map(row => row.v)).toEqual([1, 1, 1]);
  } finally {
    await page.context().close();
    await peer.page.context().close();
  }
});

test('a private note created after an offline PWA reopen appears exactly once in the normal notes view after a lost receipt', async ({ browser }) => {
  test.setTimeout(70_000);
  const author = await signIn(browser, 'journalist@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'allow' });
  const { page } = author;
  const context = page.context();
  const title = 'ملاحظة شخصية تجريبية محفوظة دون اتصال';
  const body = 'تفاصيل معزولة لا تُعرض لزميل آخر';
  const notes = async (actor: Page) => ((await workspace(actor)).collections.personalNotes as NoteRow[])
    .filter(row => row.d.title === title);
  const receipts: { id: string; v?: number; ok: boolean; code?: string }[] = [];
  try {
    await page.goto('/personal-notes');
    const identity = await workspace(page) as { userId: string; dbId: string };
    expect(identity.userId).toBeTruthy();
    expect(identity.dbId).toBeTruthy();
    await expect(page.getByRole('status').filter({ hasText: 'بيانات العمل جاهزة على هذا الجهاز' })).toBeVisible();
    await expect.poll(() => page.evaluate(async () => Boolean(
      navigator.serviceWorker.controller && await caches.match('/active-app', { cacheName: 'madar-control-app' }),
    ))).toBe(true);

    await context.setOffline(true);
    await page.reload();
    // In WebKit a service-worker-controlled reload can bypass page.route.
    // Observe the actual response in this page after the real database write.
    // Throw once before the application receives it. No synthetic success.
    await page.exposeFunction('recordNoteReceipt', (id: string, scope: unknown, status: number,
      result: { ok: boolean; row?: NoteRow; current?: NoteRow; code?: string }) => {
      expect(scope).toEqual({ userId: identity.userId, dbId: identity.dbId });
      expect(status).toBe(200);
      if (!receipts.length) expect(result).toMatchObject({ ok: true, row: { id, v: 1 } });
      receipts.push({ id, v: (result.row ?? result.current)?.v, ok: result.ok, code: result.code });
      return receipts.length === 1;
    });
    await page.evaluate(expectedTitle => {
      const send = window.fetch.bind(window);
      window.fetch = async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : String(input), location.href);
        if (url.origin !== location.origin || url.pathname !== '/api/v1/data/sync') return send(input, init);
        const request = new Request(input, init);
        if (request.method !== 'POST') return send(request);
        const data = await request.clone().json();
        const index = data?.ops?.findIndex((op: { c: string; d?: { title?: string } }) =>
          op.c === 'personalNotes' && op.d?.title === expectedTitle);
        const response = await send(request);
        if (index >= 0) {
          const result = (await response.clone().json()).results[index];
          const drop = await Reflect.get(window, 'recordNoteReceipt')(data.ops[index].id, data.offlineWorkspace, response.status, result);
          if (drop) throw new TypeError('Simulated lost note response');
        }
        return response;
      };
    }, title);
    const panel = page.getByRole('dialog', { name: 'مساحة العمل دون اتصال', exact: true });
    const tabs = panel.getByRole('combobox', { name: 'أقسام العمل دون اتصال' });
    await tabs.selectOption('notes');
    await panel.getByRole('button', { name: 'ملاحظة جديدة', exact: true }).click();
    await page.getByRole('textbox', { name: 'العنوان', exact: true }).fill(title);
    await page.getByLabel('نص الملاحظة', { exact: true }).fill(body);
    await page.getByRole('button', { name: 'حفظ الملاحظة', exact: true }).click();
    await expect(panel.getByText('محفوظ على هذا الجهاز · بانتظار المزامنة', { exact: true })).toBeVisible();
    await expect(panel.getByRole('list', { name: 'قائمة الملاحظات' }).getByText(title, { exact: true })).toHaveCount(1);
    await tabs.selectOption('sync');
    const sync = panel.getByRole('region', { name: 'مزامنة البيانات الشخصية' });
    const manual = sync.getByRole('button', { name: 'المزامنة الآن', exact: true });
    await expect(manual).toBeDisabled();
    await expect(sync.getByRole('heading', { name: title, exact: true })).toBeVisible();
    expect(receipts).toEqual([]);
    expect(await notes(page)).toHaveLength(0);

    await context.setOffline(false);
    await expect.poll(() => receipts.length).toBeGreaterThanOrEqual(1);
    expect(await notes(page)).toEqual([expect.objectContaining({ id: receipts[0].id, v: 1 })]);
    if (receipts.length === 1) {
      await expect(manual).toBeEnabled();
      if (receipts.length === 1) await manual.click();
    }
    await expect(sync.getByText('لا توجد تغييرات شخصية تنتظر المزامنة.', { exact: true })).toBeVisible({ timeout: 22_000 });
    expect(receipts).toEqual([
      { id: receipts[0].id, v: 1, ok: true, code: undefined },
      { id: receipts[0].id, v: 1, ok: false, code: 'CONFLICT' },
    ]);
    await panel.getByRole('button', { name: 'العودة إلى مدار', exact: true }).click();
    await expect(panel).toHaveCount(0);
    const ordinary = page.getByRole('list', { name: 'قائمة الملاحظات' });
    const row = ordinary.getByRole('listitem').filter({ hasText: title });
    await expect(row).toHaveCount(1);
    await expect(row).toContainText(body);
    await page.reload();
    await expect(ordinary.getByText(title, { exact: true })).toHaveCount(1);
    expect(await notes(page)).toEqual([expect.objectContaining({ id: receipts[0].id, v: 1,
      d: expect.objectContaining({ ownerId: identity.userId, title }) })]);

    const colleague = await signIn(browser, 'editor@akhbar.tv', { serviceWorkers: 'block' });
    try {
      await colleague.page.goto('/personal-notes');
      await expect(colleague.page.getByRole('heading', { name: 'ملاحظاتي', exact: true })).toBeVisible();
      await expect(colleague.page.getByText(title, { exact: true })).toHaveCount(0);
      expect(await notes(colleague.page)).toHaveLength(0);
    } finally { await colleague.page.context().close(); }
  } finally {
    await context.setOffline(false).catch(() => {});
    await context.close().catch(() => {});
  }
});

test('keeps both versions of a private offline note edit until its owner explicitly saves a copy', async ({ browser }) => {
  const editor = await signIn(browser, 'journalist@akhbar.tv', { serviceWorkers: 'block' });
  const author = await signIn(browser, 'journalist@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const { page } = author;
  const context = page.context();
  const id = crypto.randomUUID();
  const title = 'ملاحظة خاصة بتغطية ' + id.slice(0, 8);
  const original = 'نص الملاحظة قبل التحرير';
  const local = 'تعديل الكاتب المحفوظ دون اتصال';
  const remote = 'تعديل أحدث من الجلسة الأخرى';
  const labels = ['الميدان'];
  const checklist = [{ id: 'next-step', text: 'مراجعة المادة', checked: true }];
  const submit = async (body: string, baseV?: number) => {
    const response = await editor.page.request.post('/api/v1/data/sync', { headers: { 'X-NRCS-Client': 'web' },
      data: { ops: [{ c: 'personalNotes', id, op: 'upsert', baseV, d: { title, body, pinned: false, labels, checklist } }] } });
    expect(response.status()).toBe(200);
    const [result] = (await response.json()).results;
    expect(result).toMatchObject({ ok: true, row: { id, v: (baseV ?? 0) + 1, d: { body, labels, checklist } } });
  };
  const serverNotes = async () => ((await workspace(editor.page)).collections.personalNotes as NoteRow[])
    .filter(row => row.d.title === title);
  const wire: { id: string; baseV?: number; ok: boolean; code?: string }[] = [];
  const panel = page.getByRole('dialog', { name: 'مساحة العمل دون اتصال', exact: true });
  const tabs = panel.getByRole('combobox', { name: 'أقسام العمل دون اتصال', exact: true });
  const sync = panel.getByRole('region', { name: 'مزامنة البيانات الشخصية' });
  const conflict = sync.getByRole('article').filter({ has: page.getByRole('heading', { name: title, exact: true }) });
  const openWorkspace = async (tab: string) => {
    await expect(page.getByRole('status').filter({ hasText: 'بيانات العمل جاهزة على هذا الجهاز' })).toBeVisible();
    await page.getByRole('button', { name: 'مساحة العمل دون اتصال', exact: true }).click();
    await tabs.selectOption(tab);
  };
  const expectBothVersions = async () => {
    await expect(conflict.getByRole('heading', { name: 'نسخة الجهاز', exact: true }).locator('..')).toContainText(local);
    await expect(conflict.getByRole('heading', { name: 'نسخة الخادم', exact: true }).locator('..')).toContainText(remote);
  };
  try {
    await submit(original);
    await page.goto('/personal-notes');
    const { userId, dbId } = await workspace(page);
    expect((await workspace(editor.page)).userId).toBe(userId);
    await page.route('**/api/v1/data/sync', async route => {
      if (route.request().method() !== 'POST') return route.continue();
      const data = route.request().postDataJSON();
      const index = data?.ops?.findIndex((operation: { c: string; d?: { title: string } }) =>
        operation.c === 'personalNotes' && operation.d?.title === title);
      if (!(index >= 0)) return route.continue();
      expect(data.offlineWorkspace).toEqual({ userId, dbId });
      const operation = data.ops[index];
      const response = await route.fetch();
      expect(response.status()).toBe(200);
      const result = (await response.json()).results[index];
      wire.push({ id: operation.id, baseV: operation.baseV, ok: result.ok, code: result.code });
      return route.fulfill({ response });
    });
    await openWorkspace('notes');
    const edit = panel.getByRole('list', { name: 'قائمة الملاحظات' }).getByRole('button', { name: title, exact: true });
    await expect(edit).toBeVisible();
    await context.setOffline(true);
    await edit.click();
    await expect(page.getByRole('textbox', { name: 'نص الملاحظة', exact: true })).toHaveValue(original);
    await page.getByRole('textbox', { name: 'نص الملاحظة', exact: true }).fill(local);
    await page.getByRole('button', { name: 'حفظ الملاحظة', exact: true }).click();
    await expect(panel.getByText('محفوظ على هذا الجهاز · بانتظار المزامنة', { exact: true })).toBeVisible();
    await tabs.selectOption('sync');
    await expect(conflict.getByRole('heading', { name: title, exact: true })).toBeVisible();
    expect(wire).toEqual([]);
    await submit(remote, 1);

    await context.setOffline(false);
    await expectBothVersions();
    expect(wire).toEqual([{ id, baseV: 1, ok: false, code: 'CONFLICT' }]);
    expect(await serverNotes()).toEqual([expect.objectContaining({ id, v: 2, d: expect.objectContaining({ body: remote }) })]);
    await page.reload();
    await openWorkspace('sync');
    await expectBothVersions();

    await conflict.getByRole('button', { name: 'حفظ كنسخة جديدة', exact: true }).click();
    const syncNow = sync.getByRole('button', { name: 'المزامنة الآن', exact: true });
    await expect(syncNow).toBeEnabled();
    await syncNow.click();
    await expect(sync.getByText('لا توجد تغييرات شخصية تنتظر المزامنة.', { exact: true })).toBeVisible();
    expect(wire).toHaveLength(2);
    expect(wire[1]).toEqual({ id: expect.any(String), baseV: undefined, ok: true, code: undefined });
    const copyId = wire[1].id;
    expect(copyId).not.toBe(id);
    expect(await serverNotes()).toEqual(expect.arrayContaining([
      expect.objectContaining({ id, v: 2, d: expect.objectContaining({ ownerId: userId, body: remote, labels, checklist }) }),
      expect.objectContaining({ id: copyId, v: 1, d: expect.objectContaining({ ownerId: userId, body: local, labels, checklist }) }),
    ]));
    expect(await serverNotes()).toHaveLength(2);
    await panel.getByRole('button', { name: 'العودة إلى مدار', exact: true }).click();
    const normalNotes = page.getByRole('list', { name: 'قائمة الملاحظات' });
    await expect(normalNotes.getByText(remote, { exact: true })).toHaveCount(1);
    await expect(normalNotes.getByText(local, { exact: true })).toHaveCount(1);
  } finally {
    await context.setOffline(false).catch(() => {});
    await Promise.all([context.close(), editor.page.context().close()]);
  }
});
