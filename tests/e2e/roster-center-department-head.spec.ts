import { expect, test } from '@playwright/test';
import { departmentsOf } from '../../src/shared/departments';
import { stationsOf } from '../../src/shared/stations';
import { arabicDate } from '../../src/shared/dates';
import type { RosterCenterResponse } from '../../src/shared/rosterCenter';
import { signIn } from './helpers';

test('department head assigns individual and group duties only within their scope; delegate cannot publish', async ({ browser }) => {
  test.setTimeout(120_000);
  const admin = await signIn(browser, 'admin@akhbar.tv');
  const accounts = [admin];
  try {
    const headers = { 'X-NRCS-Client': 'web' };
    const { settings: [settings], users } = (await (await admin.page.request.get('/api/v1/data')).json()).collections;
    const [station, foreignStation] = stationsOf(settings.d);
    const head = users.find((r:any) => r.d.email === 'journalist@akhbar.tv');
    const staff = users.find((r:any) => r.d.email === 'reporter@akhbar.tv');
    const second = users.find((r:any) => r.d.email === 'producer@akhbar.tv');
    const outside = users.find((r:any) => r.d.email === 'editor@akhbar.tv');
    const department = { id: 'qa-head-only', name: 'قسم اختبار رئيس القسم', headUserId: head.id, stationIds: [station.id, foreignStation.id] };
    const other = { id: 'qa-outside-head', name: 'قسم آخر', stationIds: [station.id] };
    const setup = await admin.page.request.post('/api/v1/data/sync', { headers, data: { ops: [
      { c: 'settings', op: 'upsert', id: settings.id, baseV: settings.v, d: { ...settings.d, departments: [...departmentsOf(settings.d), department, other], stations: stationsOf(settings.d).map(site => ({ ...site, linkedIds: [], isMain: false, parentStationId: undefined })) } },
      ...[head, staff, second, outside].map(item => ({
        c: 'users', op: 'upsert', id: item.id, baseV: item.v,
        d: { ...item.d, departmentId: item === outside ? other.id : department.id, stationId: station.id,
        },
      })),
    ] } });
    expect((await setup.json()).results.map((r:any) => ({ok:r.ok, code:r.code}))).toEqual(Array.from({length:5}, () => ({ok:true, code:undefined})));

    const manager = await signIn(browser, head.d.email, { viewport: { width: 390, height: 844 } });
    accounts.push(manager);
    const { page } = manager;
    await page.goto('/roster');
    await page.getByRole('combobox', { name: 'القسم', exact: true }).selectOption(department.id);
    await expect(page.getByRole('combobox', { name: 'القسم', exact: true }).locator('option[value="' + other.id + '"]')).toHaveCount(0);
    await page.getByRole('combobox', { name: 'عرض جدول الدوام' }).selectOption('center');
    const center = page.getByRole('region', { name: 'مركز دوام القسم' });
    await expect(center.getByRole('combobox', { name: 'محطة الدوام' }).locator('option')).toHaveCount(1);
    await center.getByRole('combobox', {name:'فترة مركز الدوام'}).selectOption('day');
    await center.getByRole('button', { name: 'الفترة التالية', exact: true }).click();
    await center.getByRole('button', { name: 'إضافة مناوبة إلى المسودة' }).click();
    const employee = center.getByRole('combobox', { name: 'الموظف', exact: true });
    await expect(employee.locator('option[value="' + outside.id + '"]')).toHaveCount(0);
    await employee.selectOption(staff.id);
    const date = await center.getByLabel('اليوم', { exact: true }).inputValue();
    await center.getByLabel('اسم الوردية', { exact: true }).fill('اختبار دوام فردي ليلي');
    await center.getByLabel('البداية', { exact: true }).fill('23:15');
    await center.getByLabel('النهاية', { exact: true }).fill('05:30');
    await expect(center.getByText('تنتهي الوردية في اليوم التالي.')).toBeVisible();
    await center.getByRole('button', { name: 'إضافة للمسودة' }).click();
    await center.getByRole('button', { name: 'إضافة جماعية' }).click();
    await expect(center.getByRole('checkbox', { name: outside.d.fullName, exact: true })).toHaveCount(0);
    await center.getByRole('checkbox', { name: staff.d.fullName, exact: true }).check();
    await center.getByRole('checkbox', { name: second.d.fullName, exact: true }).check();
    await center.getByRole('checkbox', { name: arabicDate(date), exact: true }).check();
    await center.getByLabel('اسم الوردية', { exact: true }).fill('اختبار دوام جماعي');
    await center.getByLabel('البداية', { exact: true }).fill('10:00');
    await center.getByLabel('النهاية', { exact: true }).fill('11:00');
    await center.getByRole('button', { name: 'إضافة 2 مناوبة مقترحة' }).click();
    await center.getByRole('button', { name: 'حفظ مسودة' }).click();
    await expect(center.getByRole('button', { name: 'نشر المناوبات' })).toBeEnabled();

    const scope = { stationId: station.id, departmentId: department.id, from: date, to: date };
    const read = async (scopeOverride: Record<string,string> = {}) =>
      await page.request.get('/api/v1/roster-center?' + new URLSearchParams({...scope, ...scopeOverride}));
    const before = await (await read()).json() as RosterCenterResponse;
    expect(before.entries.filter(r => r.shiftLabel?.startsWith('اختبار دوام'))).toHaveLength(0);
    expect(before.draft?.entries).toHaveLength(3);
    expect((await read({departmentId: other.id})).status()).toBe(403);
    expect((await read({stationId: foreignStation.id})).status()).toBe(403);
    await center.getByRole('button', { name: 'نشر المناوبات' }).click();
    await page.getByRole('alertdialog', {name:'نشر مناوبات القسم'}).getByRole('button',{name:'نشر المناوبات'}).click();
    await expect(center.getByText('أكد الخادم النشر وتم تحديث الجدول.')).toBeVisible();
    const after = await (await read()).json() as RosterCenterResponse;
    expect(after.entries.filter(r => r.shiftLabel?.startsWith('اختبار دوام'))).toHaveLength(3);
    expect(after.entries.filter(r => r.shiftLabel?.startsWith('اختبار دوام')).every(r => r.stationId===station.id && r.departmentId===department.id)).toBe(true);
    await center.getByRole('combobox', { name: 'أقسام مركز الدوام' }).selectOption('policy');
    const delegate = center.getByRole('checkbox', { name: staff.d.fullName, exact:true });
    await delegate.check();
    await center.getByRole('button', { name:'حفظ سياسة الدوام' }).click();
    await expect(center.getByText('أكد الخادم حفظ سياسة الدوام.')).toBeVisible();

    const worker = await signIn(browser, staff.d.email, { viewport:{width:390,height:844} });
    accounts.push(worker);
    await worker.page.goto('/my-roster');
    const delegated = worker.page.getByRole('region', {name:'تفويض مركز الدوام'});
    await delegated.getByRole('button', {name:'فتح مركز الدوام'}).click();
    await expect(delegated.getByRole('button',{name:'نشر المناوبات'})).toBeDisabled();
    expect((await worker.page.request.post('/api/v1/roster-center/publish',{headers,data:{...scope,revision:after.draft!.revision}})).status()).toBe(403);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(2);
    expect([...manager.errors,...worker.errors]).toEqual([]);
  } finally { for (const account of accounts.reverse()) await account.close(); }
});

