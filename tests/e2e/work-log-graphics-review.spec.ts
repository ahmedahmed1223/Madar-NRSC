import { expect, test } from '@playwright/test';
import { signIn, stationDay } from './helpers';

test('the review shortcut includes pending graphics and opens the source task without approving it', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const task = (await (await page.request.get('/api/v1/data')).json()).collections.tasks[0];
    const workDate = await stationDay(page);
    const title = 'طلب مراجعة من الجرافيك';
    const decisions: string[] = [];
    await page.route('**/api/v1/data', async route => {
      const response = await route.fetch();
      const data = await response.json();
      data.collections.tasks = [{ ...task, d: { ...task.d, title, departmentId: task.d.departmentId || 'newsroom',
        assigneeId: 'usr-6', status: 'IN_REVIEW', completedAt: undefined, cgOrigin: 'cgDaily',
        cgEvidence: { area: 'urgent', date: workDate, urgentIds: ['demo-bridge-urgent'], manual: true },
      } }];
      await route.fulfill({ response, json: data });
    });
    await page.route('**/api/v1/cg/work-review/*/*', route => {
      decisions.push(route.request().method());
      return route.abort();
    });
    // Exercise the table and its real task navigation without contacting a graphics bridge.
    await page.route('**/api/v1/work-log/rows?*', async route => {
      const response = await route.fetch();
      const data = await response.json();
      const params = new URL(route.request().url()).searchParams;
      const row = { key: 'cg-review:test', workDate, kind: 'cgDaily', title, status: 'pending',
        reviewSource: { kind: 'cgDaily', id: task.id }, linkable: true };
      data.items = params.has('kind') ? [] : [row];
      data.pending = 1;
      data.pagination.total = data.items.length;
      await route.fulfill({ response, json: data });
    });
    await page.goto('/work-log-reports');
    const listing = page.waitForRequest(req => req.url().includes('/work-log/rows?') && new URL(req.url()).searchParams.has('review'));
    await page.getByRole('button', { name: /بانتظار اعتمادك/ }).click();
    expect(new URL((await listing).url()).searchParams.has('kind')).toBe(false);
    const row = page.getByRole('row').filter({ hasText: title });
    await row.getByRole('button', { name: 'فتح الأصل' }).click();
    await expect(page).toHaveURL(url => url.pathname === '/tasks/' + task.id);
    const status = page.getByRole('combobox', { name: 'حالة إنجاز الجرافيك' });
    await expect(status).toBeEnabled();
    await status.selectOption('approve');
    await expect(page.getByRole('button', { name: 'تطبيق الحالة' })).toBeEnabled();
    await page.reload();
    await expect(status).toHaveValue('current');
    await status.selectOption('approve');
    await page.getByRole('button', { name: 'إلغاء اختيار الحالة' }).click();
    await expect(status).toHaveValue('current');
    expect(decisions).toEqual([]);
  } finally { await close(); }
});
