import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('bulk task priority gives each task an honest outcome and retries only the rejected task', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 } });
  const specs = [
    { id: 'bulk-outcome-first', title: 'اختبار نتيجة المهمة الأولى', priority: 'NORMAL' },
    { id: 'bulk-outcome-retry', title: 'اختبار نتيجة المهمة الثانية', priority: 'NORMAL' },
    { id: 'bulk-outcome-noop', title: 'اختبار نتيجة المهمة الثالثة', priority: 'HIGH' },
  ];
  try {
    const { user } = await (await page.request.get('/api/v1/auth/me')).json();
    const setup = await page.request.post('/api/v1/data/sync', { headers: { 'X-NRCS-Client': 'web' }, data: { ops: specs.map(task => ({
      c: 'tasks', op: 'upsert', id: task.id, d: { ...task, creatorId: user.id, assigneeId: user.id,
        status: 'TODO', dueDate: '2036-06-01T12:00:00Z' },
    })) } });
    expect((await setup.json()).results.map((result: { ok: boolean }) => result.ok)).toEqual([true, true, true]);
    const data = await (await page.request.get('/api/v1/data')).json();
    const writes: string[] = [];
    let rejectOnce = true;
    await page.route('**/api/v1/data/sync', async route => {
      const { ops } = route.request().postDataJSON() as { ops: { c: string; id: string }[] };
      const matching = ops.filter(op => op.c === 'tasks' && specs.some(task => task.id === op.id));
      writes.push(...matching.map(op => op.id));
      if (rejectOnce && matching.some(op => op.id === specs[1].id)) {
        rejectOnce = false;
        return route.fulfill({ json: { rev: data.rev, dbId: data.dbId, results: ops.map(op => ({
          ok: false, code: 'CONFLICT', message: 'رفض اختباري', current: data.collections.tasks.find((row: { id: string }) => row.id === op.id),
        })) } });
      }
      return route.continue();
    });
    await page.goto('/tasks');
    await page.getByRole('group', { name: 'طريقة العرض' }).getByRole('button', { name: 'قائمة', exact: true }).click();
    const list = page.getByRole('region', { name: 'قائمة المهام' });
    const selection = (index: number) => list.getByRole('checkbox', { name: 'تحديد المهمة: ' + specs[index].title, exact: true });
    for (const index of [0, 1, 2]) await selection(index).check();
    await list.getByRole('button', { name: 'تغيير الأولوية', exact: true }).click();
    const result = list.getByRole('region', { name: 'نتائج التحديث الجماعي للمهام' });
    await expect(result).toBeVisible();
    const line = (index: number) => result.getByRole('listitem').filter({ hasText: specs[index].title });
    await expect(line(0)).toContainText('تم التحديث');
    await expect(line(1)).toContainText('لم يؤكد الخادم التحديث');
    await expect(line(2)).toContainText('القيمة مطبقة أصلًا');
    await expect(selection(0)).not.toBeChecked();
    await expect(selection(1)).toBeChecked();
    await expect(selection(2)).not.toBeChecked();
    await result.getByRole('button', { name: 'إعادة محاولة غير المؤكد فقط', exact: true }).click();
    await expect(line(1)).toContainText('تم التحديث');
    await expect(line(0)).toContainText('تم التحديث');
    await expect(line(2)).toContainText('القيمة مطبقة أصلًا');
    await expect(selection(1)).not.toBeChecked();
    expect(writes.sort()).toEqual([specs[0].id, specs[1].id, specs[1].id].sort());
    const confirmed = await (await page.request.get('/api/v1/data')).json();
    expect(confirmed.collections.tasks.filter((row: { id: string }) => specs.some(task => task.id === row.id))
      .map((row: { d: { priority: string } }) => row.d.priority)).toEqual(['HIGH', 'HIGH', 'HIGH']);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  } finally {
    await page.unroute('**/api/v1/data/sync');
    await close();
  }
});

test('bulk task status explains an unmet requirement without writing or offering retry', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 1440, height: 900 } });
  const id = 'bulk-outcome-blocked-requirement';
  const title = 'اختبار سبب تعطل المهمة';
  try {
    const { user } = await (await page.request.get('/api/v1/auth/me')).json();
    const { collections } = await (await page.request.get('/api/v1/data')).json();
    const [settings] = collections.settings;
    const setup = await page.request.post('/api/v1/data/sync', { headers: { 'X-NRCS-Client': 'web' }, data: { ops: [
      { c: 'settings', op: 'upsert', id: settings.id, baseV: settings.v, d: { ...settings.d,
        taskWorkflow: { ...settings.d.taskWorkflow, requireBlockedReason: true } } },
      { c: 'tasks', op: 'upsert', id, d: { id, title, creatorId: user.id, assigneeId: user.id,
        priority: 'NORMAL', status: 'TODO', dueDate: '2036-06-01T12:00:00Z' } },
    ] } });
    expect((await setup.json()).results.map((result: { ok: boolean }) => result.ok)).toEqual([true, true]);
    let rowWrites = 0;
    page.on('request', req => {
      if (req.method() === 'POST' && req.url().endsWith('/api/v1/data/sync')) {
        rowWrites += (req.postDataJSON().ops as { c: string; id: string }[])
          .filter(op => op.c === 'tasks' && op.id === id).length;
      }
    });
    await page.goto('/tasks');
    await page.getByRole('group', { name: 'طريقة العرض' }).getByRole('button', { name: 'قائمة', exact: true }).click();
    const list = page.getByRole('region', { name: 'قائمة المهام' });
    const selection = list.getByRole('checkbox', { name: 'تحديد المهمة: ' + title, exact: true });
    await selection.check();
    await list.getByRole('combobox', { name: 'حالة جماعية' }).selectOption('BLOCKED');
    await list.getByRole('button', { name: 'تغيير الحالة', exact: true }).click();
    const result = list.getByRole('region', { name: 'نتائج التحديث الجماعي للمهام' });
    await expect(result.getByRole('listitem').filter({ hasText: title })).toContainText('يلزم تحديد سبب التعطّل.');
    await expect(result.getByRole('button', { name: 'إعادة محاولة غير المؤكد فقط', exact: true })).toHaveCount(0);
    await expect(selection).not.toBeChecked();
    expect(rowWrites).toBe(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const search = page.getByRole('searchbox', { name: 'بحث في المهام', exact: true });
    await search.fill('تضييق نطاق النتائج');
    await expect(result).toHaveCount(0);
    await search.clear();
    await expect(selection).not.toBeChecked();
    await expect(result).toHaveCount(0);
  } finally {
    await close();
  }
});
