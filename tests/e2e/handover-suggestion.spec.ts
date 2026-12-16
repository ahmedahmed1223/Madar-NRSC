import { expect, test } from '@playwright/test';
import { stationTimeZone } from '../../src/shared/dates';
import { stationWallTime } from '../../src/shared/stationWallTime';
import { signIn } from './helpers';

test('offers a near-end handover without creating or publishing it', async ({ browser }) => {
  const admin = await signIn(browser, 'admin@akhbar.tv');
  try {
    const { collections } = await (await admin.page.request.get('/api/v1/data')).json();
    const date = '2026-12-09';
    const zone = stationTimeZone(collections.settings[0].d.defaultTimezone) ?? 'UTC';
    const ops = ['journalist@akhbar.tv', 'editor@akhbar.tv'].map((email, index) => {
      const user = collections.users.find((row: { d: { email: string } }) => row.d.email === email);
      const shift = index ? 'EVENING' : 'MORNING';
      const id = [date, 'newsroom', shift, user.id].join(':');
      return { c: 'roster', op: 'upsert', id, d: { id, date, departmentId: 'newsroom', shift, userId: user.id, userName: user.d.fullName } };
    });
    const response = await admin.page.request.post('/api/v1/data/sync', { headers: { 'X-NRCS-Client': 'web' }, data: { ops } });
    expect((await response.json()).results.map((r: { ok: boolean }) => r.ok)).toEqual([true, true]);
    const { page, close } = await signIn(browser, 'journalist@akhbar.tv');
    try {
      const writes: string[] = [];
      page.on('request', req => {
        if (req.method() !== 'GET' && req.url().includes('/shift-handovers')) writes.push(req.method());
      });
      await page.clock.setFixedTime(new Date(stationWallTime(date, '13:45', zone)!));
      await page.goto('/roster?tab=handover');
      await page.getByRole('button', { name: 'مراجعة المسودة المقترحة' }).click({ timeout: 12000 });
      await expect(page.getByRole('combobox', { name: 'الوردية الصادرة', exact: true })).toHaveValue('MORNING');
      await expect(page.getByRole('combobox', { name: 'الوردية المستلمة', exact: true })).toHaveValue('EVENING');
      await expect(page.getByLabel('عنوان التسليم')).toHaveValue(/تسليم الوردية/);
      expect(writes).toEqual([]);
    } finally { await close(); }
  } finally { await admin.close(); }
});
