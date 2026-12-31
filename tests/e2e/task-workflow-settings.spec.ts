import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('workflow settings wait for server confirmation and reuse production configuration screens', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 900 } });
  let releaseSave: () => void = () => {};
  const respond = new Promise<void>(resolve => { releaseSave = resolve; });
  try {
    await page.route('**/api/v1/data/sync', async route => {
      const ops = route.request().postDataJSON()?.ops || [];
      if (!ops.some((op: { c: string; d?: { taskWorkflow?: unknown } }) => op.c === 'settings' && op.d?.taskWorkflow)) return route.continue();
      const response = await route.fetch();
      await respond;
      await route.fulfill({ response });
    });
    await page.goto('/settings');
    const production = page.getByLabel('قسم الإعدادات', { exact: true });
    await production.selectOption('production');
    const designer = page.getByRole('region', { name: 'مصمم مسارات العمل' });
    await expect(designer).toBeVisible();
    const panel = page.getByRole('region', { name: 'سير عمل المهام والتكليفات' });
    const review = panel.getByRole('checkbox', { name: 'اشتراط المراجعة قبل إكمال المهمة' });
    const blocked = panel.getByRole('checkbox', { name: 'اشتراط توضيح سبب التعطل' });
    const reopen = panel.getByRole('checkbox', { name: 'قصر إعادة الفتح على مديري المهام' });
    const rules = [review, blocked, reopen];
    const original = await Promise.all(rules.map(rule => rule.isChecked()));
    await panel.getByRole('button',{name:'تسليم ومراجعة (مخرج وقائمة تحقق)'}).click();
    await expect(review).toBeChecked();
    await expect(panel.getByRole('checkbox',{name:'اشتراط إكمال قائمة التحقق قبل التسليم'})).toBeChecked();
    await expect(panel.getByRole('checkbox',{name:'اشتراط مخرج أو ملاحظة تسليم'})).toBeChecked();
    // Presets are only local drafts. Discard before testing the canonical persistence flow.
    await panel.getByRole('button',{name:'إلغاء التغييرات'}).click();
    for (const [index, rule] of rules.entries()) await expect(rule).toBeChecked({ checked: original[index] });
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    for (const [index, rule] of rules.entries()) await rule.setChecked(!original[index]);
    const save = panel.getByRole('button', { name: 'حفظ قواعد سير العمل' });
    await save.click();
    await expect(panel.getByRole('status')).toHaveText('بانتظار تأكيد الخادم');
    await expect(save).toBeDisabled();
    releaseSave();
    await expect(panel.getByRole('status')).toHaveText('حُفظت قواعد سير العمل');

    await page.reload();
    for (const [index, rule] of rules.entries()) await expect(rule).toBeChecked({ checked: !original[index] });
    for (const [index, rule] of rules.entries()) await rule.setChecked(original[index]);
    await save.click();
    await expect(panel.getByRole('status')).toHaveText('حُفظت قواعد سير العمل');

    await panel.getByRole('button', { name: 'إعداد أنواع خطوات التكليفات' }).click();
    await expect(page.getByText('أنواع خطوات التكليفات', { exact: true })).toBeVisible();
    await production.selectOption('production');
    await panel.getByRole('button', { name: 'فتح التكليفات والقوالب' }).click();
    await expect(page).toHaveURL(/\/cards$/);
    const cardViews = page.getByRole('combobox', { name: 'التكليفات', exact: true });
    await cardViews.selectOption('TEMPLATES');
    await expect(cardViews).toHaveValue('TEMPLATES');
  } finally {
    releaseSave();
    await close();
  }
});

test('edits self-created task details and corrects an old task with a server-authored history', async ({ browser }) => {
  const admin = await signIn(browser, 'admin@akhbar.tv');
  const staff = await signIn(browser, 'reporter@akhbar.tv', { viewport: { width: 390, height: 844 } });
  const headers = { 'X-NRCS-Client': 'web' };
  const send = async (page: typeof admin.page, ops: object[]) => {
    const response = await page.request.post('/api/v1/data/sync', { headers, data: { ops } });
    expect(response.status()).toBe(200);
    const { results } = await response.json();
    expect(results.every((result: { ok: boolean }) => result.ok), JSON.stringify(results)).toBe(true);
  };
  try {
    const { collections } = await (await admin.page.request.get('/api/v1/data')).json();
    const [settings] = collections.settings;
    const actor = collections.users.find((row: { d: { email: string } }) => row.d.email === 'reporter@akhbar.tv');
    const own = 'e2e-own-task-edit';
    const legacy = 'e2e-legacy-task-edit';
    const title = 'مراجعة أرشيف الظهيرة';
    const oldTitle = 'مهمة سابقة بدون موعد';
    await send(admin.page, [
      { c: 'settings', id: settings.id, baseV: settings.v, op: 'upsert',
        d: { ...settings.d, taskWorkflow: { allowAssigneeCreateOwn: true } } },
      { c: 'tasks', id: legacy, op: 'upsert', d: { id: legacy, title: oldTitle, status: 'COMPLETED', priority: 'NORMAL' } },
    ]);
    await send(staff.page, [{ c: 'tasks', id: own, op: 'upsert', d: {
      id: own, title, assigneeId: actor.id, status: 'TODO', priority: 'NORMAL',
    } }]);

    const openTask = async (page: typeof admin.page, id: string, name: string) => {
      await page.goto('/tasks/' + id);
      const modal = page.getByRole('dialog', { name });
      if (!await modal.isVisible()) {
        await page.locator('#app-main').getByRole('button', { name: 'التفاصيل والتسليم', exact: true }).click();
      }
      await expect(modal).toBeVisible();
      return modal;
    };
    const personal = await openTask(staff.page, own, title);
    await personal.getByRole('button', { name: 'تعديل بيانات المهمة' }).click();
    const form = personal.getByRole('form', { name: 'تعديل بيانات مهمتي' });
    await form.getByLabel('وصف المهمة').fill('تدوين المواد الجديدة قبل اجتماع التحرير');
    await form.getByRole('button', { name: 'حفظ التعديل' }).click();
    await expect(personal.getByText('تدوين المواد الجديدة قبل اجتماع التحرير', { exact: true })).toBeVisible();
    await personal.locator('summary[aria-label="الخط الزمني للمهمة"]').click();
    await expect(personal.getByRole('listitem').filter({ hasText: 'الوصف' })).toContainText(actor.d.fullName);

    const oldTask = await openTask(admin.page, legacy, oldTitle);
    await oldTask.getByRole('button', { name: 'تعديل بيانات المهمة' }).click();
    await admin.page.locator('#task-title-input').fill(oldTitle + ' بعد التصحيح');
    await admin.page.getByLabel('سبب التصحيح (اختياري)').fill('تصحيح اسم التكليف');
    await admin.page.getByRole('button', { name: 'حفظ المهمة', exact: true }).click();
    await admin.page.getByRole('button', { name: 'حفظ التعديل', exact: true }).click();
    await expect.poll(async () => {
      const data = await (await admin.page.request.get('/api/v1/data')).json();
      return data.collections.tasks.find((row: { id: string }) => row.id === legacy)?.d;
    }).toMatchObject({ title: oldTitle + ' بعد التصحيح', status: 'COMPLETED', editHistory: [
      expect.objectContaining({ fields: ['title'], reason: 'تصحيح اسم التكليف', event: 'corrected' }),
    ] });
  } finally { await Promise.all([admin.close(), staff.close()]); }
});

