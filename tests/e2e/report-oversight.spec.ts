import { expect, test } from '@playwright/test';
import { departmentsOf } from '../../src/shared/departments';
import { signIn } from './helpers';

test('administrator can find a supervisor, preview, restrict and suspend a reporting scope independently of account changes', async ({ browser }) => {
  const admin = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 } });
  const { page } = admin;
  try {
    const { collections } = await (await page.request.get('/api/v1/data')).json();
    const [settings] = collections.settings;
    const staff = collections.users.find((row: {d: {email: string}}) => row.d.email === 'journalist@akhbar.tv');
    const department = { id: 'oversight-team', name: 'تحرير التقارير', stationIds: ['gaza'] };
    const result = await page.request.post('/api/v1/data/sync', { headers: { 'X-NRCS-Client': 'web' }, data: { ops: [
      { c: 'settings', id: settings.id, op: 'upsert', baseV: settings.v, d: {
        ...settings.d, departments: [...departmentsOf(settings.d), department],
      } },
      { c: 'users', id: staff.id, op: 'upsert', baseV: staff.v, d: {
        ...staff.d, stationId: 'gaza', departmentId: department.id,
      } },
    ] } });
    expect((await result.json()).results.every((entry: {ok:boolean}) => entry.ok)).toBe(true);
    await page.goto('/users');
    await page.getByRole('button', { name: 'الإشراف الوظيفي', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'الإشراف الوظيفي' });
    const search = dialog.getByRole('searchbox', { name: 'اختيار المشرف' });
    await search.fill('اسم غير موجود');
    await expect(dialog.getByText('لا يوجد حساب مطابق.')).toBeVisible();
    await search.fill(staff.d.fullName);
    await dialog.getByRole('button').filter({ hasText: staff.d.fullName }).click();
    const save = dialog.getByRole('button', { name: 'حفظ الإشراف' });
    await expect(save).toBeDisabled();
    await dialog.getByRole('checkbox', { name: 'غزة', exact: true }).check();
    await dialog.getByRole('checkbox', { name: /تحرير التقارير/ }).check();
    await dialog.getByRole('checkbox', { name: 'تشغيل العاجل والجرافيك' }).check();
    const preview = dialog.getByLabel('معاينة الإشراف');
    await expect(preview).toContainText('دون تصدير');
    await expect(preview).toContainText(department.name);
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await preview.scrollIntoViewIfNeeded();
      await expect(save).toBeInViewport();
      expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    }
    const read = async () => (await (await page.request.get('/api/v1/reports/oversight/' + staff.id)).json()).data;
    expect(await read()).toBeNull();
    await save.click();
    await expect(dialog.getByText('حُفظ نطاق الإشراف.')).toBeVisible();
    expect(await read()).toMatchObject({ stations:['gaza'], departments:[department.id], sources:['graphics'], member:true, enabled:true, exportable:false });
    await dialog.getByRole('button', { name:'إيقاف الإشراف', exact:true }).click();
    await page.getByRole('alertdialog').getByRole('button', { name:'إيقاف الإشراف', exact:true }).click();
    await expect(dialog.getByText('أُوقف الإشراف.')).toBeVisible();
    expect(await read()).toMatchObject({ enabled:false, version:2 });
    await page.goto('/users');
    await page.getByRole('tab', { name:'الجلسات', exact:true }).click();
    const selection = page.locator('#sessions-user');
    await selection.selectOption(staff.id);
    await page.getByRole('searchbox', { name: 'بحث: المستخدم', exact: true }).fill('اسم غير موجود');
    await expect(selection).toHaveValue(staff.id);
    await expect(selection.locator('option')).toHaveCount(2);
  } finally {
    await page.context().close();
  }
});
