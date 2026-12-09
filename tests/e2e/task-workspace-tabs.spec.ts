import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('pins two exact task references without restoring private data or an editing action', async ({ browser }) => {
  const admin = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 } });
  const page = admin.page;
  const records = [
    { id: 'workspace-open-task-1', title: 'المرجع الأول للتبويب' },
    { id: 'workspace-open-task-2', title: 'المرجع الثاني للتبويب' },
  ];
  const csrf = { 'X-NRCS-Client': 'web' };
  const save = async (ops: object[]) => (await (await page.request.post('/api/v1/data/sync', { headers: csrf, data: { ops } })).json()).results;
  const tabs = page.getByRole('region', { name: 'تبويبات العمل المثبّتة' });
  try {
    expect(await save(records.map(task => ({ c: 'tasks', id: task.id, op: 'upsert',
      d: { ...task, assigneeId: 'usr-1', status: 'TODO', priority: 'NORMAL' } })))).toMatchObject([{ ok: true }, { ok: true }]);
    await page.goto('/tasks');
    await page.getByRole('button', { name: 'قائمة', exact: true }).click();
    for (const record of records) {
      await page.getByRole('button', { name: record.title, exact: true }).click();
      const dialog = page.getByRole('dialog', { name: record.title, exact: true });
      await dialog.getByRole('button', { name: 'تثبيت المهمة في تبويبات العمل' }).click();
      await expect(dialog.getByRole('button', { name: 'إلغاء تثبيت تبويب المهمة' })).toHaveAttribute('aria-pressed', 'true');
      await dialog.getByRole('button', { name: 'إغلاق تفاصيل المهمة' }).click();
    }
    const persisted = await page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith('madar:tasks:resume:v1:') && key.endsWith(':pinned'))
      .map(key => ({ key, value: JSON.parse(localStorage.getItem(key) || 'null') })));
    expect(persisted).toEqual([{ key: expect.stringContaining('usr-1'), value: records.map(({ id }) =>
      ({ id, view: 'LIST', sort: 'FOLLOW_UP', split: false })) }]);
    await page.reload();
    await expect(tabs).toBeVisible();
    await expect(tabs.getByText(records[0].title, { exact: true })).toHaveCount(0);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    const exactReads: string[] = [];
    const writes: string[] = [];
    page.on('request', req => {
      if (req.url().endsWith('/data/references') && req.postDataJSON().scope) exactReads.push(req.postDataJSON().ids[0]);
      if (req.url().endsWith('/data/sync')) writes.push(req.url());
    });
    await tabs.getByRole('button', { name: 'تبويب مهمة 2', exact: true }).click();
    const second = page.getByRole('dialog', { name: records[1].title, exact: true });
    await expect(second).toBeVisible();
    expect(exactReads).toEqual([records[1].id]);
    expect(writes).toEqual([]);
    await second.getByRole('button', { name: 'إغلاق تفاصيل المهمة' }).click();
    await expect(tabs.getByRole('listitem')).toHaveCount(2);

    const replacement = await signIn(browser, 'reporter@akhbar.tv', { viewport: { width: 390, height: 844 } });
    try {
      await replacement.page.evaluate(entries => entries.forEach(({ key, value }) => localStorage.setItem(key, JSON.stringify(value))), persisted);
      await replacement.page.goto('/tasks');
      await expect(replacement.page.getByRole('heading', { name: 'المهام', exact: true })).toBeVisible();
      await expect(replacement.page.getByRole('region', { name: 'تبويبات العمل المثبّتة' })).toHaveCount(0);
    } finally { await replacement.close(); }

    const data = (await (await page.request.get('/api/v1/data')).json()).collections;
    const removed = data.tasks.find((task: { id: string; v: number }) => task.id === records[0].id);
    expect(await save([{ c: 'tasks', id: records[0].id, op: 'delete', baseV: removed.v }])).toMatchObject([{ ok: true }]);
    await page.reload();
    await expect(page.getByRole('button', { name: records[0].title, exact: true })).toHaveCount(0);
    await tabs.getByRole('button', { name: 'تبويب مهمة 1', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: 'المهمة السابقة لم تعد متاحة.' })).toBeVisible();
    await expect(tabs.getByRole('listitem')).toHaveCount(1);
    expect(exactReads.at(-1)).toBe(records[0].id);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    let finish: () => void = () => {};
    const waiting = new Promise<void>(resolve => { finish = resolve; });
    let markEntered: () => void = () => {};
    const entered = new Promise<void>(resolve => { markEntered = resolve; });
    await page.route('**/api/v1/data/references', async route => {
      const body = route.request().postDataJSON();
      if (!body.scope || body.ids[0] !== records[1].id) { await route.continue(); return; }
      try {
        const response = await route.fetch();
        markEntered();
        await waiting;
        await route.fulfill({ response });
      } catch { /* The cancelled request must not render a drawer. */ }
    });
    try {
      await tabs.getByRole('button', { name: 'تبويب مهمة 1', exact: true }).click();
      await entered;
      await tabs.getByRole('button', { name: 'إغلاق تبويب مهمة 1', exact: true }).click();
    } finally { finish(); }
    await expect(tabs).toHaveCount(0);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.reload();
    await expect(tabs).toHaveCount(0);
  } finally { await admin.close(); }
});
