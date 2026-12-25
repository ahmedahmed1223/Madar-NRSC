import { expect, test } from '@playwright/test';
import { addDaysIso } from '../../src/shared/dates';
import { departmentsOf } from '../../src/shared/departments';
import { rosterEntryId } from '../../src/shared/roster';
import { stationsOf } from '../../src/shared/stations';
import { signIn, stationDay } from './helpers';

test('published staffing remains independent of saved forecasts, discard and conflicts until publication', async ({ browser }, info) => {
  test.setTimeout(120_000);
  const admin = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 320, height: 844 } });
  let employee: Awaited<ReturnType<typeof signIn>> | undefined;
  try {
    const { page } = admin;
    const { collections: { settings: [settings], users } } = await (await page.request.get('/api/v1/data')).json();
    const station = stationsOf(settings.d)[0];
    const first = users.find((item: { id: string }) => item.id === 'usr-3');
    const second = users.find((item: { id: string }) => item.id === 'usr-2');
    const department = { id: 'center-coverage-test', name: 'اختبار تغطية الدوام المنشورة', stationIds: [station.id] };
    const headers = { 'X-NRCS-Client': 'web' };
    const changed = await page.request.post('/api/v1/data/sync', { headers, data: { ops: [
      { c: 'settings', id: settings.id, op: 'upsert', baseV: settings.v, d: { ...settings.d, departments: [...departmentsOf(settings.d), department] } },
      ...[first, second].map(item => ({ c: 'users', id: item.id, op: 'upsert', baseV: item.v, d: { ...item.d, stationId: station.id, departmentId: department.id } })),
    ] } });
    expect((await changed.json()).results.map((result: { ok: boolean }) => result.ok)).toEqual([true, true, true]);
    const date = addDaysIso(await stationDay(page), 1);
    const scope = { stationId: station.id, departmentId: department.id };
    const window = { ...scope, from: date, to: date };
    const published = { ...scope, date, shift: 'MORNING' as const, userId: first.id, userName: first.d.fullName, startTime: '06:00', endTime: '14:00', shiftLabel: 'وردية مؤكدة', assignmentId: 'published-coverage' };
    expect((await page.request.put('/api/v1/roster-center/policy', { headers, data: { ...scope, policy: { mode: 'flex', workingDays: [0,1,2,3,4,5,6], restDays: [], minCoverage: 2, minCoverageByShift: { MORNING: 2 }, delegateUserIds: [] } } })).ok()).toBe(true);
    expect((await page.request.put('/api/v1/roster-center/draft', { headers, data: { ...window, revision: 0, entries: [{ ...published, id: rosterEntryId(published) }] } })).ok()).toBe(true);
    expect((await page.request.post('/api/v1/roster-center/publish', { headers, data: { ...window, revision: 1 } })).ok()).toBe(true);
    employee = await signIn(browser, second.d.email, { viewport: { width: 390, height: 844 } });
    const personal = async () => {
      const result = await employee!.page.request.get('/api/v1/my-roster?' + new URLSearchParams({ from: date, to: date }));
      expect(result.ok()).toBe(true);
      return (await result.json()).shifts;
    };
    expect(await personal()).toHaveLength(0);
    await page.goto('/roster');
    await page.getByRole('combobox', { name: 'القسم', exact: true }).selectOption(department.id);
    await page.getByRole('combobox', { name: 'عرض جدول الدوام' }).selectOption('center');
    const center = page.getByRole('region', { name: 'مركز دوام القسم' });
    await center.getByRole('combobox', { name: 'فترة مركز الدوام' }).selectOption('day');
    await center.getByRole('button', { name: 'الفترة التالية', exact: true }).click();
    const tabs = center.getByRole('combobox', { name: 'أقسام مركز الدوام' });

    const add = async (userId: string, label: string, start = '06:00', end = '14:00') => {
      await tabs.selectOption('planner');
      await center.getByRole('button', { name: 'إضافة مناوبة إلى المسودة' }).click();
      await center.getByRole('combobox', { name: 'الموظف', exact: true }).selectOption(userId);
      await expect(center.getByLabel('اليوم', { exact: true })).toHaveValue(date);
      await center.getByLabel('اسم الوردية', { exact: true }).fill(label);
      await center.getByLabel('البداية', { exact: true }).fill(start);
      await center.getByLabel('النهاية', { exact: true }).fill(end);
      await center.getByRole('button', { name: 'إضافة للمسودة' }).click();
    };
    const save = async () => {
      await center.getByRole('button', { name: 'حفظ مسودة' }).click();
      await expect(center.getByRole('status').filter({ hasText: 'حُفظت المسودة وعادت من الخادم' })).toBeVisible();
    };
    const coverage = async (confirmed: number, forecast: number | null) => {
      await tabs.selectOption('coverage');
      const daily = center.getByRole('region', { name: 'التغطية اليومية المنشورة' });
      const morning = center.getByRole('region', { name: 'تغطية فترات الورديات' }).getByRole('listitem').filter({ hasText: 'الصباحية' });
      for (const row of [daily, morning]) {
        await expect(row.getByText(new RegExp('^التغطية المنشورة\\s*' + confirmed + '/2$'))).toBeVisible();
        await expect(row.getByText(confirmed < 2 ? 'نقص تغطية' : 'تغطية كافية', { exact: true })).toBeVisible();
        if (forecast === null) await expect(row.getByText(/بعد نشر المسودة/)).toHaveCount(0);
        else await expect(row.getByText(new RegExp('^بعد نشر المسودة\\s*' + forecast + '/2$'))).toBeVisible();
      }
      const hours = center.getByRole('region', { name: 'تقرير الدوام المخطط' });
      await expect(hours.getByText('ساعات الدوام المخططة المنشورة', { exact: true })).toBeVisible();
      await expect(hours.getByText('لا بيانات حضور موثقة')).toBeVisible();
      await expect(hours.locator('dd').first()).toHaveText(String(confirmed * 8));
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(2);
    };

    await add(second.id, 'وردية مقترحة فقط');
    await save();
    expect(await personal()).toHaveLength(0);
    await coverage(1, 2);
    const html = page.locator('html');
    const appearance = page.getByRole('button', { name: /^المظهر:/ });
    const daily = center.getByRole('region', { name: 'التغطية اليومية المنشورة' });
    const morning = center.getByRole('region', { name: 'تغطية فترات الورديات' }).getByRole('listitem').filter({ hasText: 'الصباحية' });
    for (const [style, label] of [['modern', 'الحديثة'], ['midone', 'Midone']] as const) {
      await page.setViewportSize({ width: 1440, height: 900 });
      await appearance.click();
      await page.getByRole('menu', { name: 'المظهر' }).getByRole('group', { name: 'نمط الواجهة' }).getByRole('menuitemradio', { name: label, exact: true }).click();
      await expect(html).toHaveAttribute('data-ui-style', style);
      await page.keyboard.press('Escape');
      for (const [theme, themeLabel] of [['light', 'نهاري'], ['dark', 'ليلي']] as const) {
        await page.setViewportSize({ width: 1440, height: 900 });
        await appearance.click();
        await page.getByRole('menu', { name: 'المظهر' }).getByRole('menuitemradio', { name: new RegExp('^' + themeLabel) }).click();
        if (theme === 'dark') await expect(html).toHaveClass(/dark/);
        else await expect(html).not.toHaveClass(/dark/);
        for (const width of [320, 390, 768, 1440]) {
          await page.setViewportSize({ width, height: 900 });
          await expect.poll(() => center.evaluate(node => Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, node.scrollWidth - node.clientWidth)), { message: style + '/' + theme + '/' + width }).toBeLessThanOrEqual(2);
          for (const row of [daily, morning]) {
            await expect(row.getByText(/^التغطية المنشورة\s*1\/2$/)).toBeVisible();
            await expect(row.getByText(/^بعد نشر المسودة\s*2\/2$/)).toBeVisible();
          }
          if (width === 320 || width === 1440) {
            await daily.scrollIntoViewIfNeeded();
            await page.screenshot({ path: info.outputPath('coverage-draft-' + style + '-' + theme + '-' + width + '.png') });
          }
        }
      }
    }
    await page.setViewportSize({ width: 320, height: 844 });

    await tabs.selectOption('planner');
    await center.getByRole('button', { name: 'حذف ' + second.d.fullName + ' من المسودة' }).click();
    await save();
    await coverage(1, null);
    expect(await personal()).toHaveLength(0);

    await add(first.id, 'تعارض مقصود', '07:00', '13:00');
    await save();
    await expect(center.getByText('تعارضات تمنع نشر المسودة')).toBeVisible();
    await expect(center.getByRole('button', { name: 'نشر المناوبات' })).toBeDisabled();
    await coverage(1, null);
    await expect(center.getByText('لا توقع صالح للنشر بسبب تعارضات المسودة.', { exact: true })).toBeVisible();
    expect(await personal()).toHaveLength(0);
    await tabs.selectOption('planner');
    await center.getByRole('button', { name: 'حذف ' + first.d.fullName + ' من المسودة' }).click();
    await save();
    await add(second.id, 'وردية مقترحة فقط');
    await save();
    await center.getByRole('button', { name: 'نشر المناوبات' }).click();
    await page.getByRole('alertdialog', { name: 'نشر مناوبات القسم' }).getByRole('button', { name: 'نشر المناوبات', exact: true }).click();
    await expect(center.getByText('نُشرت المسودة السابقة')).toBeVisible();
    await coverage(2, null);
    expect(await personal()).toHaveLength(1);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole('button', { name: /^المظهر:/ }).click();
    await page.getByRole('menuitemradio', { name: /^ليلي/ }).click();
    await expect(page.locator('html')).toHaveClass(/dark/);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(2);
    await page.screenshot({ path: info.outputPath('coverage-published-desktop.png') });
    expect([...admin.errors, ...employee.errors]).toEqual([]);
  } finally { await employee?.close(); await admin.close(); }
});
