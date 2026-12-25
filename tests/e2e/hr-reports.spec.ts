import { expect, test, type Page } from '@playwright/test';
import { signIn } from './helpers';
import type { User } from '../../src/types';
import { departmentsOf } from '../../src/shared/departments';

const headers = { 'X-NRCS-Client': 'web' };
const title = 'تقرير موارد بشرية اصطناعي';
const period = { stationId:'gaza', departmentId:'hr-qa-gaza', from:'2036-01-01', to:'2036-01-01' };

test('HR reports stay inside the manager station, distinguish published/forecast, aggregate leave requests and support four viewports', async ({ browser }, info) => {
  test.setTimeout(120_000);
  const admin = await signIn(browser,'admin@akhbar.tv');
  const { page } = admin;
  const others: Awaited<ReturnType<typeof signIn>>[] = [];
  try {
    const { collections } = await (await page.request.get('/api/v1/data')).json();
    const settings = collections.settings[0];
    const users = (email:string) => collections.users.find((row:{d:User})=>row.d.email===email);
    const managerRow = users('producer@akhbar.tv'), memberRow = users('reporter@akhbar.tv'), outsiderRow = users('journalist@akhbar.tv');
    const setup = await page.request.post('/api/v1/data/sync',{headers,data:{ops:[
      {c:'settings',op:'upsert',id:settings.id,baseV:settings.v,d:{...settings.d,
        departments:[...departmentsOf(settings.d),{id:period.departmentId,name:title,stationIds:['gaza'],headUserId:managerRow.id},
          {id:'hr-qa-beirut',name:'قسم خارج نطاق الاختبار',stationIds:['beirut']}] }},
      ...[ [managerRow,'gaza',period.departmentId,['gaza']], [memberRow,'gaza',period.departmentId,null], [outsiderRow,'beirut','hr-qa-beirut',null] ].map(([row,stationId,departmentId,stationScopeIds])=>({
        c:'users',op:'upsert',id:row.id,baseV:row.v,d:{...row.d,stationId,departmentId,stationScopeIds,...(row.id===managerRow.id?{role:'STATION_MANAGER',roleId:'role-station-manager'}:{})}
      })),
    ]}});
    const results = (await setup.json()).results as {ok:boolean;code?:string;message?:string}[];
    expect(results.map(({ok,code,message})=>({ok,code,message}))).toEqual(results.map(()=>({ok:true,code:undefined,message:undefined})));
    const policy = {mode:'flex',workingDays:[0,1,2,3,4],restDays:[5,6],minCoverage:2,delegateUserIds:[]};
    expect((await page.request.put('/api/v1/roster-center/policy',{headers,data:{stationId:period.stationId,departmentId:period.departmentId,policy}})).ok()).toBe(true);
    const shift = (id:string, suffix:string) => ({ id:[period.from,period.departmentId,'MORNING',id,suffix].join(':'), assignmentId:suffix,
      date:period.from,stationId:period.stationId,departmentId:period.departmentId,userId:id,userName:'اختبار',shift:'MORNING',startTime:'06:00',endTime:'10:00',shiftLabel:'وردية تجريبية' });
    expect((await page.request.put('/api/v1/roster-center/draft',{headers,data:{...period,revision:0,entries:[shift(managerRow.id,'hr-pub')]}})).ok()).toBe(true);
    const published=await page.request.post('/api/v1/roster-center/publish',{headers,data:{...period,revision:1}});
    expect(published.ok()).toBe(true);
    expect((await page.request.put('/api/v1/roster-center/draft',{headers,data:{...period,revision:2,entries:[shift(memberRow.id,'hr-forecast')]}})).ok()).toBe(true);
    const loadId='hr-qa-open-task';
    expect((await (await page.request.post('/api/v1/data/sync',{headers,data:{ops:[{
      c:'tasks',op:'upsert',id:loadId,d:{id:loadId,title:'مهمة اصطناعية لأعباء الموارد البشرية',creatorId:'usr-1',assigneeId:managerRow.id,stationId:'gaza',status:'TODO',priority:'NORMAL'},
    }]}})).json()).results[0].ok).toBe(true);

    const staff = await signIn(browser,'reporter@akhbar.tv'); others.push(staff);
    const reason = 'سبب إجازة اصطناعي لا يجوز عرضه في التقرير';
    const leave = await staff.page.request.post('/api/v1/roster-leaves',{headers,data:{from:period.from,to:period.to,type:'PERSONAL',reason}});
    expect(leave.ok()).toBe(true);
    const manager = await signIn(browser,'producer@akhbar.tv',{viewport:{width:1440,height:900},serviceWorkers:'block',
      beforeNavigate:async (page:Page)=>{await page.addInitScript(()=>{localStorage.setItem('nrcs-ui-style','midone');localStorage.setItem('nrcs-theme','light')});}});
    others.push(manager);
    const p = manager.page;
    await p.goto('/reports');
    const entry = p.getByRole('navigation',{name:'أقسام التقارير'}).getByRole('button',{name:'الموارد البشرية',exact:true});
    await expect(entry).toBeVisible(); await entry.click();
    await expect(p.getByRole('heading',{name:'تقارير الموارد البشرية'})).toBeVisible();
    const filter=p.getByRole('region',{name:'نطاق تقرير الموارد البشرية'});
    await expect(filter.getByRole('combobox',{name:'المحطة'}).locator('option')).toHaveCount(1);
    await expect(filter.getByRole('combobox',{name:'المحطة'})).toHaveValue('gaza');
    await filter.getByRole('combobox',{name:'القسم'}).selectOption(period.departmentId);
    await filter.getByLabel('من يوم',{exact:true}).fill(period.from);
    await filter.getByLabel('إلى يوم',{exact:true}).fill(period.to);
    const report=p.getByTestId('hr-report-loaded');
    await expect(report).toContainText(title);
    await expect(p.getByRole('region',{name:'التغطية المنشورة',exact:true})).toBeVisible();
    await expect(p.getByRole('region',{name:'التغطية المتوقعة بعد نشر المسودة',exact:true})).toBeVisible();
    await expect(p.getByText('الحضور الفعلي والانصراف والساعات الإضافية والرواتب:',{exact:false})).toBeVisible();
    await expect(p.getByText(reason,{exact:true})).toHaveCount(0);
    await expect(p.getByText(outsiderRow.d.fullName,{exact:true})).toHaveCount(0);
    await expect(p.getByRole('region',{name:'الأعمال والإنجازات حسب الموظف'})).toContainText(managerRow.d.fullName);
    await expect(p.getByRole('region',{name:'الأعمال والإنجازات حسب الموظف'})).toContainText(memberRow.d.fullName);
    await expect(p.getByText('مهمة اصطناعية لأعباء الموارد البشرية',{exact:true})).toHaveCount(0);
    await expect.poll(async()=>await report.locator('dt').filter({hasText:'ساعات الدوام المخططة'}).locator('..').locator('dd').innerText()).toMatch(/[4٤]/);
    await expect(p.getByRole('region',{name:'الإجازات والموافقات والتعارضات'}).locator('dt').filter({hasText:'طلبات إجازة معلقة'}).locator('..').locator('dd')).toHaveText(/[1١]/);
    // Coverage toggle and period changes must not combine the forecast with published data.
    await p.getByRole('button',{name:'حسب اليوم',exact:true}).click();
    const publishedTable=p.getByRole('region',{name:'التغطية المنشورة',exact:true}).locator('tbody tr').first();
    const forecastTable=p.getByRole('region',{name:'التغطية المتوقعة بعد نشر المسودة',exact:true}).locator('tbody tr').first();
    await expect(publishedTable.locator('td').first()).toHaveText(/[1١]/);
    // A pending leave does not remove a worker from the forecast.
    await expect(forecastTable.locator('td').first()).toHaveText(/[2٢]/);
    for(const width of [320,390,768,1440]){
      await p.setViewportSize({width,height:900});
      expect(await p.locator('#app-main').evaluate(node=>node.scrollWidth-node.clientWidth)).toBeLessThanOrEqual(2);
      await p.locator('.app-scroll').evaluate(node => { node.scrollTop=0; });
      await p.screenshot({path:info.outputPath('hr-report-'+width+'.png')});
    }
    await p.getByRole('button',{name:/^المظهر:/}).click();
    await p.getByRole('menuitemradio',{name:/ليلي/}).click();
    await expect(p.locator('html')).toHaveClass(/dark/);
    await p.setViewportSize({width:390,height:900});
    await p.locator('.app-scroll').evaluate(node=>{node.scrollTop=0});
    expect(await p.locator('#app-main').evaluate(node=>node.scrollWidth-node.clientWidth)).toBeLessThanOrEqual(2);
    await p.screenshot({path:info.outputPath('hr-report-dark-390.png')});
    await p.setViewportSize({width:1440,height:900});
    let requestStarted=false;
    const delayed = (url: URL) => url.pathname === '/api/v1/roster-center' && url.searchParams.get('to') === '2036-01-02';
    await p.route(delayed, async route => {
      requestStarted=true;
      await new Promise<void>(resolve=>setTimeout(resolve,900));
      await route.continue().catch(()=>undefined);
    });
    await filter.getByLabel('إلى يوم',{exact:true}).fill('2036-01-02');
    await expect.poll(()=>requestStarted).toBe(true);
    await filter.getByLabel('إلى يوم',{exact:true}).fill('2036-02-15');
    await expect(report).toHaveCount(0);
    await expect(filter.getByRole('alert')).toBeVisible();
    await p.waitForTimeout(1100);
    await expect(report).toHaveCount(0);
    await p.unroute(delayed);
    await p.getByRole('button',{name:'العودة إلى التقارير'}).click();
    await expect(entry).toBeVisible();
    const denied=await p.request.get('/api/v1/roster-center',{params:{...period,stationId:'beirut',departmentId:'hr-qa-beirut'}});
    expect(denied.status()).toBe(403);
    const outsider = await signIn(browser,'journalist@akhbar.tv'); others.push(outsider);
    await outsider.page.goto('/reports');
    await expect(outsider.page.getByRole('button',{name:'الموارد البشرية',exact:true})).toHaveCount(0);
    expect((await outsider.page.request.get('/api/v1/roster-center',{params:period})).status()).toBe(403);
    expect(manager.errors).toEqual([]);
  } finally { for (const account of others.reverse()) await account.close(); await admin.close(); }
});
