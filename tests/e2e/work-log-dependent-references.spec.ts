import { expect, test } from '@playwright/test';
import { departmentsOf } from '../../src/shared/departments';
import { stationsOf } from '../../src/shared/stations';
import { signIn } from './helpers';

test('a field employee selects the editing department and its recipient, then adds the time only when delivered', async ({ browser }) => {
  const manager = await signIn(browser, 'admin@akhbar.tv');
  const staff = await signIn(browser, 'journalist@akhbar.tv', { viewport: { width: 390, height: 844 } });
  try {
    const { collections } = await (await manager.page.request.get('/api/v1/data')).json();
    const settings = collections.settings[0];
    const actor = collections.users.find((row: { d: { email: string } }) => row.d.email === 'journalist@akhbar.tv');
    const editor = collections.users.find((row: { d: { email: string } }) => row.d.email === 'media@akhbar.tv');
    const station = actor.d.stationId || stationsOf(settings.d)[0].id;
    const point = 'montage-delivery-point';
    const camera = 'camera-delivery';
    const montage = 'montage-delivery';
    const headers = { 'X-NRCS-Client': 'web' };
    const updated = await manager.page.request.post('/api/v1/data/sync', { headers, data: { ops: [
      { c: 'settings', id: settings.id, op: 'upsert', baseV: settings.v, d: { ...settings.d,
        stations: [...stationsOf(settings.d), { id: point, name: 'نقطة مونتاج', kind: 'field', parentStationId: station }],
        departments: [...departmentsOf(settings.d), { id: camera, name: 'تصوير التغطيات', stationIds: [station] },
          { id: montage, name: 'مونتاج التغطيات', stationIds: [point] }],
      } },
      { c: 'users', id: actor.id, op: 'upsert', baseV: actor.v, d: { ...actor.d, departmentId: camera, stationId: station } },
      { c: 'users', id: editor.id, op: 'upsert', baseV: editor.v, d: { ...editor.d, departmentId: montage, stationId: point } },
    ] } });
    expect((await updated.json()).results.map((row: { ok: boolean }) => row.ok)).toEqual([true, true, true]);
    const show = { fieldId: 'delivered', values: ['true'] };
    const config = await manager.page.request.put('/api/v1/work-log/configuration', { headers, data: {
      departmentId: camera, graceDays: 2, templates: [{ id: 'report-delivery', title: 'تسليم التصوير', reviewRequired: false, fields: [
        { id: 'subject', label: 'عنوان الإنجاز', kind: 'text', required: true },
        { id: 'delivered', label: 'تم التسليم للمونتاج', kind: 'checkbox' },
        { id: 'section', label: 'قسم التسليم', kind: 'reference', referenceKind: 'department', referenceScope: 'visibleStations',
          required: true, visibleWhen: show },
        { id: 'employee', label: 'اسم مستلم المواد', kind: 'reference', referenceKind: 'employee', referenceScope: 'visibleStations',
          referenceDepartmentField: 'section', required: true, visibleWhen: show },
        { id: 'deliveryStation', label: 'محطة التسليم', kind: 'reference', referenceKind: 'station' },
        { id: 'deliveryTime', label: 'تاريخ ووقت التسليم', kind: 'dateTime', required: true, visibleWhen: show },
      ] }],
    } });
    expect(config.status(), await config.text()).toBe(200);
    const page = staff.page;
    await page.goto('/work-log');
    await page.getByRole('button', { name: 'إضافة إنجاز', exact: true }).click();
    const date = page.getByLabel('تاريخ ووقت التسليم *', { exact: true });
    await expect(date).toHaveCount(0);
    await page.getByRole('checkbox', { name: 'تم التسليم للمونتاج', exact: true }).check();
    await expect(date).toBeVisible();
    const section = page.getByRole('combobox', { name: 'قسم التسليم *', exact: true });
    await section.selectOption(montage);
    const recipient = page.getByRole('combobox', { name: 'اسم مستلم المواد *', exact: true });
    const filter = page.getByRole('combobox', { name: 'المحطة أو النقطة — اسم مستلم المواد', exact: true });
    await filter.selectOption(point);
    await expect(recipient.getByRole('option')).toHaveCount(2);
    await recipient.selectOption(editor.id);
    await section.selectOption(camera);
    await expect(recipient).toHaveValue('');
    await section.selectOption(montage);
    await recipient.selectOption(editor.id);
    await page.getByLabel('عنوان الإنجاز *', { exact: true }).fill('تسليم تغطية يومية إلى المونتاج');
    const workDate = await page.getByLabel('تاريخ العمل', { exact: true }).inputValue();
    await date.fill(workDate + 'T13:20');
    await page.getByRole('button', { name: 'حفظ الدفعة' }).click();
    const achievement = page.getByRole('row').filter({ hasText: 'تسليم تغطية يومية إلى المونتاج' });
    await achievement.getByRole('button', { name: 'التفاصيل' }).click();
    await expect(page.getByText(editor.d.fullName, { exact: true })).toBeVisible();
    await expect(page.getByText('مونتاج التغطيات', { exact: true })).toBeVisible();
    await expect(page.getByText(/13:20/)).toBeVisible();
    await page.getByRole('button', { name: 'سجل العمل دون اتصال', exact: true }).click();
    await expect(page.getByRole('radio', { name: 'حماية على هذا الجهاز' })).toBeChecked();
    await page.getByRole('button', { name: 'تجهيز السجل', exact: true }).click();
    await page.getByRole('button', { name: 'تسجيل إنجاز', exact: true }).click();
    await page.context().setOffline(true);
    try {
      const offlineForm = page.locator('form').last();
      await offlineForm.getByRole('checkbox', { name: 'تم التسليم للمونتاج', exact: true }).check();
      const cachedSection = offlineForm.getByRole('combobox', { name: 'قسم التسليم *', exact: true });
      await expect(cachedSection.getByRole('option', { name: /مونتاج التغطيات/ })).toHaveCount(1);
      await cachedSection.selectOption(montage);
      const cachedRecipient = offlineForm.getByRole('combobox', { name: 'اسم مستلم المواد *', exact: true });
      await expect(cachedRecipient.getByRole('option')).toHaveCount(2);
      await cachedRecipient.selectOption(editor.id);
      await offlineForm.getByRole('combobox', { name: 'محطة التسليم', exact: true }).selectOption(point);
      await offlineForm.getByLabel('عنوان الإنجاز *', { exact: true }).fill('تسليم ميداني محفوظ بلا اتصال');
      await offlineForm.getByLabel('تاريخ ووقت التسليم *', { exact: true }).fill(workDate + 'T14:20');
      await offlineForm.getByRole('button', { name: 'حفظ الإنجاز على الجهاز' }).click();
      await expect(page.getByText('بانتظار المزامنة', { exact: true })).toBeVisible();
    } finally {
      await page.context().setOffline(false);
    }
    await expect.poll(async () => {
      const response = await page.request.get('/api/v1/work-log');
      return (await response.json()).entries.find((row: { values: Record<string, string> }) =>
        row.values.subject === 'تسليم ميداني محفوظ بلا اتصال')?.values;
    }, { timeout: 20_000 }).toMatchObject({ section: montage, employee: editor.id, deliveryStation: point, deliveryTime: workDate + 'T14:20' });
    await page.getByRole('button', { name: 'العودة إلى مدار', exact: true }).click();
    expect(staff.errors).toEqual([]);
  } finally {
    await staff.page.context().close();
    await manager.close();
  }
});