test('station-scoped supervisor with settings access never sees another station in the roster planner', async ({ browser }) => {
  const admin = await signIn(browser,'admin@akhbar.tv');
  let manager: Awaited<ReturnType<typeof signIn>> | undefined;
  try {
    const headers = { 'X-NRCS-Client': 'web' };
    const {settings:[settings],users} = (await (await admin.page.request.get('/api/v1/data')).json()).collections;
    const [station,foreign] = stationsOf(settings.d);
    const supervisor = users.find((r:any) => r.d.email === 'producer@akhbar.tv');
    const department = {id:'qa-restricted-roster',name:'قسم متعدد المحطات للاختبار',stationIds:[station.id,foreign.id]};
    const setup = await admin.page.request.post('/api/v1/data/sync',{headers,data:{ops:[
      {c:'settings',id:settings.id,op:'upsert',baseV:settings.v,d:{...settings.d,departments:[...departmentsOf(settings.d),department]}},
      {c:'users',id:supervisor.id,op:'upsert',baseV:supervisor.v,d:{...supervisor.d,role:'STATION_MANAGER',customRoleId:undefined,customPermissions:['system.settings'],stationId:station.id,departmentId:department.id,stationScopeIds:[station.id]}},
    ]}});
    expect((await setup.json()).results.map((r:any)=>({ok:r.ok,code:r.code,message:r.message}))).toEqual([{ok:true,code:undefined,message:undefined},{ok:true,code:undefined,message:undefined}]);
    manager = await signIn(browser,supervisor.d.email,{viewport:{width:390,height:844}});
    const {page} = manager;
    await page.goto('/roster');
    await page.getByRole('combobox',{name:'القسم',exact:true}).selectOption(department.id);
    await page.getByRole('combobox',{name:'عرض جدول الدوام'}).selectOption('center');
    const center = page.getByRole('region',{name:'مركز دوام القسم'});
    const stationSelect = center.getByRole('combobox',{name:'محطة الدوام'});
    const query = new URLSearchParams({stationId:foreign.id,departmentId:department.id,from:'2099-01-01',to:'2099-01-01'});
    expect((await page.request.get('/api/v1/roster-center?'+query)).status()).toBe(403);
    await expect(stationSelect.locator('option[value="'+foreign.id+'"]')).toHaveCount(0);
    await expect(stationSelect).toHaveValue(station.id);
    await center.getByRole('button',{name:'الورديات والخطط المتكررة'}).click();
    const recurring = page.getByRole('region',{name:'إعدادات الدوام المتكرر'});
    await expect(recurring.getByRole('combobox',{name:'محطة الخطة'}).locator('option[value="'+foreign.id+'"]')).toHaveCount(0);
  } finally { await manager?.close(); await admin.close(); }
});
