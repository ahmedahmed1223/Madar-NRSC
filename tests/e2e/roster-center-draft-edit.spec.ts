import { expect, test } from '@playwright/test';
import { addDaysIso } from '../../src/shared/dates';
import { departmentsOf } from '../../src/shared/departments';
import { stationsOf } from '../../src/shared/stations';
import type { RosterCenterResponse } from '../../src/shared/rosterCenter';
import { signIn, stationDay } from './helpers';

test('saved draft rows can be retained across append, rename, partial removal and reopen', async ({ browser }) => {
  const admin = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 320, height: 844 } });
  try {
    const { page } = admin;
    const { collections: { settings: [settings], users } } = await (await page.request.get('/api/v1/data')).json();
    const station = stationsOf(settings.d)[0];
    const first = users.find((item: { id: string }) => item.id === 'usr-3');
    const second = users.find((item: { id: string }) => item.id === 'usr-2');
    const department = { id: 'roster-draft-edit-test', name: 'اختبار تعديل مسودة محفوظة', stationIds: [station.id] };
    const headers = { 'X-NRCS-Client': 'web' };
    const changed = await page.request.post('/api/v1/data/sync', { headers, data: { ops: [
      { c: 'settings', id: settings.id, op: 'upsert', baseV: settings.v, d: { ...settings.d, departments: [...departmentsOf(settings.d), department] } },
      ...[first, second].map(item => ({ c: 'users', id: item.id, op: 'upsert', baseV: item.v, d: { ...item.d, stationId: station.id, departmentId: department.id } })),
    ] } });
    expect((await changed.json()).results.map((result: { ok: boolean }) => result.ok)).toEqual([true, true, true]);
    const { user } = await (await page.request.get('/api/v1/auth/me')).json();
    const date = addDaysIso(await stationDay(page), 1);
    const scope = { stationId: station.id, departmentId: department.id, from: date, to: date };
    const read = async (): Promise<RosterCenterResponse> => (await page.request.get('/api/v1/roster-center?' + new URLSearchParams(scope))).json();
    const center = page.getByRole('region', { name: 'مركز دوام القسم' });
    const eventName = center.getByLabel('اسم الجدول الخاص (اختياري)');
    const openDay = async () => {
      await page.getByRole('combobox', { name: 'القسم', exact: true }).selectOption(department.id);
      await page.getByRole('combobox', { name: 'عرض جدول الدوام' }).selectOption('center');
      await center.getByRole('combobox', { name: 'فترة مركز الدوام' }).selectOption('day');
      await center.getByRole('button', { name: 'الفترة التالية', exact: true }).click();
      await expect(center.getByRole('button', { name: 'إضافة مناوبة إلى المسودة' })).toBeEnabled();
    };
    const add = async (userId: string, label: string, lead = false) => {
      await center.getByRole('button', { name: 'إضافة مناوبة إلى المسودة' }).click();
      await center.getByRole('combobox', { name: 'الموظف', exact: true }).selectOption(userId);
      await expect(center.getByLabel('اليوم', { exact: true })).toHaveValue(date);
      await center.getByLabel('اسم الوردية', { exact: true }).fill(label);
      if (lead) await center.getByRole('checkbox', { name: 'مسؤول الوردية' }).check();
      await center.getByRole('button', { name: 'إضافة للمسودة' }).click();
    };
    const save = async () => {
      const response = page.waitForResponse(res => new URL(res.url()).pathname === '/api/v1/roster-center/draft' && res.request().method() === 'PUT');
      await center.getByRole('button', { name: 'حفظ مسودة' }).click();
      const saved = await response;
      expect(saved.status(), await saved.text()).toBe(200);
      const posted = saved.request().postDataJSON().entries as Record<string, unknown>[];
      for (const row of posted) {
        expect(row).not.toHaveProperty('createdBy');
        expect(row).not.toHaveProperty('generatedFrom');
        expect(row).not.toHaveProperty('deletedAt');
      }
      await expect(center.getByRole('status').filter({ hasText: 'حُفظت المسودة وعادت من الخادم' })).toBeVisible();
    };
    await page.goto('/roster');
    await openDay();
    await eventName.fill('المسودة الأولى');
    await add(first.id, 'المناوبة الأولى', true);
    await save();
    const initial = (await read()).draft!;
    expect(initial.entries).toHaveLength(1);
    const original = initial.entries[0];
    expect(original).toMatchObject({ userId: first.id, createdBy: user.id, isLead: true, shiftLabel: 'المناوبة الأولى' });

    await page.reload();
    await openDay();
    await expect(eventName).toHaveValue('المسودة الأولى');
    await expect(center.getByText('المناوبة الأولى · مسؤول الوردية')).toBeVisible();
    await add(second.id, 'المناوبة الثانية');
    await eventName.fill('مسودة محدثة');
    await save();
    const appended = (await read()).draft!;
    expect(appended.revision).toBe(initial.revision + 1);
    expect(appended.eventName).toBe('مسودة محدثة');
    expect(appended.entries).toHaveLength(2);
    expect(appended.entries.find(item => item.id === original.id)).toEqual(original);
    expect(appended.entries.every(item => item.createdBy === user.id)).toBe(true);

    await center.getByRole('button', { name: 'حذف ' + first.d.fullName + ' من المسودة' }).click();
    await eventName.fill('مسودة بعد إزالة جزئية');
    await save();
    const retained = (await read()).draft!;
    expect(retained.revision).toBe(appended.revision + 1);
    expect(retained.eventName).toBe('مسودة بعد إزالة جزئية');
    expect(retained.entries).toEqual(appended.entries.filter(item => item.userId === second.id));
    expect(retained.status).toBe('DRAFT');
    expect((await read()).entries).toHaveLength(0);
    await page.reload();
    await openDay();
    await expect(eventName).toHaveValue('مسودة بعد إزالة جزئية');
    await expect(center.getByText('المناوبة الثانية', { exact: true })).toBeVisible();
    await expect(center.getByText(/المناوبة الأولى/)).toHaveCount(0);
    expect(admin.errors).toEqual([]);
  } finally { await admin.close(); }
});
