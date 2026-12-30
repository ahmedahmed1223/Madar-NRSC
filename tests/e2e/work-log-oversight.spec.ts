import { expect, test, type Locator } from '@playwright/test';
import { departmentsOf } from '../../src/shared/departments';
import type { User } from '../../src/types';
import { signIn, stationDay } from './helpers';

const headers = { 'X-NRCS-Client': 'web' };
const api = '/api/v1/work-log';
const reportPath = '/work-log-reports';
const reportLabel = 'متابعة سجل العمل';

test('functional work-log oversight opens the existing report, limits both filters and expires in the open session', async ({ browser },info) => {
  test.setTimeout(90_000);
  const admin = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  const request = admin.page.request;
  let observer: Awaited<ReturnType<typeof signIn>> | undefined;
  try {
    const { collections } = await (await request.get('/api/v1/data')).json();
    const [settings] = collections.settings;
    const user = (email: string): { id: string; v: number; d: User } =>
      collections.users.find((row: { d: User }) => row.d.email === email);
    const hr = { id: 'observer-hr', name: 'شؤون الموظفين', stationIds: ['beirut','istanbul'] };
    const desk = { id: 'observed-desk', name: 'فريق التحرير المشترك', stationIds: ['beirut', 'istanbul', 'gaza'] };
    const other = { id: 'other-desk', name: 'قسم مستقل', stationIds: ['beirut'] };
    const supervisor = user('journalist@akhbar.tv');
    const records = [
      { employee: user('media@akhbar.tv'), stationId: 'beirut', department: desk, title: 'مراجعة نص بيروت' },
      { employee: user('producer@akhbar.tv'), stationId: 'istanbul', department: desk, title: 'صياغة نص إسطنبول' },
      { employee: user('reporter@akhbar.tv'), stationId: 'gaza', department: desk, title: 'مادة غزة خارج المحطات' },
      { employee: user('editor@akhbar.tv'), stationId: 'beirut', department: other, title: 'مادة بيروت خارج القسم' },
    ];
    // Account permissions alone must neither establish supervision nor override read-only scope.
    const setup = await request.post('/api/v1/data/sync', { headers, data: { ops: [
      { c: 'settings', id: settings.id, op: 'upsert', baseV: settings.v, d: {
        ...settings.d, departments: [...departmentsOf(settings.d), hr, desk, other],
      } },
      { c: 'users', id: supervisor.id, op: 'upsert', baseV: supervisor.v, d: {
        ...supervisor.d, stationId: 'istanbul', departmentId: hr.id, jobTitle: 'متابع شؤون الموظفين',
        customPermissions: ['tasks.view', 'reports.view_admin', 'reports.export', '!workLog.manage',
          'workLog.view', 'workLog.approve', 'workLog.return', 'workLog.correct', 'workLog.export'],
      } },
      ...records.map(({ employee, stationId, department }) => ({
        c: 'users', id: employee.id, op: 'upsert', baseV: employee.v, d: { ...employee.d, stationId, departmentId: department.id },
      })),
    ] } });
    expect((await setup.json()).results).toMatchObject(Array.from({ length: 6 }, () => ({ ok: true })));
    const template = { id: 'coverage', title: 'عمل تحريري', reviewRequired: true, titleFieldId: 'subject',
      fields: [{ id: 'subject', label: 'العنوان', kind: 'text', required: true }] };
    for (const department of [desk, other]) {
      const saved = await request.put(api + '/configuration', { headers, data: {
        departmentId: department.id, graceDays: 2, templates: [template],
      } });
      expect(saved.status(), await saved.text()).toBe(200);
    }
    const workDate = await stationDay(admin.page);
    for (const { employee, title } of records) {
      const entry = await request.post(api + '/entries', { headers, data: {
        employeeId: employee.id, workDate, entries: [{ templateId: template.id, values: { subject: title } }],
      } });
      expect(entry.status(), await entry.text()).toBe(201);
    }
    const setDelegation = async (enabled: boolean, version: number) => {
      const result = await request.post('/api/v1/reports/oversight', { headers, data: {
        supervisor: supervisor.id, observerDepartment: hr.id, stations: ['beirut', 'istanbul'],
        departments: [desk.id], sources: ['workLog'], exportable: false, enabled, version,
      } });
      expect(await result.json()).toMatchObject({ data: { member: true, enabled, version: version + 1 } });
    };
    observer = await signIn(browser, supervisor.d.email, { viewport: { width: 1366, height: 768 }, serviceWorkers: 'block' });
    const { page } = observer;
    const metadata = async () => (await page.request.get(api + '?metadataOnly=1')).json();
    expect(await metadata()).toMatchObject({ canReport: false, canExport: false, reportDepartments: [] });
    // The account editor and directory share a grant. Saving it does not submit profile changes.
    await admin.page.goto('/users');
    await admin.page.getByRole('button', { name: 'تعديل ' + supervisor.d.fullName, exact:true }).first().click();
    const form = admin.page.getByRole('region', {name:'تعديل حساب '+supervisor.d.fullName});
    const field = form.locator('input[name=fullName]');
    await field.fill('اسم مؤقت غير محفوظ');
    await form.getByRole('button',{name:'الإشراف الوظيفي',exact:true}).click();
    const grant = form.getByRole('dialog',{name:'الإشراف الوظيفي'});
    await expect(grant.getByRole('button',{name:'تغيير المشرف'})).toHaveCount(0);
    for (const name of ['بيروت','إسطنبول','الإنجازات']) await grant.getByRole('checkbox',{name,exact:true}).check();
    await grant.getByRole('checkbox',{name:/فريق التحرير المشترك/}).check();
    await grant.getByText('فحص موظف',{exact:true}).click();
    await expect(grant.getByText(/احفظ التغييرات أولًا/)).toBeVisible();
    await grant.getByRole('button',{ name:'حفظ الإشراف',exact:true }).click();
    await expect(grant.getByText('حُفظ نطاق الإشراف.')).toBeVisible();
    const select = grant.getByRole('combobox',{name:'الموظف المراد فحصه'});
    await grant.getByRole('searchbox',{name:/الموظف المراد فحصه/}).fill(records[0].employee.d.fullName);
    await select.selectOption(records[0].employee.id);
    await expect(grant.getByText(/تتاح قراءة السجل بالإشراف الوظيفي/)).toBeVisible();
    await admin.page.setViewportSize({width:1366,height:900});
    await grant.getByText(/تتاح قراءة السجل بالإشراف الوظيفي/).scrollIntoViewIfNeeded();
    await admin.page.screenshot({path:info.outputPath('work-log-grant.png')});
    await select.selectOption(records[2].employee.id);
    await expect(grant.getByText(/خارج نطاق متابعة سجل العمل/)).toBeVisible();
    for (const width of [1366,768,390,320]) {
      await admin.page.setViewportSize({width,height:820});
      const outcome=grant.getByText(/خارج نطاق متابعة سجل العمل/);
      await outcome.evaluate(el=>el.scrollIntoView({block:'center'}));
      await expect(outcome).toBeInViewport({ratio:1});
      await expect.poll(async()=>outcome.evaluate(el=>{
        const rect=el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(rect.left+rect.width/2,rect.bottom-3));
      })).toBe(true);
      expect(await grant.evaluate(node=>node.scrollWidth-node.clientWidth)).toBeLessThanOrEqual(1);
      if (width===390) await admin.page.screenshot({path:info.outputPath('work-log-check-mobile.png')});
    }
    await admin.page.keyboard.press('Escape');
    await expect(grant).toHaveCount(0);
    await expect(field).toHaveValue('اسم مؤقت غير محفوظ');
    const savedUser = (await (await request.get('/api/v1/data')).json()).collections.users.find((r:{id:string})=>r.id===supervisor.id);
    expect(savedUser.d.fullName).toBe(supervisor.d.fullName);
    const bootstrap = page.waitForResponse(response => new URL(response.url()).pathname === '/api/v1/data' && response.ok());
    await page.reload();
    expect(await (await bootstrap).json()).toMatchObject({ workLogReportDelegated: true });
    const navigation = page.getByRole('navigation', { name: 'التنقل', exact: true });
    const group = navigation.getByRole('group', { name: 'المتابعة الإدارية', exact: true });
    const disclosure = group.getByRole('button', { name: /^المتابعة الإدارية/ });
    await expect(disclosure).toBeVisible();
    if (await disclosure.getAttribute('aria-expanded') === 'false') await disclosure.click();
    const link = group.getByRole('button', { name: reportLabel, exact: true });
    await link.click();
    await expect(page).toHaveURL(reportPath);
    const panel = page.getByRole('region', { name: reportLabel, exact: true });
    await expect(panel.getByText('نطاق الإشراف الوظيفي', { exact: true })).toBeVisible();
    const table = panel.getByRole('table', { name: 'سجل الإنجازات والأعمال المنجزة' });
    const row = (i: number) => table.getByRole('row').filter({ hasText: records[i].title });
    await expect(row(0)).toBeVisible();
    await expect(row(1)).toBeVisible();
    for (const { title } of records.slice(2)) await expect(panel).not.toContainText(title);
    await row(0).getByRole('button', { name: 'التفاصيل', exact: true }).click();
    await expect(panel.getByRole('button', {
      name: /^(مراجعة|اعتماد|إرجاع|تعديل الإنجاز|تصحيح الإنجاز|حذف الإنجاز|حذف التكرار|تصدير Excel|تصدير CSV|معاينة الطباعة)$/,
    })).toHaveCount(0);
    await row(0).getByRole('button', { name: 'طيّ التفاصيل' }).click();
    expect((await page.request.post(api + '/report/excel', { headers, data: { filters: {} } })).status()).toBe(403);

    const options = (scope: Locator, name: string) => scope.getByRole('combobox', { name, exact: true })
      .locator('option').evaluateAll(nodes => nodes.map(node => (node as HTMLOptionElement).value).filter(Boolean).sort());
    const filters = panel.locator('details').filter({ has: page.locator('summary', { hasText: 'تصفية إضافية' }) });
    await filters.locator(':scope > summary').click();
    const analysis = panel.getByRole('form', { name: 'تصفية تحليل سجل العمل' });
    for (const scope of [filters, analysis]) {
      expect(await options(scope, 'المحطة')).toEqual(['beirut', 'istanbul']);
      expect(await options(scope, 'القسم')).toEqual([desk.id]);
      expect(await options(scope, 'الموظف')).toEqual(records.slice(0, 2).map(record => record.employee.id).sort());
    }
    await filters.getByRole('combobox', { name: 'المحطة', exact: true }).selectOption('beirut');
    await expect(row(1)).toHaveCount(0);
    await expect(row(0)).toBeVisible();
    const count = panel.getByLabel('ملخص متابعة سجل العمل').locator('dd').first();
    await expect(count).toHaveText('2');
    await analysis.getByRole('combobox', { name: 'المحطة', exact: true }).selectOption('istanbul');
    await analysis.getByRole('button', { name: 'عرض التقرير', exact: true }).click();
    await expect(count).toHaveText('1');

    // The grant is metadata. A regular access refresh must evict the mounted report without a new sign-in.
    const reset = page.waitForResponse(async response => response.url().includes('/api/v1/data/changes?') &&
      response.ok() && (await response.json()).reset === true);
    await setDelegation(false, 1);
    await page.bringToFront();
    await page.evaluate(() => {
      window.dispatchEvent(new Event('focus'));
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await reset;
    await expect(panel).toHaveCount(0);
    await expect(link).toHaveCount(0);
    expect((await page.request.get(api + '/rows?view=reports')).status()).toBe(403);
    await page.goto(reportPath);
    await expect(navigation).toBeVisible();
    await expect(panel).toHaveCount(0);
    for (const { title } of records) await expect(page.locator('#app-main')).not.toContainText(title);
    expect(observer.errors).toEqual([]);
  } finally {
    await observer?.page.context().close();
    await admin.page.context().close();
  }
});

test('a saved reassignment takes precedence over an open account and supervision editor', async ({browser})=>{
  const {page,errors}=await signIn(browser,'admin@akhbar.tv',{serviceWorkers:'block'});
  try {
    const data=async()=> (await (await page.request.get('/api/v1/data')).json()).collections;
    const initial=await data();
    const original=initial.users.find((u:{d:User})=>u.d.email==='journalist@akhbar.tv');
    const [settings]=initial.settings;
    const before={id:'before-transfer',name:'المتابعة قبل النقل',stationIds:['istanbul']};
    const after={id:'after-transfer',name:'المتابعة بعد النقل',stationIds:['istanbul']};
    const sync=async (ops:unknown[])=>{
      const response=await page.request.post('/api/v1/data/sync',{headers,data:{ops}});
      expect((await response.json()).results).toMatchObject(ops.map(()=>({ok:true})));
    };
    await sync([
      {c:'settings',op:'upsert',id:settings.id,baseV:settings.v,d:{...settings.d,
        departments:[...departmentsOf(settings.d),before,after]}},
      {c:'users',op:'upsert',id:original.id,baseV:original.v,d:{...original.d,
        stationId:'istanbul',departmentId:before.id}},
    ]);
    const endpoint='/api/v1/reports/oversight';
    const existing=(await (await page.request.get(endpoint+'/'+original.id)).json()).data;
    const grant=await page.request.post(endpoint,{headers,data:{
      supervisor:original.id,observerDepartment:before.id,stations:['istanbul'],departments:[],
      sources:['workLog'],enabled:true,version:existing?.version??0,
    }});
    expect(grant.status()).toBe(200);
    await page.goto('/users');
    await page.getByRole('button',{name:'تعديل '+original.d.fullName,exact:true}).first().click();
    const form=page.getByRole('region',{name:'تعديل حساب '+original.d.fullName});
    const name=form.locator('input[name=fullName]');
    await name.fill('اسم غير مرسل');
    await form.getByRole('button',{name:'الإشراف الوظيفي',exact:true}).click();
    const dialog=form.getByRole('dialog',{name:'الإشراف الوظيفي'});
    const save=dialog.getByRole('button',{name:'حفظ الإشراف',exact:true});
    await expect(save).toBeVisible();
    await expect(save).toBeDisabled();
    const latest=async()=> (await data()).users.find((u:{id:string})=>u.id===original.id);
    const current=await latest();
    await sync([{c:'users',op:'upsert',id:current.id,baseV:current.v,d:{...current.d,departmentId:after.id}}]);
    await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
    await expect(dialog.getByText(/توقّف التفويض السابق/)).toBeVisible();
    await expect(save).toBeEnabled();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(form.getByRole('button',{name:'الإشراف الوظيفي',exact:true})).toBeDisabled();
    await expect(form.getByRole('button',{name:'حفظ التعديلات',exact:true})).toBeDisabled();
    await name.evaluate((input:HTMLInputElement)=>input.form!.requestSubmit());
    await expect(form.getByRole('alert')).toContainText('تغيّر الحساب أو استثناءاته أثناء التحرير. لم تُحفظ تعديلاتك.');
    await expect(name).toHaveValue('اسم غير مرسل');
    expect((await latest()).d).toMatchObject({departmentId:after.id,fullName:original.d.fullName});
    expect(errors).toEqual([]);
  } finally {await page.context().close();}
});
