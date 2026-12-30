import { expect,test } from '@playwright/test';
import { signIn } from './helpers';
import { expectTextContrast } from './theme-contrast';
import { departmentsOf } from '../../src/shared/departments';

for(const mode of ['light','dark'])test('employee reports keep the primary action readable in '+mode,async({browser},info)=>{
  const session=await signIn(browser,'admin@akhbar.tv',{serviceWorkers:'block',beforeNavigate:async p=>{
    await p.addInitScript(theme=>{
      localStorage.setItem('nrcs-theme',theme);
      localStorage.setItem('nrcs-ui-style','modern');
    },mode);
  }});
  const page=session.page;
  let reporter:Awaited<ReturnType<typeof signIn>>|undefined;
  try{
    const {collections}=await (await page.request.get('/api/v1/data')).json();
    const [settings]=collections.settings;
    type Person={id:string;v:number;d:{role:string;email:string;fullName:string}};
    const people=(collections.users as Person[]).filter(r=>!['SUPER_ADMIN','ADMIN'].includes(r.d.role))
      .sort((a,b)=>Number(b.d.email==='journalist@akhbar.tv')-Number(a.d.email==='journalist@akhbar.tv')).slice(0,5);
    const team={id:'status-team',name:'غرفة الأخبار',stationIds:['gaza']};
    if(!departmentsOf(settings.d).some(d=>d.id===team.id)){
      const result=await page.request.post('/api/v1/data/sync',{headers:{'X-NRCS-Client':'web'},data:{ops:[
        {c:'settings',id:settings.id,op:'upsert',baseV:settings.v,d:{...settings.d,departments:[...departmentsOf(settings.d),team]}},
        ...people.map(p=>({c:'users',id:p.id,op:'upsert',baseV:p.v,d:{...p.d,stationId:'gaza',departmentId:team.id}})),
      ]}});
      expect((await result.json()).results.every((entry:{ok:boolean})=>entry.ok)).toBe(true);
    }
    reporter=await signIn(browser,'journalist@akhbar.tv',{serviceWorkers:'block'});
    for(const route of ['availability','user-usage']){
      await page.goto('/reports/'+route);
      const report=route==='availability'?page.getByRole('region',{name:'توفر الموظفين'}):page.locator('[data-midone-workspace="user-usage-report"]');
      await expect(route==='availability'?report.getByRole('article').first():page.getByTestId('user-usage-report-loaded')).toBeVisible();
      for(const width of [1366,390]){
        await page.setViewportSize({width,height:width>1000?768:844});
        await page.evaluate(()=>document.fonts.ready);
        await page.screenshot({path:info.outputPath(route+'-'+mode+'-'+width+'.png'),animations:'disabled'});
        expect(await page.locator('#app-main').evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(2);
        await expectTextContrast(report.getByRole('heading').first());
        await expectTextContrast(report.getByRole('button',{name:'الفلاتر',exact:true}));
        if(route==='availability'){
          await expectTextContrast(report.getByRole('searchbox'),'::placeholder');
          const row=report.getByRole('article').filter({hasText:people[0].d.fullName});
          const recent=row.getByText('نشط الآن',{exact:true});
          await expect(recent).toBeVisible();
          await expectTextContrast(recent);
        }
        const first=route==='availability'?report.getByRole('article').first().getByRole('heading'):page.getByTestId('user-usage-report-loaded').getByRole('heading').first();
        const end=await first.evaluate(el=>el.getBoundingClientRect().bottom);
        expect(end,'The first person or report title should be visible without scrolling').toBeLessThan(width>1000?768:790);
      }
    }
    await page.setViewportSize({width:320,height:710});
    const navigation=page.getByRole('navigation',{name:'أقسام التقارير'});
    const expand=navigation.getByRole('button',{name:'عرض كل أقسام التقارير'});
    await expand.click();
    const input=navigation.getByRole('searchbox',{name:'بحث في التقارير'});
    await expect(input).toBeFocused();
    await input.fill('حالة غير موجودة');
    await expect(navigation.getByText('لا يوجد تقرير مطابق.')).toBeVisible();
    await input.press('Escape');
    await expect(expand).toBeFocused();
    await expand.click();
    await input.fill('الموظفين');
    await navigation.getByRole('button',{name:'توفر الموظفين'}).click();
    await expect(page).toHaveURL(/\/reports\/availability$/);
    await expect(page.getByRole('article').first()).toBeVisible();
    await expect(input).toBeHidden();
    expect(await page.locator('#app-main').evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(2);
    expect(session.errors).toEqual([]);
  }finally{await reporter?.close();await session.close();}
});
