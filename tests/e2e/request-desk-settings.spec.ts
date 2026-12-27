import { expect, test } from '@playwright/test';
import { departmentsOf } from '../../src/shared/departments';
import { signIn, openNav, openSettingsSection } from './helpers';
import { sync } from './work-controls-helpers';
import { visitScreen } from './ux-navigation';

test('an administrator previews, cancels and confirms the execution specialty without changing earlier requests', async ({ browser }) => {
  test.setTimeout(100_000);
  const { page, errors, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  const snapshot = async () => (await (await page.request.get('/api/v1/data')).json()).collections;
  const id = 'city-post';
  const name = 'وحدة تنفيذ محلية';
  try {
    const [settings] = (await snapshot()).settings;
    await sync(page, [
      { c: 'settings', op: 'upsert', id: settings.id, baseV: settings.v, d: { ...settings.d,
        departments: [...departmentsOf(settings.d), { id, name, stationIds: ['beirut'] }],
      } },
      { c: 'requests', op: 'upsert', id: 'old-local-queue', d: { stationId: 'beirut', type: 'MONTAGE', title: 'القسم السابق' } },
    ]);
    await page.reload();
    await openNav(page, 'الإعدادات');
    await openSettingsSection(page, 'الهيكل التنظيمي');
    await page.getByRole('group', { name: 'طرق عرض الهيكل التنظيمي' }).getByRole('button', { name: 'مخطط الأقسام', exact: true }).click();
    await page.getByRole('button', { name: 'تحرير مخطط الأقسام' }).click();
    const form = page.getByRole('form', { name: 'الأقسام الإدارية' });
    await form.getByRole('button', { name: 'قائمة الأقسام' }).click();
    await form.getByLabel('بحث في الأقسام').fill(name);
    await form.getByLabel('اختصاص تنفيذ طلبات الأقسام').selectOption('montage');
    const save = form.getByRole('button', { name: 'حفظ الأقسام' });
    const confirm = page.getByRole('alertdialog', { name: 'تأكيد التغييرات' });
    await save.click();
    await expect(confirm).toContainText('المونتاج');
    await confirm.getByRole('button', { name: 'إلغاء', exact: true }).click();
    const current = async () => departmentsOf((await snapshot()).settings[0].d).find(department => department.id === id);
    expect((await current())?.requestDeskId).toBeUndefined();
    await save.click();
    await confirm.getByRole('button', { name: 'تأكيد التغييرات', exact: true }).click();
    await expect(form.getByText('حُفظت الأقسام الإدارية')).toBeVisible();
    expect((await current())?.requestDeskId).toBe('montage');
    expect((await snapshot()).requests.find((row: { id: string }) => row.id === 'old-local-queue').d.departmentId).toBe('montage');
    await visitScreen(page, '/requests');
    await page.getByRole('button', { name: 'طلب جديد', exact: true }).click();
    const requestForm = page.getByRole('region', { name: 'طلب من قسم', exact: true });
    await requestForm.getByLabel('محطة التنفيذ', { exact: true }).selectOption('beirut');
    await expect(requestForm.getByText('القسم المنفذ: ' + name)).toBeVisible();
    await requestForm.getByRole('button', { name: 'إلغاء', exact: true }).click();
    expect(errors).toEqual([]);
  } finally { await close(); }
});
