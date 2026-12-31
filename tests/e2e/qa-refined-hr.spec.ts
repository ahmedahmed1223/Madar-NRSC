import { expect, test } from '@playwright/test';
import { DEFAULT_ROLE_DEFINITIONS } from '../../src/shared/rbac';
import { signIn } from './helpers';

const headers = { 'X-NRCS-Client': 'web' };
const roleId = 'qa-hr-polish-reader';

test('HR mobile navigation, scope recovery and explicit planned coverage', async ({ browser }) => {
  const admin = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  let hr: Awaited<ReturnType<typeof signIn>> | undefined;
  let denied: Awaited<ReturnType<typeof signIn>> | undefined;
  try {
    const { collections } = await (await admin.page.request.get('/api/v1/data')).json();
    const actor = collections.users.find((row: any) => row.d.email === 'producer@akhbar.tv');
    const settings = collections.settings[0];
    const apply = async (ops: object[]) => {
      const r = await admin.page.request.post('/api/v1/data/sync', { headers, data: {ops} });
      expect(r.ok()).toBe(true);
      for (const result of (await r.json()).results) expect(result, JSON.stringify(result)).toMatchObject({ok:true});
    };
    await apply([{c:'settings', id:settings.id, baseV:settings.v, op:'upsert', d:{...settings.d,
      stations:[{id:'gaza',name:'غزة',linkedIds:[]},{id:'beirut',name:'بيروت',linkedIds:[]}]}}]);
    await apply([
      {c:'roles',id:roleId,op:'upsert',d:{...DEFAULT_ROLE_DEFINITIONS[0],id:roleId,roleCode:'QA_HR_POLISH_READER',nameAr:'مراجع موارد بشرية تجريبي',isSystemRole:false,screens:['hr'],permissions:['hr.view','hr.reports_view','hr.balance_view']}},
      {c:'users',id:actor.id,baseV:actor.v,op:'upsert',d:{...actor.d,stationId:'gaza',departmentId:'production',stationScopeIds:undefined,managedStationIds:[],managedGroupIds:[],customRoleId:roleId,customPermissions:[]}},
    ]);
    hr = await signIn(browser, 'producer@akhbar.tv', { viewport:{width:390,height:844},serviceWorkers:'block' });
    const page=hr.page;
    await page.goto('/hr');
    await expect(page.getByRole('heading',{name:'الموارد البشرية',exact:true})).toBeVisible();
    const selector=page.locator('[aria-label="نطاق الموارد البشرية"]').getByRole('combobox').first();
    await expect(selector).toBeVisible();
    await expect(selector.locator('option')).toHaveCount(1);
    await expect(selector).toHaveValue('gaza');
    const options=await page.request.get('/api/v1/hr/options');
    expect(options.ok()).toBe(true);
    expect(options.headers()['cache-control']).toContain('no-store');
    expect((await options.json()).scopes.every((scope:any)=>scope.stationId==='gaza')).toBe(true);
    expect((await page.request.get('/api/v1/hr/employees?stationId=beirut&departmentId=newsroom')).status()).toBe(403);
    expect((await page.request.get('/api/v1/hr/ledger?stationId=beirut&departmentId=newsroom&userId=usr-3&typeId=ANNUAL&periodFrom=2037-01-01')).status()).toBe(403);
    const scope=page.locator('[aria-label="نطاق الموارد البشرية"]');
    const department=scope.getByRole('combobox').nth(1);
    const stationBox=await selector.boundingBox(), departmentBox=await department.boundingBox();
    expect(stationBox && departmentBox && Math.abs(stationBox.y-departmentBox.y)<4).toBeTruthy();
    const requestsTab=page.getByRole('tab',{name:'الطلبات',exact:true});
    await expect(requestsTab).toBeVisible();
    const tabTarget=await requestsTab.boundingBox();expect(tabTarget&&tabTarget.height>=44).toBeTruthy();
    await page.setViewportSize({width:1440,height:900});
    await expect(page.getByRole('heading',{name:/صندوق الطلبات/})).toBeVisible();
    await page.screenshot({path:test.info().outputPath('hr-requests-refined.png'),animations:'disabled',fullPage:true});
    await page.getByRole('tab',{name:'الدوام والتغطية',exact:true}).click();
    await expect(page.getByRole('heading',{name:'التغطية المنشورة والإجازات',exact:true})).toBeVisible();
    await expect(page.getByText('الجدول المخطط لا يثبت الحضور الفعلي.',{exact:true})).toBeVisible();
    await expect(page.getByRole('region',{name:'جدول التغطية المنشورة'})).toBeVisible();
    await page.screenshot({path:test.info().outputPath('hr-coverage-refined.png'),animations:'disabled',fullPage:true});
    await page.setViewportSize({width:390,height:844});
    await page.screenshot({path:test.info().outputPath('hr-phone-refined.png'),animations:'disabled',fullPage:true});
    await page.setViewportSize({width:1440,height:900});
    await page.getByRole('tab',{name:'الأرصدة',exact:true}).click();
    await expect(page.getByRole('heading',{name:'سجل الأرصدة',exact:true})).toBeVisible();
    await expect(page.getByRole('button',{name:'عرض سياسة الإجازات',exact:true})).toBeVisible();
    await page.screenshot({path:test.info().outputPath('hr-balances-refined.png'),animations:'disabled',fullPage:true});
    await page.getByRole('button',{name:'عرض سياسة الإجازات',exact:true}).click();
    await expect(page.getByRole('heading',{name:'سياسة الإجازات والأرصدة',exact:true})).toBeVisible();
    await expect(page.getByRole('button',{name:/إضافة نوع|حفظ سياسة الإجازات|تهيئة السياسة|تعديل السياسة/})).toHaveCount(0);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await page.setViewportSize({width:320,height:740});
    await expect(page.getByRole('tab',{name:'السياسات',exact:true})).toBeVisible();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await page.setViewportSize({width:390,height:844});
    await page.reload();
    await expect(page.getByRole('heading',{name:'الموارد البشرية',exact:true})).toBeVisible();
    await expect(selector).toHaveValue('gaza');
    expect(hr.errors).toEqual([]);
    denied = await signIn(browser, 'journalist@akhbar.tv',{serviceWorkers:'block'});
    const deniedRequests:string[]=[];
    denied.page.on('request', req=>{if(new URL(req.url()).pathname.startsWith('/api/v1/hr/')) deniedRequests.push(req.url());});
    await denied.page.goto('/hr');
    await expect(denied.page.getByRole('heading',{name:'هذه الصفحة ليست ضمن صفحات دورك'})).toBeVisible();
    expect(deniedRequests).toEqual([]);
    expect((await denied.page.request.get('/api/v1/hr/options')).status()).toBe(403);
    expect(denied.errors).toEqual([]);
  } finally { await denied?.close(); await hr?.close(); await admin.close(); }
});
