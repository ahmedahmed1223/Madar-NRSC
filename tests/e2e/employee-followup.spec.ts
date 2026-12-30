import { expect, test, type Page } from '@playwright/test';
import { departmentsOf } from '../../src/shared/departments';
import { signIn } from './helpers';

function nextSnapshot(page:Page, criteria:Record<string,string>) {
  return page.waitForResponse(response=>{
    const url=new URL(response.url());
    return url.pathname==='/api/v1/reports/availability'&&response.ok()&&
      Object.entries(criteria).every(([key,value])=>url.searchParams.get(key)===value);
  });
}

test('team drill-down returns to the same filtered employee and shows unknown coverage without a published roster',async({browser},info)=>{
  const account=await signIn(browser,'admin@akhbar.tv',{serviceWorkers:'block',viewport:{width:1600,height:960}});
  const {page}=account;
  try{
    const {collections}=await (await page.request.get('/api/v1/data')).json();
    const [settings]=collections.settings;
    const person=collections.users.find((row:{d:{email:string}})=>row.d.email==='journalist@akhbar.tv');
    const team={id:'followup-team',name:'قسم متابعة المحررين',stationIds:['gaza']};
    const jobTitle='محرر تقارير تجريبي';
    const save=await page.request.post('/api/v1/data/sync',{headers:{'X-NRCS-Client':'web'},data:{ops:[
      {c:'settings',id:settings.id,op:'upsert',baseV:settings.v,d:{...settings.d,departments:[...departmentsOf(settings.d),team]}},
      {c:'users',id:person.id,op:'upsert',baseV:person.v,d:{...person.d,stationId:'gaza',departmentId:team.id,jobTitle}},
    ]}});
    expect((await save.json()).results.every((r:{ok:boolean})=>r.ok)).toBe(true);
    await page.goto('/reports/availability');
    const report=page.getByRole('region',{name:'توفر الموظفين'});
    await expect(report.getByRole('heading',{name:'متابعة الموظفين'})).toBeVisible();
    const open=report.getByRole('button',{name:'تفاصيل '+person.d.fullName,exact:true});
    await expect(open).toBeVisible();
    const search=report.getByRole('searchbox',{name:'اسم الموظف'});
    const filtered=nextSnapshot(page,{search:jobTitle});
    await search.fill(jobTitle);
    await filtered;
    await expect(report.getByRole('article')).toHaveCount(1);
    const stats=report.getByRole('group',{name:'تصفية الفريق'});
    const quick=nextSnapshot(page,{quick:'current'});
    await stats.getByRole('button',{name:/في المناوبة/}).click();
    await quick;
    await expect(report.getByText(/لا يوجد موظفون/)).toBeVisible();
    await stats.getByRole('button',{name:/الفريق/}).click();
    await expect(open).toBeVisible();
    const sort=report.getByRole('combobox',{name:'ترتيب القائمة'});
    const sorted=nextSnapshot(page,{sort:'recent'});
    await sort.selectOption('recent');
    await sorted;
    for(const width of [1600,768,390,320]){
      await page.setViewportSize({width,height:width===1600?960:844});
      await open.focus();
      const work=nextSnapshot(page,{employee:person.id,section:'work'});
      await open.press('Enter');
      await work;
      const detail=page.getByRole(width===1600?'complementary':'dialog',{name:'تفاصيل '+person.d.fullName});
      await expect(detail).toBeVisible();
      if(width===1600||width===390){
        await page.screenshot({path:info.outputPath('person-'+width+'.png'),animations:'disabled'});
        for(const [section,label] of [['achievements','الإنجازات'],['timeline','سجل النشاط']]){
          const loaded=nextSnapshot(page,{employee:person.id,section});
          const tab=detail.getByRole('button',{name:label,exact:true});
          await tab.click();
          await loaded;
          await expect(tab).toHaveAttribute('aria-pressed','true');
        }
        const period=nextSnapshot(page,{employee:person.id,section:'timeline',days:'30'});
        await detail.getByRole('combobox',{name:'فترة التفاصيل'}).selectOption('30');
        await period;
      }
      expect(await detail.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(2);
      if(width===390)await detail.getByRole('button',{name:'إغلاق التفاصيل'}).click();
      else await page.keyboard.press('Escape');
      await expect(detail).toBeHidden();
      await expect(open).toBeFocused();
      await expect(search).toHaveValue(jobTitle);
      await expect(sort).toHaveValue('recent');
      expect(await page.locator('#app-main').evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(2);
    }
    await report.getByRole('button',{name:'تغطية المناوبات'}).click();
    const site=report.getByRole('combobox',{name:'المحطة',exact:true});
    const teamBox=report.getByRole('combobox',{name:'القسم',exact:true});
    await site.selectOption('gaza');
    const coverage=nextSnapshot(page,{coverage:'1',station:'gaza',department:team.id});
    await teamBox.selectOption(team.id);
    const {data}=await (await coverage).json();
    expect(data.rows.length).toBeGreaterThan(0);
    await expect(report.getByText('غير محسوم',{exact:true})).toHaveCount(data.rows.length);
    await expect(report.getByText(/نقص في التغطية/)).toHaveCount(0);
    await expect(report.getByText('بدلاء محتملون للتواصل')).toHaveCount(0);
    await expect(report.getByLabel('تاريخ التغطية')).toHaveValue(data.date);
    await page.screenshot({path:info.outputPath('coverage-320.png'),animations:'disabled'});
    expect(await page.locator('#app-main').evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(2);
    await report.getByRole('button',{name:'الفريق الآن'}).click();
    await expect(open).toBeVisible();
    await expect(search).toHaveValue(jobTitle);

    // A manager's scope can be narrowed while an employee file is open.
    await open.click();
    const sheet=page.getByRole('dialog',{name:'تفاصيل '+person.d.fullName});
    await expect(sheet.getByRole('button',{name:'الأعمال الجارية'})).toBeVisible();
    await page.route('**/api/v1/reports/availability?*',route=>{
      const query=new URL(route.request().url()).searchParams;
      return query.has('check')?route.continue():route.fulfill({status:403,json:{error:'انتهى التفويض'}});
    });
    await sheet.getByRole('button',{name:'الإنجازات',exact:true}).click();
    await expect(sheet).toBeHidden();
    await expect(report.getByRole('alert')).toContainText('خارج نطاق');
    await expect(report.getByRole('article')).toHaveCount(0);
    await expect(report.getByText(person.d.fullName,{exact:true})).toHaveCount(0);
    expect(account.errors).toEqual([]);
  }finally{await account.close();}
});
