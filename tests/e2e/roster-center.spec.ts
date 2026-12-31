import { expect, test } from '@playwright/test';
import { addDaysIso, arabicDate, stationTimeZone } from '../../src/shared/dates';
import { stationWall } from '../../src/shared/stationTime';
import { rosterEntryId } from '../../src/shared/roster';
import { departmentsOf } from '../../src/shared/departments';
import { stationsOf } from '../../src/shared/stations';
import type { RosterCenterResponse } from '../../src/shared/rosterCenter';
import { signIn } from './helpers';

test('department center keeps proposed custom assignments separate until server-confirmed publication', async ({ browser }, info) => {
  test.setTimeout(120_000);
  const account = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 320, height: 844 } });
  try {
    const { page } = account;
    const { collections: { settings: [settings], users } } = await (await page.request.get('/api/v1/data')).json();
    const station = stationsOf(settings.d)[0];
    const member = users.find((item: { d: { email: string } }) => item.d.email === 'reporter@akhbar.tv');
    const department = { id: 'center-roster-test', name: 'قسم تغطية اختبار المركز', stationIds: [station.id] };
    const changed = await page.request.post('/api/v1/data/sync', { headers: { 'X-NRCS-Client': 'web' }, data: { ops: [
      { c: 'settings', id: settings.id, op: 'upsert', baseV: settings.v, d: { ...settings.d, departments: [...departmentsOf(settings.d), department] } },
      { c: 'users', id: member.id, op: 'upsert', baseV: member.v, d: { ...member.d, stationId: station.id, departmentId: department.id } },
    ] } });
    expect((await changed.json()).results.map((result: { ok: boolean }) => result.ok)).toEqual([true, true]);
    await page.goto('/roster');
    await page.getByRole('combobox', { name: 'القسم', exact: true }).selectOption(department.id);
    await page.getByRole('combobox', { name: 'عرض جدول الدوام' }).selectOption('center');
    const center = page.getByRole('region', { name: 'مركز دوام القسم' });
    await expect(center).toBeVisible();
    const tabs = center.getByRole('combobox', { name: 'أقسام مركز الدوام' });
    await tabs.selectOption('policy');
    await center.getByRole('radio', { name: 'مرن', exact: true }).check();
    await center.getByLabel('الحد الأدنى للتغطية اليومية').fill('1');
    await center.getByRole('spinbutton', { name: /الصباحية/ }).fill('2');
    await center.getByRole('button', { name: 'حفظ سياسة الدوام' }).click();
    await expect(center.getByRole('status').filter({ hasText: 'أكد الخادم حفظ سياسة الدوام' })).toBeVisible();
    await tabs.selectOption('planner');
    await center.getByRole('button', { name: 'الفترة التالية', exact: true }).click();
    await center.getByRole('button', { name: 'إضافة مناوبة إلى المسودة' }).click();
    await center.getByLabel('اسم الجدول الخاص (اختياري)').fill('تغطية ليلية اختبارية');
    await center.getByRole('combobox', { name: 'الموظف', exact: true }).selectOption(member.id);
    const date = await center.getByLabel('اليوم', { exact: true }).inputValue();
    await center.getByLabel('اسم الوردية', { exact: true }).fill('وردية مركز تجريبية');
    await center.getByLabel('البداية', { exact: true }).fill('23:15');
    await center.getByLabel('النهاية', { exact: true }).fill('05:30');
    await expect(center.getByText('تنتهي الوردية في اليوم التالي.')).toBeVisible();
    await center.getByRole('button', { name: 'إضافة للمسودة' }).click();
    await center.getByRole('button', { name: 'إضافة جماعية' }).click();
    await center.getByRole('checkbox', { name: member.d.fullName, exact: true }).check();
    await center.getByRole('checkbox', { name: arabicDate(date), exact: true }).check();
    await center.getByLabel('اسم الوردية', { exact: true }).fill('وردية جماعية ثانية');
    await center.getByLabel('البداية', { exact: true }).fill('11:00');
    await center.getByLabel('النهاية', { exact: true }).fill('12:00');
    await center.getByRole('button', { name: 'إضافة 1 مناوبة مقترحة' }).click();
    await expect(center.getByRole('button', { name: 'نشر المناوبات' })).toBeDisabled();
    await center.getByRole('button', { name: 'حفظ مسودة' }).click();
    await expect(center.getByText(/مسودة محفوظة/)).toBeVisible();
    await expect(center.getByRole('button', { name: 'نشر المناوبات' })).toBeEnabled();
    const url = `/api/v1/roster-center?${new URLSearchParams({ stationId: station.id, departmentId: department.id, from: date, to: date })}`;
    const read = async (): Promise<RosterCenterResponse> => (await page.request.get(url)).json();
    expect((await read()).entries.some(row => row.shiftLabel === 'وردية مركز تجريبية')).toBe(false);
    expect((await read()).policy.minCoverageByShift?.MORNING).toBe(2);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(2);
    await page.screenshot({ path: info.outputPath('roster-center-draft-mobile.png') });
    await center.getByRole('button', { name: 'نشر المناوبات' }).click();
    await page.getByRole('alertdialog', { name: 'نشر مناوبات القسم' }).getByRole('button', { name: 'نشر المناوبات', exact: true }).click();
    await expect(center.getByText('نُشرت المسودة السابقة')).toBeVisible();
    expect((await read()).entries.filter(row => ['وردية مركز تجريبية','وردية جماعية ثانية'].includes(row.shiftLabel || ''))).toHaveLength(2);
    await tabs.selectOption('coverage');
    await expect(center.getByText('لا بيانات حضور موثقة')).toBeVisible();
    await expect(center.getByRole('region', { name: 'تغطية فترات الورديات' })).toBeVisible();
    for (const width of [390, 768, 1440]) { await page.setViewportSize({ width, height: 900 }); expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(2); }
    await expect(center.getByRole('tablist', { name: 'أقسام مركز الدوام' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(2);
    await center.locator('#roster-center-title').scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath('roster-center-coverage-desktop.png') });
    await page.getByRole('button', { name: /^المظهر:/ }).click();
    await page.getByRole('menuitemradio', { name: /^ليلي/ }).click();
    await expect(page.locator('html')).toHaveClass(/dark/);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(2);
    await page.screenshot({ path: info.outputPath('roster-center-coverage-dark.png') });
    await center.getByRole('tab', { name: 'التخطيط والنشر' }).click();
    await center.getByRole('button', { name: 'الفترة التالية', exact: true }).click();
    await center.getByRole('button', { name: 'نسخ الأسبوع السابق للمسودة' }).click();
    await page.getByRole('alertdialog', { name: 'نسخ من الأسبوع السابق' }).getByRole('button', { name: 'نسخ إلى المسودة' }).click();
    await expect(center.getByText(/أُضيفت 2 مناوبة مقترحة فقط/)).toBeVisible();
    await expect(center.getByRole('button', { name: 'نشر المناوبات' })).toBeDisabled();
    await center.getByRole('button', { name: 'حفظ مسودة' }).click();
    await expect(center.getByText(/مسودة محفوظة/)).toBeVisible();
    const copiedDate = addDaysIso(date, 7);
    const copied = await (await page.request.get('/api/v1/roster-center?' + new URLSearchParams({ stationId: station.id, departmentId: department.id, from: copiedDate, to: copiedDate }))).json() as RosterCenterResponse;
    expect(copied.entries.filter(row => ['وردية مركز تجريبية','وردية جماعية ثانية'].includes(row.shiftLabel || ''))).toHaveLength(0);
    await center.locator('#roster-center-title').scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath('roster-center-copy-draft-dark.png') });
    expect(account.errors).toEqual([]);
  } finally { await account.close(); }
});

