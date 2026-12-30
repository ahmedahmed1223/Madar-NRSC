import { expect, test } from '@playwright/test';
import { departmentsOf } from '../../src/shared/departments';
import { signIn } from './helpers';

test('availability adapts to RTL, transient failure, automatic refresh and opens one unsaved assignment for the chosen employee',async({browser})=>{
  const session=await signIn(browser,'admin@akhbar.tv',{serviceWorkers:'block',viewport:{width:1440,height:900}});
  try{
    const page=session.page;
    const {collections}=await (await page.request.get('/api/v1/data')).json();
    const [settings]=collections.settings;
    const person=collections.users.find((row:{d:{email:string}})=>row.d.email==='journalist@akhbar.tv');
    const team={id:'available-team',name:'قسم الاختبار',stationIds:['gaza']};
    const result=await page.request.post('/api/v1/data/sync',{headers:{'X-NRCS-Client':'web'},data:{ops:[
      {c:'settings',id:settings.id,op:'upsert',baseV:settings.v,d:{...settings.d,departments:[...departmentsOf(settings.d),team]}},
      {c:'users',id:person.id,op:'upsert',baseV:person.v,d:{...person.d,stationId:'gaza',departmentId:team.id}},
    ]}});
    expect((await result.json()).results.every((entry:{ok:boolean})=>entry.ok)).toBe(true);
    await page.clock.install();
    await page.goto('/reports/availability');
    const report=page.getByRole('region',{name:'توفر الموظفين'});
    const staff=report.getByRole('heading',{name:person.d.fullName,exact:true});
    await expect(staff).toBeVisible();
    await expect(report).toHaveAttribute('dir','rtl');
    const search=report.getByRole('searchbox',{name:'اسم الموظف'});
    await search.fill('حساب غير موجود');
    await expect(report.getByText(/لا يوجد موظفون/)).toBeVisible();
    await search.fill(person.d.fullName);
    await expect(staff).toBeVisible();
    const filters=report.getByRole('button',{name:/^الفلاتر/});
    await expect(filters).toHaveAttribute('aria-expanded','false');
    await filters.click();
    await report.getByRole('combobox',{name:'القسم'}).selectOption(team.id);
    await filters.click();
    await expect(report.getByText(team.name,{exact:true}).filter({visible:true})).toBeVisible();
    await expect(staff).toBeVisible();
    for(const width of [1440,768,390,320]){
      await page.setViewportSize({width,height:850});
      await expect(staff).toBeVisible();
      expect(await page.locator('#app-main').evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(2);
    }
    await page.route('**/api/v1/reports/availability?page=*',route=>route.abort(),{times:1});
    await report.getByRole('button',{name:'تحديث',exact:true}).click();
    await expect(report.getByRole('alert')).toContainText('قديمة');
    await expect(staff).toBeVisible();
    const refresh=page.waitForResponse(r=>r.url().includes('/reports/availability?page=')&&r.ok());
    await page.clock.fastForward(61000);
    await refresh;
    await expect(report.getByRole('alert')).toHaveCount(0);
    await page.setViewportSize({width:1440,height:900});
    await expect(report.getByRole('button',{name:'مراسلة '+person.d.fullName})).toBeVisible();
    await report.getByRole('button',{name:'إسناد مهمة إلى '+person.d.fullName}).click();
    await expect(page.getByRole('combobox',{name:'المسؤول المكلّف',exact:true})).toHaveValue(person.id);
    await expect(page.getByText('يمكنك الإسناد خارج المناوبة.',{exact:false})).toBeVisible();
    expect(session.errors).toEqual([]);
  } finally{await session.close();}
});

test('an ordinary reporter cannot access availability or picker status',async({browser})=>{
  const session=await signIn(browser,'journalist@akhbar.tv',{serviceWorkers:'block'});
  try{
    const p=session.page;
    await p.goto('/reports/availability');
    await expect(p.getByRole('region',{name:'توفر الموظفين'})).toHaveCount(0);
    const path='/api/v1/reports/availability';
    expect((await (await p.request.get(path+'?check=1')).json()).data.available).toBe(false);
    expect((await p.request.get(path)).status()).toBe(403);
    expect((await p.request.get(path+'?picker=1')).status()).toBe(403);
  }finally{await session.close();}
});