test('task detail shows the ordered confirmed timeline and only current outputs on mobile and desktop', async ({ browser }) => {
  const admin = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 } });
  const { page } = admin;
  const id = 'e2e-timeline-confirmed';
  const title = 'تقرير مرئي للخط الزمني';
  const report = { id: 'one-report', kind: 'link', name: 'التقرير الأصلي', url: 'https://example.test/report' };
  let row: { d: Record<string, unknown>; v: number } | undefined;
  const send = async (patch: Record<string, unknown>) => {
    const response = await page.request.post('/api/v1/data/sync', { headers: { 'X-NRCS-Client': 'web' },
      data: { ops: [{ c: 'tasks', id, op: 'upsert', baseV: row?.v, d: { ...(row?.d ?? {}), id, ...patch } }] } });
    const { results } = await response.json();
    expect(results[0].ok, results[0].message).toBe(true);
    row = results[0].row;
  };
  try {
    await send({ title, status: 'TODO', priority: 'NORMAL', assigneeId: 'usr-1' });
    await send({ status: 'IN_PROGRESS' });
    await send({ status: 'IN_REVIEW', deliverables: [report] });
    const task = page.getByRole('dialog', { name: title });
    const openDetails = async () => {
      if (!await task.isVisible()) await page.getByRole('button', { name: 'التفاصيل والتسليم: ' + title }).click();
      await expect(task).toBeVisible();
    };
    await page.goto('/tasks/' + id);
    await openDetails();
    const timelineTitle = task.locator('summary[aria-label="الخط الزمني للمهمة"]');
    await expect(timelineTitle).toBeVisible();
    await timelineTitle.click();
    const timeline = task.locator('ol[aria-label="أحداث المهمة"]');
    const delivery = timeline.getByRole('listitem').filter({ hasText: 'تسليم للمراجعة' });
    await expect(delivery.getByRole('link', { name: 'التقرير الأصلي' })).toHaveAttribute('href', report.url);
    await expect(delivery.locator('time')).toHaveAttribute('datetime', /^\d{4}-\d{2}-\d{2}T/);
    // The edit rebroadcast may add a structural edit row; test the explicit workflow ordering.
    await expect(timeline.getByRole('listitem').filter({ hasText: /تسليم للمراجعة|بدء التنفيذ|أُنشئت المهمة/ }))
      .toHaveText([/تسليم للمراجعة/, /بدء التنفيذ/, /أُنشئت المهمة/]);
    const actions = task.getByRole('region', { name: 'إجراءات حالة المهمة' });
    await actions.getByLabel('سبب التغيير (اختياري)').fill('استكمال تصريح المصدر');
    await actions.getByRole('button', { name: 'إرجاع للتعديل', exact: true }).click();
    await expect(timeline.getByRole('listitem').first()).toContainText('استكمال تصريح المصدر');

    await page.setViewportSize({ width: 1440, height: 900 });
    // Reload current server version before replacing a once-linked output under the same local id.
    row = (await (await page.request.get('/api/v1/data')).json()).collections.tasks.find((task: { id: string }) => task.id === id);
    await send({ deliverables: [] });
    await send({ deliverables: [{ ...report, name: 'تقرير آخر', url: 'https://example.test/replacement' }] });
    await page.reload();
    await openDetails();
    await expect(timelineTitle).toBeVisible();
    await timelineTitle.click();
    await expect(delivery.getByText('مخرج لم يعد متاحًا')).toBeVisible();
    await expect(delivery.getByRole('link')).toHaveCount(0);
    expect(admin.errors).toEqual([]);
  } finally { await page.context().close(); }
});
