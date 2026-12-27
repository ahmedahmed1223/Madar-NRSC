import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('work log achievements toggle together in workload totals, drill-down, employee file and CSV', async ({ browser }) => {
  const { page, errors } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const { user } = await (await page.request.get('/api/v1/auth/me')).json();
    // Keep both records inside the default seven-day range across station and browser time zones.
    const doneAt = new Date(Date.now() - 2 * 86400_000).toISOString();
    const completed = {
      userId: user.id, stationId: user.stationId, open: false, blocked: false, overdue: false, doneAt,
    };
    const logTitle = 'إنجاز سجل العمل التجريبي';
    const taskTitle = 'مهمة التحرير المكتملة';
    const items = [
      {
        ...completed, key: 'work-log:log-1', source: 'WORK_LOG', workDate: doneAt.slice(0, 10),
        title: logTitle, typeName: 'تصوير', points: 1, ref: { nav: 'work-log', id: 'log-1' },
      },
      {
        ...completed, key: 'task:task-1', source: 'TASK',
        title: taskTitle, typeName: 'مهمة تحريرية', points: 2, ref: { nav: 'tasks', id: 'task-1' },
      },
    ];
    // Keep the real account's export decision. Only the two dated rows are synthetic.
    await page.route('**/api/v1/data/workload-summary', async route => {
      const response = await route.fetch();
      const summary = await response.json();
      expect(summary.canExportWorkLog).toBe(true);
      await route.fulfill({ response, json: { ...summary, items } });
    });
    await page.goto('/workload');
    const toggle = page.getByRole('switch', { name: 'احتساب إنجازات سجل العمل', exact: true });
    const reports = page.getByRole('button', { name: 'الأعباء والأداء', exact: true });
    await expect(toggle.or(reports).first()).toBeVisible();
    if (await reports.isVisible()) await reports.click();
    await expect(toggle).toBeChecked();

    const total = page.getByRole('button', { name: /أُنجز: عرض القائمة/ });
    await expect(total).toHaveText('2');
    await total.click();
    const drill = page.getByRole('region', { name: 'المنجز في الفترة' });
    await expect(drill.getByText(logTitle)).toBeVisible();
    await expect(drill.getByText(taskTitle)).toBeVisible();
    await toggle.press('Space');
    await expect(total).toHaveText('1');
    await expect(drill).toBeHidden();

    await page.getByRole('tab', { name: 'ملف موظف', exact: true }).click();
    await expect(toggle).not.toBeChecked();
    await page.getByRole('combobox', { name: 'الموظف', exact: true }).selectOption(user.id);
    const done = page.getByRole('region', { name: /جدول ما أنجزه/ });
    const exportFile = async () => {
      const download = page.waitForEvent('download');
      await page.getByRole('group', { name: 'تصفية ملف الإنجاز وتصديره' }).getByRole('button', { name: 'CSV' }).click();
      return readFile(await (await download).path(), 'utf8');
    };
    await expect(done.getByText(taskTitle)).toBeVisible();
    await expect(done.getByText(logTitle)).toHaveCount(0);
    const tasksOnly = await exportFile();
    expect(tasksOnly).toContain(taskTitle);
    expect(tasksOnly).not.toContain(logTitle);

    await toggle.press('Space');
    await expect(done.getByText(logTitle)).toBeVisible();
    const withLogs = await exportFile();
    expect(withLogs).toContain(taskTitle);
    expect(withLogs).toContain(logTitle);
    expect(errors).toEqual([]);
  } finally {
    await page.context().close();
  }
});
