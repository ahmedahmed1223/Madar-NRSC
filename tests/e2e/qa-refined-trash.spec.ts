import { expect, test } from '@playwright/test';
import { departmentsOf } from '../../src/shared/departments';
import { signIn, stationDay } from './helpers';

test('a manager filters by employee, returns an approved duplicate, then explicitly keeps the original and removes only the duplicate', async ({ browser }) => {
  test.setTimeout(90_000);
  const admin = await signIn(browser, 'admin@akhbar.tv');
  const { page } = admin;
  const contexts = [page.context()];
  const headers = { 'X-NRCS-Client': 'web' };
  const api = '/api/v1/work-log';
  try {
    const { collections } = await (await page.request.get('/api/v1/data')).json();
    const [settings] = collections.settings;
    const employee = collections.users.find((row: { d: { email: string } }) => row.d.email === 'reporter@akhbar.tv');
    const desk = { id: 'duplicate-desk', name: 'مراجعة التكرار', stationIds: ['gaza'] };
    const setup = await page.request.post('/api/v1/data/sync', { headers, data: { ops: [
      { c: 'settings', id: settings.id, op: 'upsert', baseV: settings.v, d: {
        ...settings.d, departments: [...departmentsOf(settings.d), desk],
      } },
      { c: 'users', id: employee.id, op: 'upsert', baseV: employee.v, d: {
        ...employee.d, stationId: 'gaza', departmentId: desk.id,
      } },
    ] } });
    expect((await setup.json()).results.every((result: { ok: boolean }) => result.ok)).toBe(true);
    const template = { id: 'report', title: 'تقرير', reviewRequired: true, titleFieldId: 'subject',
      fields: [{ id: 'subject', label: 'العنوان', kind: 'text', required: true }] };
    expect((await page.request.put(api + '/configuration', { headers, data: {
      departmentId: desk.id, graceDays: 2, templates: [template],
    } })).status()).toBe(200);
    const reporter = await signIn(browser, employee.d.email);
    contexts.push(reporter.page.context());
    const original = 'تقرير افتتاح المكتبة';
    const duplicate = 'إعادة تسجيل افتتاح المكتبة';
    const create = await reporter.page.request.post(api + '/entries', { headers, data: {
      workDate: await stationDay(page),
      entries: [original, duplicate].map(subject => ({ templateId: template.id, values: { subject } })),
    } });
    expect(create.status(), await create.text()).toBe(201);
    const { entryIds } = await create.json();
    expect(entryIds).toHaveLength(2);
    for (const id of entryIds) {
      const response = await page.request.post(api + '/entries/' + id + '/review', { headers, data: { status: 'approved' } });
      expect(response.status(), await response.text()).toBe(200);
    }
    await page.goto('/work-log-reports');
    const filters = page.locator('details').filter({ has: page.getByText(/^تصفية إضافية/) });
    await filters.getByText('تصفية إضافية', { exact: true }).click();
    await filters.getByRole('combobox', { name: 'الموظف', exact: true }).selectOption(employee.id);
    const row = (title: string) => page.getByRole('row').filter({ hasText: title });
    const remove = row(duplicate).getByRole('button', { name: 'حذف التكرار', exact: true });
    const reopen = 'إرجاع قبل الحذف';
    await expect(row(original)).toBeVisible();
    await expect(remove).toHaveCount(0);
    await expect(row(duplicate).getByRole('button', { name: reopen })).toBeEnabled();
    await row(duplicate).getByRole('button', { name: reopen }).press('Enter');
    const returned = page.getByRole('dialog', { name: reopen });
    await expect(returned.getByRole('button', { name: reopen })).toBeDisabled();
    await returned.getByLabel('سبب الإرجاع').fill('يتطابق هذا الإنجاز مع التقرير السابق');
    await returned.getByRole('button', { name: reopen }).click();
    await expect(returned).toBeHidden();
    await expect(remove).toBeEnabled();
    await expect(remove).toHaveAttribute('title', 'حذف التكرار');
    await expect(remove.locator('svg')).toHaveCount(1);
    await expect(remove).toHaveText('');
    await page.screenshot({path:test.info().outputPath('work-log-delete-icon.png'),animations:'disabled',fullPage:true});
    await page.setViewportSize({ width: 390, height: 844 });
    const target = await remove.boundingBox();
    expect(target && target.width >= 44 && target.height >= 44).toBeTruthy();
    await remove.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'حذف الإنجاز المكرّر' });
    const submit = dialog.getByRole('button', { name: 'حذف التكرار' });
    const keep = dialog.getByRole('combobox', { name: 'الإنجاز الأصلي' });
    await expect(keep).toHaveValue('');
    await expect(keep.getByRole('option', { name: new RegExp(duplicate) })).toHaveCount(0);
    await expect(submit).toBeDisabled();
    await dialog.getByRole('button', { name: 'إلغاء' }).click();
    await expect(dialog).toBeHidden();
    await remove.click();
    await keep.selectOption(entryIds[0]);
    await expect(submit).toBeDisabled();
    await dialog.getByLabel('سبب الحذف').fill('التقرير نفسه مسجل مرتين');
    const query = dialog.getByRole('searchbox', { name: 'بحث: الإنجاز الأصلي' });
    await query.fill('المكتبة');
    await query.press('Enter');
    await query.press('Escape');
    await expect(query).toHaveValue('');
    await expect(keep).toHaveValue(entryIds[0]);
    expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await submit.click();
    await expect(dialog).toBeHidden();
    await expect(row(duplicate)).toHaveCount(0);
    await expect(row(original)).toBeVisible();
    await page.reload();
    await expect(row(original)).toBeVisible();
    await expect(row(duplicate)).toHaveCount(0);
    const saved = await reporter.page.request.get(api + '/rows?view=personal');
    expect((await saved.json()).items.filter((item: { entry?: { id: string } }) => entryIds.includes(item.entry?.id)))
      .toMatchObject([{ entry: { id: entryIds[0], status: 'approved' } }]);
    // The synthetic duplicate was removed, but the approved original remains.
    // Restoration is separate, scoped and requires a reason; merely opening the bin cannot change a row.
    expect((await reporter.page.request.get(api + '/duplicate-trash')).status()).toBe(403);
    const reportHeader = page.locator('[aria-labelledby="work-log-title"] > header');
    await reportHeader.getByRole('link', { name: 'سلة المحذوفات', exact: true }).click();
    const trash = page.getByRole('region', { name: 'محذوفات إنجازات العمل' });
    await expect(page).toHaveURL(/\/trash\/work-log/);
    await expect(trash.getByText(duplicate, { exact: true })).toBeVisible();
    const beforeRestore = await reporter.page.request.get(api + '/rows?view=personal');
    expect((await beforeRestore.json()).items.some((item: {entry?: {id:string}}) => item.entry?.id === entryIds[1])).toBe(false);
    await page.setViewportSize({width:1440,height:900});
    await trash.scrollIntoViewIfNeeded();
    await page.screenshot({path:test.info().outputPath('work-log-general-trash.png'),animations:'disabled',fullPage:true});
    await trash.getByRole('button', { name: 'استعادة', exact: true }).click();
    await expect(page.getByText('تأكيد استعادة «' + duplicate + '»', { exact: true })).toBeVisible();
    const restore = trash.getByRole('button', { name: 'تأكيد الاستعادة', exact: true });
    await expect(restore).toBeDisabled();
    await trash.getByLabel('سبب الاستعادة', { exact: true }).fill('تبين أن الإنجاز عمل مستقل');
    await page.setViewportSize({width:390,height:844});
    await page.screenshot({path:test.info().outputPath('work-log-restore-phone.png'),animations:'disabled',fullPage:true});
    await restore.click();
    await expect(trash.getByText(duplicate, { exact: true })).toHaveCount(0);
    await expect.poll(async () => {
      const result = await reporter.page.request.get(api + '/rows?view=personal');
      return (await result.json()).items.filter((item: { entry?: { id: string } }) => entryIds.includes(item.entry?.id)).map((item: { entry: { id: string; status: string } }) => item.entry);
    }).toEqual(expect.arrayContaining([expect.objectContaining({id:entryIds[0],status:'approved'}),expect.objectContaining({id:entryIds[1],status:'returned'})]));
    expect([...admin.errors, ...reporter.errors]).toEqual([]);
  } finally { await Promise.all(contexts.map(context => context.close())); }
});
