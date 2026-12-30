import { expect, test } from '@playwright/test';
import { signIn } from './helpers';
import type { User } from '../../src/types';
import { departmentsOf } from '../../src/shared/departments';

const headers = { 'X-NRCS-Client': 'web' };


test('an authorised roster manager can read HR without report export, while an ordinary reader cannot', async ({ browser }) => {
  const admin = await signIn(browser,'admin@akhbar.tv');
  const accounts = [admin];
  try {
    const { collections } = await (await admin.page.request.get('/api/v1/data')).json();
    const settings = collections.settings[0];
    const member = (email:string) => collections.users.find((row:{d:User}) => row.d.email === email);
    const manager = member('editor@akhbar.tv');
    const employee = member('producer@akhbar.tv');
    const department = { id:'hr-read', name:'قراءة الموارد البشرية', stationIds:['gaza'], headUserId:manager.id };
    const setup = await admin.page.request.post('/api/v1/data/sync',{headers, data:{ops:[
      { c:'settings',id:settings.id,op:'upsert',baseV:settings.v,d:{ ...settings.d,
        departments:[...departmentsOf(settings.d).filter(d=>d.id!==department.id),department] } },
      ...[manager,employee].map(row => ({ c:'users',op:'upsert',id:row.id,baseV:row.v,d:{
        ...row.d,stationId:'gaza',departmentId:department.id,
        ...(row.id===manager.id?{role:'STATION_MANAGER',roleId:'role-station-manager',stationScopeIds:['gaza']} : {}),
        customPermissions:['reports.view_admin','!reports.export',...(row.id===employee.id?['!roster.manage']:[])],
      } })),
    ]}});
    expect((await setup.json()).results.every((r:{ok:boolean})=>r.ok)).toBe(true);
    const reader=await signIn(browser,manager.d.email,{viewport:{width:768,height:900}});
    accounts.push(reader);
    await reader.page.goto('/reports/hr');
    const report = reader.page.locator('[data-midone-workspace="hr-reports"]');
    await expect(report.getByTestId('hr-report-loaded')).toContainText(department.name);
    await expect(report.getByRole('button',{name:/تصدير|نسخ|تنزيل/})).toHaveCount(0);
    await expect(report.getByRole('combobox',{name:'المحطة'}).locator('option')).toHaveCount(1);
    expect(reader.errors).toEqual([]);
    const unassigned=await signIn(browser,employee.d.email);
    accounts.push(unassigned);
    await unassigned.page.goto('/reports');
    await expect(unassigned.page.getByRole('navigation',{name:'أقسام التقارير'})).toBeVisible();
    await expect(unassigned.page.getByRole('button',{name:'الموارد البشرية',exact:true})).toHaveCount(0);
  } finally { for(const account of accounts.reverse())await account.close(); }
});
