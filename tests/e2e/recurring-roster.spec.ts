import { expect, test } from '@playwright/test';
import { addDaysIso } from '../../src/shared/dates';
import { departmentsOf } from '../../src/shared/departments';
import { stationsOf } from '../../src/shared/stations';
import { signIn } from './helpers';

test('recurring overnight shifts keep past versions and accept a manual daily override', async ({ browser }, info) => {
  const account = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 320, height: 844 } });
  try {
    const { page } = account;
    const data = async () => (await (await page.request.get('/api/v1/data')).json()).collections;
    const { settings: [settings], users } = await data();
    const station = stationsOf(settings.d)[0];
    const member = users.find((item: { d: { email: string } }) => item.d.email === 'reporter@akhbar.tv');
    const department = { id: 'recurring-roster-test', name: 'فريق المناوبات التجريبي', stationIds: [station.id] };
    const changed = await page.request.post('/api/v1/data/sync', { headers: { 'X-NRCS-Client': 'web' }, data: { ops: [
      { c: 'settings', id: settings.id, op: 'upsert', baseV: settings.v, d: { ...settings.d, departments: [...departmentsOf(settings.d), department] } },
      { c: 'users', id: member.id, op: 'upsert', baseV: member.v, d: { ...member.d, stationId: station.id, departmentId: department.id } },
    ] } });
    expect((await changed.json()).results.map((result: { ok: boolean }) => result.ok)).toEqual([true, true]);
    await page.goto('/roster');
    await page.getByRole('combobox', { name: 'القسم', exact: true }).selectOption(department.id);
    await page.getByRole('button', { name: 'إعداد الدوام المتكرر' }).click();
    const planning = page.getByRole('region', { name: 'إعدادات الدوام المتكرر' });
    const tabs = planning.getByRole('combobox', { name: 'إعدادات الدوام' });
    const confirm = page.getByRole('alertdialog', { name: 'تأكيد التغييرات' });
    await tabs.selectOption('shifts');
    await planning.getByRole('button', { name: 'وردية جديدة' }).click();
    await planning.getByLabel('اسم الوردية').fill('تغطية ليلية');
    await planning.getByLabel('وقت البداية').fill('22:15');
    await planning.getByLabel('وقت النهاية').fill('06:45');
    await expect(planning.getByText('تنتهي الوردية في اليوم التالي.')).toBeVisible();
    await planning.getByRole('button', { name: 'حفظ ساعات الوردية' }).click();
    await expect(planning.getByRole('button', { name: 'تعديل الساعات' })).toBeVisible();

    await tabs.selectOption('plans');
    await planning.getByRole('button', { name: 'خطة جديدة' }).click();
    const plan = planning.getByRole('form', { name: 'خطة دوام جديدة' });
    const starts = await plan.getByLabel('يبدأ التطبيق من').inputValue();
    await plan.getByRole('combobox', { name: 'الوردية', exact: true }).selectOption({ label: 'تغطية ليلية · 22:15 – 06:45' });
    await plan.getByRole('button', { name: 'إضافة وردية', exact: true }).click();
    const days = plan.getByRole('group', { name: 'أيام تغطية ليلية' });
    for (const day of await days.getByRole('checkbox').all()) await day.check();
    await plan.getByRole('button', { name: 'مراجعة الخطة وحفظها' }).click();
    await confirm.getByRole('button', { name: 'تأكيد التغييرات', exact: true }).click();
    await expect(plan).toHaveCount(0);

    await planning.getByRole('button', { name: 'تعديل الخطة', exact: true }).click();
    const upcoming = planning.getByRole('form', { name: 'تعديل الخطة المستقبلية' });
    await expect(upcoming.getByRole('combobox', { name: 'نطاق التطبيق' })).toBeDisabled();
    await expect(upcoming.getByLabel('يبدأ التطبيق من')).toHaveValue(starts);
    await upcoming.getByRole('checkbox', { name: 'تحديد تاريخ نهاية' }).check();
    await upcoming.getByLabel('تاريخ النهاية').fill(addDaysIso(starts, 42));
    await upcoming.getByRole('button', { name: 'مراجعة الخطة وحفظها' }).click();
    await confirm.getByRole('button', { name: 'تأكيد التغييرات', exact: true }).click();
    await expect(upcoming).toHaveCount(0);

    await tabs.selectOption('shifts');
    await planning.getByRole('button', { name: 'تعديل الساعات' }).click();
    await planning.getByLabel('وقت البداية').fill('23:30');
    await planning.getByRole('button', { name: 'حفظ ساعات الوردية' }).click();
    await confirm.getByRole('button', { name: 'تأكيد التغييرات', exact: true }).click();
    await expect(planning.getByLabel('وقت البداية')).toHaveCount(0);
    await tabs.selectOption('plans');
    await planning.getByRole('button', { name: 'تعديل من تاريخ' }).click();
    const revision = planning.getByRole('form', { name: 'تعديل خطة الدوام' });
    const effective = await revision.getByLabel('تاريخ سريان التعديل').inputValue();
    expect(effective > starts).toBe(true);
    await revision.getByRole('button', { name: 'اعتماد ساعات الوردية الحالية' }).click();
    await revision.getByRole('button', { name: 'مراجعة الخطة وحفظها' }).click();
    await confirm.getByRole('button', { name: 'تأكيد التغييرات', exact: true }).click();
    await expect(revision).toHaveCount(0);
    await page.getByRole('button', { name: 'إغلاق إعداد الدوام' }).click();

    await page.getByRole('combobox', { name: 'الفترة', exact: true }).selectOption('day');
    const day = page.getByLabel('يوم المناوبة');
    const daily = page.getByRole('region', { name: 'مناوبات اليوم المختار' });
    await day.fill(starts);
    await expect(daily.getByText('22:15 – 06:45', { exact: true })).toBeVisible();
    await expect(daily.getByRole('button', { name: member.d.fullName, exact: true })).toHaveCount(0);
    await day.fill(effective);
    await expect(daily.getByText('23:30 – 06:45', { exact: true })).toBeVisible();

    const morning = daily.getByRole('region', { name: 'الصباحية', exact: true });
    await morning.getByRole('button', { name: /^إضافة مناوب/ }).click();
    await morning.getByRole('combobox', { name: 'اختر الموظف' }).selectOption(member.id);
    await expect(morning.getByRole('button', { name: member.d.fullName, exact: true })).toBeVisible();
    await expect(daily.getByText('23:30 – 06:45', { exact: true })).toHaveCount(0);

    await page.getByRole('combobox', { name: 'الفترة', exact: true }).selectOption('month');
    const monthly = page.getByRole('region', { name: 'مناوبات الشهر' });
    await monthly.getByLabel('الشهر', { exact: true }).fill(addDaysIso(effective, 1).slice(0, 7));
    await expect(monthly.getByText('23:30 – 06:45', { exact: true }).first()).toBeVisible();
    expect(await monthly.evaluate(node => node.scrollWidth - node.clientWidth)).toBe(0);
    await page.screenshot({ path: info.outputPath('monthly-roster-mobile.png') });
    const records = (await data()).rosterPlans as { d: { kind: string; departmentId: string } }[];
    expect(records.filter(item => item.d.kind === 'plan' && item.d.departmentId === department.id)).toHaveLength(2);
    expect(account.errors).toEqual([]);
  } finally { await account.close(); }
});
