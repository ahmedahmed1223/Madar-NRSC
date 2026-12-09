import { expect, test } from '@playwright/test';
import { signIn, stationDay } from './helpers';

test('a manual achievement shows its authorized source beside the title, on desktop and phone', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv');
  try {
    const today = await stationDay(page);
    const { user } = await (await page.request.get('/api/v1/auth/me')).json();
    await page.route('**/api/v1/work-log/rows?*', async route => {
      const response = await route.fetch();
      if (!response.ok()) return route.fulfill({ response });
      const data = await response.json();
      data.items = [true, false].map((linkable, index) => ({
        key: 'entry:provenance-' + index, kind: 'manual', status: 'recorded', workDate: today,
        title: linkable ? 'إنجاز له مهمة متاحة' : 'إنجاز بلا رابط متاح',
        linkable,
        entry: { id: 'provenance-' + index, employeeId: user.id, employeeName: user.fullName, workDate: today, status: 'recorded', own: true,
          source: { kind: 'task', id: 'task-provenance-' + index }, values: {}, templateSnapshot: { title: 'إنجاز تجريبي', fields: [] } },
      }));
      await route.fulfill({ response, json: data });
    });
    await page.goto('/work-log');
    await page.getByRole('tab', { name: 'الإنجازات السابقة', exact: true }).click();
    const visible = page.getByRole('row').filter({ hasText: 'إنجاز له مهمة متاحة' });
    const hidden = page.getByRole('row').filter({ hasText: 'إنجاز بلا رابط متاح' });
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      const source = visible.getByRole('rowheader').getByRole('button', { name: 'فتح المهمة المرتبطة', exact: true });
      await expect(source).toHaveText('فتح المهمة المرتبطة');
      await expect(hidden.getByRole('button', { name: 'فتح المهمة المرتبطة', exact: true })).toHaveCount(0);
      await expect(visible.getByRole('button', { name: 'فتح المهمة المرتبطة', exact: true })).toHaveCount(1);
    }
    await visible.getByRole('button', { name: 'فتح المهمة المرتبطة', exact: true }).click();
    await expect(page).toHaveURL(/\/tasks\/task-provenance-0$/);
  } finally {
    await close();
  }
});
