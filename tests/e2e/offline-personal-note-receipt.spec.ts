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

    await page.route('**/api/v1/data/sync', async route => {
      if (route.request().method() !== 'POST') return route.continue();
      const data = route.request().postDataJSON();
      const index = data?.ops?.findIndex((op: { c: string; d?: { title?: string } }) => op.c === 'personalNotes' && op.d?.title === title);
      if (!(index >= 0)) return route.continue();
      expect(data.offlineWorkspace).toEqual({ userId: identity.userId, dbId: identity.dbId });
      const { id } = data.ops[index];
      const response = await route.fetch();
      expect(response.status()).toBe(200);
      const result = (await response.json()).results[index];
      receipts.push({ id, v: (result.row ?? result.current)?.v, ok: result.ok, code: result.code });
      if (receipts.length === 1) {
        expect(result).toMatchObject({ ok: true, row: { id, v: 1 } });
        // Drop only the browser's reply, after the real SQLite write has returned.
        return route.abort('connectionreset');
      }
      return route.fulfill({ response });
    });
    await context.setOffline(true);
    await page.reload();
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
