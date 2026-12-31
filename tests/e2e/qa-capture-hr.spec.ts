import { expect, test } from '@playwright/test';
import { DEFAULT_ROLE_DEFINITIONS } from '../../src/shared/rbac';
import { signIn } from './helpers';

const headers = { 'X-NRCS-Client': 'web' };
const roleId = 'qa-hr-scope-reader';

test('explicit HR route, read-only station scope and denied ungranted account', async ({ browser }) => {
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
      {c:'roles',id:roleId,op:'upsert',d:{...DEFAULT_ROLE_DEFINITIONS[0],id:roleId,roleCode:'QA_HR_SCOPE_READER',nameAr:'مراجع موارد بشرية تجريبي',isSystemRole:false,screens:['hr'],permissions:['hr.view','hr.reports_view','hr.balance_view']}},
      {c:'users',id:actor.id,baseV:actor.v,op:'upsert',d:{...actor.d,stationId:'gaza',departmentId:'production',stationScopeIds:undefined,managedStationIds:[],managedGroupIds:[],customRoleId:roleId,customPermissions:[]}},
    ]);
    hr = await signIn(browser, 'producer@akhbar.tv', { viewport:{width:1440,height:900},serviceWorkers:'block' });
    const page=hr.page;
    await page.goto('/hr');
    await expect(page.getByRole('heading',{name:'الموارد البشرية',exact:true})).toBeVisible();
    const probe = await page.request.get('/api/v1/hr/options');
    console.log('QA HR options status',probe.status());
    expect(probe.ok(),await probe.text()).toBe(true);
    const selector=page.locator('[aria-label="نطاق الموارد البشرية"]').getByRole('combobox').first();
    try { await expect(selector).toBeVisible(); } catch (err) {
      await page.screenshot({path:test.info().outputPath('hr-diagnostic.png'),animations:'disabled',fullPage:true});
      console.log('QA HR rendered shell:',await page.locator('#app-main').ariaSnapshot());
      throw err;
    }
    await expect(selector).toBeVisible();
    await expect(selector.locator('option')).toHaveCount(1);
    await expect(selector).toHaveValue('gaza');
    const options=await page.request.get('/api/v1/hr/options');
    expect(options.ok()).toBe(true);
    expect(options.headers()['cache-control']).toContain('no-store');
    expect((await options.json()).scopes.every((scope:any)=>scope.stationId==='gaza')).toBe(true);
    expect((await page.request.get('/api/v1/hr/employees?stationId=beirut&departmentId=newsroom')).status()).toBe(403);
    expect((await page.request.get('/api/v1/hr/ledger?stationId=beirut&departmentId=newsroom&userId=usr-3&typeId=ANNUAL&periodFrom=2037-01-01')).status()).toBe(403);
    for (const [name,file,heading] of [['الطلبات','hr-requests','صندوق الطلبات'],['الدوام والتغطية','hr-coverage','التغطية المنشورة والإجازات'],['الأرصدة','hr-balances','سجل الأرصدة']]) {
      await page.getByRole('tab',{name,exact:true}).click();
      await page.locator('#app-main').waitFor();
      await expect(page.getByRole('heading',{name:'الموارد البشرية',exact:true})).toBeVisible();
      // Await the relevant read before capturing the actual rendered panel.
      await expect(page.getByRole('heading',{name:new RegExp(heading)})).toBeVisible();
      await expect(page.getByText('جارٍ تحميل البيانات من الخادم…',{exact:true})).toHaveCount(0);
      await page.screenshot({path:test.info().outputPath(file+'.png'),animations:'disabled',fullPage:true});
    }
    await page.setViewportSize({width:390,height:844});
    await page.getByRole('combobox',{name:'أقسام الموارد البشرية'}).selectOption('coverage');
    await expect(page.getByRole('heading',{name:'التغطية المنشورة والإجازات',exact:true})).toBeVisible();
    await expect(page.getByText('جارٍ تحميل البيانات من الخادم…',{exact:true})).toHaveCount(0);
    await page.screenshot({path:test.info().outputPath('hr-phone.png'),animations:'disabled',fullPage:true});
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