test('personal swap requires colleague consent and manager approval; delegated editor cannot publish', async ({ browser }, info) => {
  test.setTimeout(120_000);
  const admin = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 1440, height: 900 } });
  let employee: Awaited<ReturnType<typeof signIn>> | undefined;
  let peer: Awaited<ReturnType<typeof signIn>> | undefined;
  try {
    const { page } = admin;
    const { collections: { settings: [settings], users } } = await (await page.request.get('/api/v1/data')).json();
    const station = stationsOf(settings.d)[0];
    const source = users.find((item: { id: string }) => item.id === 'usr-3');
    const target = users.find((item: { id: string }) => item.id === 'usr-2');
    const department = { id: 'center-swap-test', name: 'قسم اختبار تبديل الدوام', stationIds: [station.id] };
    const changed = await page.request.post('/api/v1/data/sync', { headers: { 'X-NRCS-Client': 'web' }, data: { ops: [
      { c: 'settings', id: settings.id, op: 'upsert', baseV: settings.v, d: { ...settings.d, departments: [...departmentsOf(settings.d), department] } },
      ...[source,target].map(item => ({ c: 'users', id: item.id, op: 'upsert', baseV: item.v, d: { ...item.d, stationId: station.id, departmentId: department.id } })),
    ] } });
    expect((await changed.json()).results.map((result: { ok: boolean }) => result.ok)).toEqual([true, true, true]);
    const scope = { stationId: station.id, departmentId: department.id };
    const date = addDaysIso(stationWall(Date.now(), stationTimeZone(settings.d.defaultTimezone) ?? 'UTC').date, 7);
    const window = { ...scope, from: date, to: date };
    const proposed = { ...scope, date, shift: 'MORNING' as const, userId: source.id, userName: source.d.fullName, startTime: '08:15', endTime: '09:15', shiftLabel: 'اختبار تبديل', assignmentId: 'swap-test' };
    const entry = { ...proposed, id: rosterEntryId(proposed) };
    const counterProposed = { ...proposed, userId: target.id, userName: target.d.fullName, startTime: '12:15', endTime: '13:15', shiftLabel: 'وردية مقابلة', assignmentId: 'counter-test' };
    const counterEntry = { ...counterProposed, id: rosterEntryId(counterProposed) };
    const headers = { 'X-NRCS-Client': 'web' };
    expect((await page.request.put('/api/v1/roster-center/policy', { headers, data: { ...scope, policy: { mode: 'assignment', workingDays: [0,1,2,3,4,5,6], restDays: [], minCoverage: 0, delegateUserIds: [source.id] } } })).ok()).toBe(true);
    expect((await page.request.put('/api/v1/roster-center/draft', { headers, data: { ...window, revision: 0, entries: [entry,counterEntry] } })).ok()).toBe(true);
    expect((await page.request.post('/api/v1/roster-center/publish', { headers, data: { ...window, revision: 1 } })).ok()).toBe(true);
    const read = async (): Promise<RosterCenterResponse> => (await page.request.get('/api/v1/roster-center?' + new URLSearchParams(window))).json();
    employee = await signIn(browser, source.d.email, { viewport: { width: 390, height: 844 } });
    await employee.page.goto('/my-roster');
    const delegation = employee.page.getByRole('region', { name: 'تفويض مركز الدوام' });
    await delegation.getByRole('button', { name: 'فتح مركز الدوام' }).click();
    await expect(delegation.getByRole('button', { name: 'نشر المناوبات' })).toBeDisabled();
    await delegation.getByRole('button', { name: 'إغلاق المركز' }).click();
    await employee.page.getByRole('group', { name: 'التنقل بين فترات الدوام' }).getByRole('button', { name: 'الفترة التالية' }).click();
    const own = employee.page.getByRole('region', { name: 'تبديل مناوباتي' });
    await own.getByRole('button', { name: 'فتح طلبات التبديل' }).click();
    await own.getByLabel('الوردية المستقبلية').selectOption(entry.id);
    await own.getByRole('radio', { name: 'تبادل ورديتين', exact: true }).check();
    await expect(own.getByRole('combobox', { name: 'الزميل', exact: true }).locator(`option[value="${target.id}"]`)).toHaveCount(1);
    await own.getByRole('combobox', { name: 'الزميل', exact: true }).selectOption(target.id);
    await own.getByLabel('وردية الزميل المقابلة').selectOption(counterEntry.id);
    await own.getByLabel('سبب الطلب (اختياري)').fill('تجربة قبول الزميل');
    await own.getByRole('button', { name: 'إرسال الطلب' }).click();
    await expect(own.getByText('بانتظار الزميل', { exact: true })).toBeVisible();
    expect((await read()).entries.find(row => row.id === entry.id)?.userId).toBe(source.id);
    await employee.page.screenshot({ path: info.outputPath('roster-swap-pending-mobile.png') });

    peer = await signIn(browser, target.d.email, { viewport: { width: 768, height: 900 } });
    await peer.page.goto('/my-roster');
    await peer.page.getByRole('group', { name: 'التنقل بين فترات الدوام' }).getByRole('button', { name: 'الفترة التالية' }).click();
    const colleague = peer.page.getByRole('region', { name: 'تبديل مناوباتي' });
    await colleague.getByRole('button', { name: 'فتح طلبات التبديل' }).click();
    await colleague.getByRole('button', { name: 'قبول الطلب' }).click();
    const consent = peer.page.getByRole('alertdialog', { name: 'قبول الطلب' });
    await expect(consent).toContainText('08:15 – 09:15');
    await expect(consent).toContainText('12:15 – 13:15');
    await consent.getByRole('button', { name: 'قبول الطلب', exact: true }).click();
    await expect(colleague.getByText('بانتظار المدير', { exact: true })).toBeVisible();
    expect((await read()).entries.find(row => row.id === entry.id)?.userId).toBe(source.id);

    await page.goto('/roster');
    await page.getByRole('combobox', { name: 'القسم', exact: true }).selectOption(department.id);
    await page.getByRole('tab', { name: 'مركز الدوام' }).click();
    const center = page.getByRole('region', { name: 'مركز دوام القسم' });
    await center.getByRole('button', { name: 'الفترة التالية' }).click();
    await center.getByRole('tab', { name: 'طلبات الدوام', exact: true }).click();
    const swaps = center.getByRole('region', { name: 'طلبات تبديل المناوبات' });
    await swaps.getByRole('button', { name: 'اعتماد التبديل' }).click();
    const approval = page.getByRole('alertdialog', { name: 'اعتماد التبديل' });
    await expect(approval).toContainText('08:15 – 09:15');
    await expect(approval).toContainText('12:15 – 13:15');
    await approval.getByRole('button', { name: 'اعتماد التبديل', exact: true }).click();
    await expect(swaps.getByText('معتمد', { exact: true })).toBeVisible();
    const result = await read();
    expect(result.entries.some(row => row.id === entry.id)).toBe(false);
    expect(result.entries.some(row => row.userId === target.id && row.shiftLabel === 'اختبار تبديل')).toBe(true);
    expect(result.entries.some(row => row.userId === source.id && row.shiftLabel === 'وردية مقابلة')).toBe(true);
    expect([...employee.errors,...peer.errors,...admin.errors]).toEqual([]);
  } finally { await peer?.close(); await employee?.close(); await admin.close(); }
});
