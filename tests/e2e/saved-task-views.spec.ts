import { expect, test } from '@playwright/test';
import { openNav, signIn, waitForSetupReviewAcknowledgement } from './helpers';

test('saves task search and sort and restores a personal default only in a fresh tab', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 } });
  try {
    await openNav(page, 'المهام');
    const modes = page.getByRole('group', { name: 'طريقة العرض' });
    await modes.getByRole('button', { name: 'قائمة', exact: true }).click();
    const search = page.getByRole('searchbox', { name: 'بحث في المهام' });
    const sort = page.getByRole('combobox', { name: 'ترتيب المهام' });
    await search.fill('تكليف المساء');
    await sort.selectOption('TITLE');
    await page.getByRole('button', { name: 'الفلاتر', exact: true }).click();
    await page.getByRole('button', { name: 'حفظ الفلتر الحالي' }).click();
    await page.getByLabel('اسم العرض المحفوظ').fill('متابعة المساء');
    await page.getByRole('button', { name: 'حفظ', exact: true }).click();

    await search.fill('استعلام عابر');
    await sort.selectOption('FOLLOW_UP');
    await page.getByRole('button', { name: 'متابعة المساء', exact: true }).click();
    await expect(search).toHaveValue('تكليف المساء');
    await expect(sort).toHaveValue('TITLE');

    await page.getByRole('button', { name: 'العرض الافتراضي: متابعة المساء', exact: true }).click();
    await expect(page.getByRole('button', { name: 'العرض الافتراضي: متابعة المساء', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: 'إعادة ضبط الفلاتر' }).click();
    await expect(search).toHaveValue('');
    await waitForSetupReviewAcknowledgement(page);
    await page.reload();
    await expect(search).toHaveValue('');

    const fresh = await page.context().newPage();
    await fresh.goto('/tasks');
    await expect(fresh.getByRole('searchbox', { name: 'بحث في المهام' })).toHaveValue('تكليف المساء');
    await expect(fresh.getByRole('combobox', { name: 'ترتيب المهام' })).toHaveValue('TITLE');
    expect(await fresh.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await fresh.close();
  } finally {
    await close();
  }
});

test('two personal task views restore their filters, columns and density on desktop and phone', async ({ browser }) => {
  const { page, errors } = await signIn(browser, 'admin@akhbar.tv', {
    viewport: { width: 1440, height: 900 }, serviceWorkers: 'block',
  });
  const { user } = await (await page.request.get('/api/v1/auth/me')).json();
  const entries = [
    { id: 'view-morning', title: 'مهمة تجهيز الصباح' },
    { id: 'view-evening', title: 'مهمة تجهيز المساء' },
  ];
  const response = await page.request.post('/api/v1/data/sync', {
    headers: { 'X-NRCS-Client': 'web' },
    data: { ops: entries.map(entry => ({ c: 'tasks', op: 'upsert', id: entry.id,
      d: { ...entry, assigneeId: user.id, status: 'TODO', priority: 'NORMAL', dueDate: '2036-06-01T12:00:00Z' } })) },
  });
  expect((await response.json()).results.map((result: { ok: boolean }) => result.ok)).toEqual([true, true]);
  await openNav(page, 'المهام');
  await page.getByRole('button', { name: 'قائمة', exact: true }).click();
  const taskSearch = page.getByRole('searchbox', { name: 'بحث في المهام', exact: true });
  const views = page.getByRole('group', { name: 'العروض المحفوظة للمهام' });
  const layout = page.getByRole('group', { name: 'أعمدة المهام الاختيارية' });
  const assignee = layout.getByRole('checkbox', { name: 'المسؤول المكلف', exact: true });
  const due = layout.getByRole('checkbox', { name: 'تاريخ الاستحقاق', exact: true });
  const density = page.getByRole('combobox', { name: 'كثافة قائمة المهام' });
  const row = (id: string) => page.locator(`[data-task-id="${id}"]`);
  const save = async (name: string) => {
    await views.getByRole('button', { name: 'حفظ الفلتر الحالي', exact: true }).click();
    await views.getByRole('textbox', { name: 'اسم العرض المحفوظ', exact: true }).fill(name);
    await views.getByRole('button', { name: 'حفظ', exact: true }).click();
    await expect(views.getByRole('button', { name, exact: true })).toBeVisible();
  };

  await page.getByRole('button', { name: /^الفلاتر/ }).click();
  await taskSearch.fill('تجهيز الصباح');
  await expect(row('view-morning')).toBeVisible();
  await due.uncheck();
  await density.selectOption('compact');
  await save('وردية الصباح');
  await taskSearch.fill('تجهيز المساء');
  await expect(row('view-evening')).toBeVisible();
  await due.check();
  await assignee.uncheck();
  await density.selectOption('standard');
  await save('وردية المساء');

  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await views.getByRole('button', { name: 'وردية الصباح', exact: true }).click();
    await expect(taskSearch).toHaveValue('تجهيز الصباح');
    await expect(assignee).toBeChecked();
    await expect(due).not.toBeChecked();
    await expect(row('view-morning').locator('[data-task-column="assignee"]')).toBeVisible();
    await expect(row('view-morning').locator('[data-task-column="due"]')).toHaveCount(0);
    await expect(row('view-evening')).toHaveCount(0);
    await expect(density).toHaveValue('compact');
    await density.selectOption('standard');
    const standardHeight = (await row('view-morning').boundingBox())!.height;
    const morning = views.getByRole('button', { name: 'وردية الصباح', exact: true });
    await morning.focus();
    await page.keyboard.press('Enter');
    await expect(density).toHaveValue('compact');
    await expect.poll(async () => (await row('view-morning').boundingBox())!.height).toBeLessThan(standardHeight);
    const detail = row('view-morning').getByRole('button', { name: /التفاصيل والتسليم/ });
    expect((await detail.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await views.getByRole('button', { name: 'وردية المساء', exact: true }).click();
    await expect(taskSearch).toHaveValue('تجهيز المساء');
    await expect(density).toHaveValue('standard');
    await expect(assignee).not.toBeChecked();
    await expect(due).toBeChecked();
    await expect(row('view-evening').locator('[data-task-column="assignee"]')).toHaveCount(0);
    await expect(row('view-evening').locator('[data-task-column="due"]')).toBeVisible();
    await expect(row('view-morning')).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }

  await layout.getByRole('button', { name: 'استعادة الأعمدة الافتراضية', exact: true }).click();
  await expect(assignee).toBeChecked();
  await expect(due).toBeChecked();
  await expect(taskSearch).toHaveValue('تجهيز المساء');
  await views.getByRole('button', { name: 'وردية المساء', exact: true }).click();
  await expect(assignee).not.toBeChecked();
  await expect(due).toBeChecked();
  await taskSearch.fill('تجهيز الصباح');
  await views.getByRole('button', { name: 'تعديل العرض المحفوظ: وردية المساء' }).click();
  await views.getByRole('textbox', { name: 'اسم العرض المحفوظ' }).fill('وردية انتقالية');
  await views.getByRole('button', { name: 'حفظ الفلاتر الحالية في العرض' }).click();
  await taskSearch.clear();
  await views.getByRole('button', { name: 'وردية انتقالية', exact: true }).click();
  await expect(taskSearch).toHaveValue('تجهيز الصباح');
  await expect(views.getByRole('button', { name: 'وردية الصباح', exact: true })).toBeVisible();
  await expect(views.getByRole('button', { name: 'وردية المساء', exact: true })).toHaveCount(0);
  expect(errors).toEqual([]);
  await page.context().close();
});
