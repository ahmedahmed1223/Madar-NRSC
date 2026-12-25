import { expect, test } from '@playwright/test';
import { departmentsOf } from '../../src/shared/departments';
import { stationsOf } from '../../src/shared/stations';
import { signIn, stationDay } from './helpers';

test('department center and recurring planner retain the authorized station without writing to another station', async ({ browser }) => {
  const admin = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 320, height: 844 } });
  try {
    const { page } = admin;
    const data = async () => (await (await page.request.get('/api/v1/data')).json()).collections;
    const { settings: [settings] } = await data();
    const [first, second, excluded] = stationsOf(settings.d);
    expect(excluded).toBeDefined();
    const department = { id: 'roster-station-context-test', name: 'قسم اختبار انتقال المحطة', stationIds: [first.id, second.id] };
    const saved = await page.request.post('/api/v1/data/sync', { headers: { 'X-NRCS-Client': 'web' }, data: { ops: [
      { c: 'settings', id: settings.id, op: 'upsert', baseV: settings.v, d: { ...settings.d, departments: [...departmentsOf(settings.d), department] } },
    ] } });
    expect((await saved.json()).results[0]).toMatchObject({ ok: true });
    const date = await stationDay(page);
    const inaccessible = await page.request.get('/api/v1/roster-center?' + new URLSearchParams({ stationId: excluded.id, departmentId: department.id, from: date, to: date }));
    expect(inaccessible.status()).toBe(403);
    await page.goto('/roster');
    await page.getByRole('combobox', { name: 'القسم', exact: true }).selectOption(department.id);
    const rootTabs = page.getByRole('combobox', { name: 'عرض جدول الدوام' });
    await rootTabs.selectOption('center');
    const center = page.getByRole('region', { name: 'مركز دوام القسم' });
    const centerStation = center.getByRole('combobox', { name: 'محطة الدوام' });
    const initial = await centerStation.inputValue();
    expect([first.id, second.id]).toContain(initial);
    const target = initial === first.id ? second.id : first.id;
    await expect(centerStation.locator('option')).toHaveCount(2);
    await expect(centerStation.locator('option[value="' + excluded.id + '"]')).toHaveCount(0);
    await centerStation.selectOption(target);
    await expect(centerStation).toHaveValue(target);
    await expect(center.getByRole('button', { name: 'إضافة مناوبة إلى المسودة' })).toBeEnabled();
    await center.getByRole('button', { name: 'الورديات والخطط المتكررة' }).click();
    const planning = page.getByRole('region', { name: 'إعدادات الدوام المتكرر' });
    const station = planning.getByRole('combobox', { name: 'محطة الخطة' });
    await expect(station).toHaveValue(target);
    await expect(station.locator('option')).toHaveCount(2);
    await expect(station.locator('option[value="' + excluded.id + '"]')).toHaveCount(0);
    const shiftName = 'قالب المحطة المختارة فقط';
    await planning.getByRole('combobox', { name: 'إعدادات الدوام' }).selectOption('shifts');
    await planning.getByRole('button', { name: 'وردية جديدة' }).click();
    await planning.getByLabel('اسم الوردية').fill(shiftName);
    await planning.getByRole('button', { name: 'حفظ ساعات الوردية' }).click();
    await expect(planning.getByText(shiftName, { exact: true })).toBeVisible();
    await expect(planning.getByRole('button', { name: 'تعديل الساعات' })).toBeVisible();
    const records = async () => (await data()).rosterPlans.filter((row: { d: { departmentId: string } }) => row.d.departmentId === department.id);
    expect(await records()).toHaveLength(1);
    expect((await records())[0].d).toMatchObject({ kind: 'shift', stationId: target, label: shiftName });

    await rootTabs.selectOption('center');
    await expect(centerStation).toHaveValue(target);
    await center.getByRole('button', { name: 'إضافة مناوبة إلى المسودة' }).click();
    await expect(center.getByLabel('قالب وردية').locator('option').filter({ hasText: shiftName })).toHaveCount(1);
    await center.getByRole('button', { name: 'إلغاء', exact: true }).click();
    await center.getByRole('button', { name: 'الورديات والخطط المتكررة' }).click();
    await expect(station).toHaveValue(target);
    await station.selectOption(initial);
    await expect(station).toHaveValue(initial);
    await rootTabs.selectOption('center');
    await expect(centerStation).toHaveValue(initial);
    await center.getByRole('button', { name: 'إضافة مناوبة إلى المسودة' }).click();
    await expect(center.getByLabel('قالب وردية').locator('option').filter({ hasText: shiftName })).toHaveCount(0);
    await center.getByRole('button', { name: 'إلغاء', exact: true }).click();
    expect((await records()).map((row: { d: { stationId: string } }) => row.d.stationId)).toEqual([target]);
    expect(admin.errors).toEqual([]);
  } finally { await admin.close(); }
});
