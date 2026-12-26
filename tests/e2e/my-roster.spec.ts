import { expect, test } from '@playwright/test';
import { departmentIdOf, departmentsOf } from '../../src/shared/departments';
import { rosterEntryId, type RosterEntry } from '../../src/shared/roster';
import { openNav, signIn, stationDay } from './helpers';

test('the employee sees only their own shifts through My Work across day, week and month', async ({ browser }) => {
  const manager = await signIn(browser, 'admin@akhbar.tv');
  const staff = await signIn(browser, 'journalist@akhbar.tv', { viewport: { width: 390, height: 844 } });
  try {
    const { collections } = await (await manager.page.request.get('/api/v1/data')).json();
    const { user } = await (await staff.page.request.get('/api/v1/auth/me')).json();
    const other = collections.users.find((row: { d: { email: string } }) => row.d.email === 'editor@akhbar.tv').d;
    const departments = departmentsOf(collections.settings[0].d);
    const date = await stationDay(manager.page);
    const entries = [[user, 'NIGHT'], [other, 'MORNING']].map(([employee, shift]) => {
      const fields = { date, shift, userId: employee.id, departmentId: departmentIdOf(employee, departments),
        userName: employee.fullName, stationId: employee.stationId } as Omit<RosterEntry, 'id'>;
      return { ...fields, id: rosterEntryId(fields) };
    });
    const updated = await manager.page.request.post('/api/v1/data/sync', { headers: { 'X-NRCS-Client': 'web' }, data: {
      ops: entries.map(entry => ({ c: 'roster', id: entry.id, op: 'upsert', d: entry })),
    } });
    expect((await updated.json()).results.map((result: { ok: boolean }) => result.ok)).toEqual([true, true]);
    await staff.page.reload();
    await openNav(staff.page, 'جدول دوامي');
    const schedule = staff.page.getByRole('region', { name: 'جدول دوامي' });
    const shifts = schedule.getByRole('list', { name: 'وردياتي' });
    const summary = schedule.getByLabel('الدوام خلال الأيام السبعة المقبلة');
    await expect(summary.getByText('22:00 – 06:00', { exact: true })).toBeVisible();
    const periods = schedule.getByRole('combobox', { name: 'فترة جدول دوامي' });
    for (const period of ['day', 'week', 'month']) {
      await periods.selectOption(period);
      await expect(shifts.getByText('22:00 – 06:00', { exact: true })).toBeVisible();
      await expect(shifts.getByText('حتى اليوم التالي', { exact: true })).toBeVisible();
      await expect(schedule.getByText('06:00 – 14:00', { exact: true })).toHaveCount(0);
    }
    await schedule.getByRole('button', { name: 'الفترة التالية' }).click();
    await expect(schedule.getByRole('status')).toContainText('لا توجد ورديات مجدولة');
    await schedule.getByRole('button', { name: 'الفترة الحالية' }).click();
    await expect(shifts.getByText('22:00 – 06:00', { exact: true })).toBeVisible();
    expect(await staff.page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    expect(staff.errors).toEqual([]);
  } finally {
    await staff.close();
    await manager.close();
  }
});
