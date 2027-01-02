import {expect,test} from '@playwright/test';
import {signIn} from './helpers';

test('interventions and upcoming deadlines use the authorized page and clear on scope denial',async({browser})=>{
  const {page,close}=await signIn(browser,'admin@akhbar.tv',{serviceWorkers:'block',viewport:{width:320,height:610}});
  try{
    let deny=false,reads=0;
    await page.route('**/api/v1/production-center**',async route=>{
      reads++;
      if(deny)return route.fulfill({status:403,json:{error:'تغير النطاق'}});
      const response=await route.fetch();
      const source=await response.json();
      const after=(minutes:number)=>new Date(Date.now()+minutes*60000).toISOString();
      await route.fulfill({response,json:{...source,complete:false,nextCursor:'synthetic',items:[
        {ref:{kind:'tasks',id:'block'},title:'تدقيق النص',path:'/tasks/block',stage:'blocked',status:'BLOCKED',
          owner:{id:'actor',name:'محرر تجريبي'},insight:{blocked:true,blockerOwner:{id:'contact',name:'منسق تجريبي'}}},
        {ref:{kind:'bulletins',id:'plan'},title:'نشرة خاصة',path:'/bulletins/plan',stage:'active',status:'PLANNING',plannedAt:after(90)},
        {ref:{kind:'episodes',id:'show'},title:'حلقة اليوم',path:'/episodes/show',stage:'active',status:'EDITING',plannedAt:after(30),checks:{text:2}},
      ]}});
    });
    await page.goto('/production-center');
    const center=page.getByRole('region',{name:'مركز الإنتاج',exact:true});
    const button=(name:string)=>center.getByRole('button',{name,exact:true});
    await expect(button('ما يحتاج إلى تدخل')).toHaveAttribute('aria-pressed','true');
    await expect(center.getByText(/نتائج جزئية/)).toBeVisible();
    await expect(center.getByText('المهمة متعطلة',{exact:true})).toBeVisible();
    await button('تفاصيل تدقيق النص').click();
    const side=center.getByRole('complementary',{name:'متابعة تدقيق النص'});
    await expect(side).toContainText('منسق تجريبي');
    await expect(side.getByRole('link',{name:'فتح المهمة'})).toHaveAttribute('href','/tasks/block');
    await expect(center).toContainText('محرر تجريبي');
    for(const width of [320,390,768,1366]){
      await page.setViewportSize({width,height:768});
      expect(await center.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
    }
    await button('الساعتان القادمتان').click();
    const schedule=center.getByRole('list',{name:'الساعتان القادمتان'});
    await expect(schedule.getByRole('link')).toHaveText(['حلقة اليوم','نشرة خاصة']);
    await button('تفاصيل نشرة خاصة').click();
    await expect(center.getByRole('link',{name:'فحص جاهزية النشرة'})).toHaveAttribute('href','/bulletins/plan#bulletin-readiness');
    await expect(center).not.toContainText('فيديو');
    expect(reads).toBe(1);
    deny=true;
    await button('تحديث').click();
    await expect(center.getByRole('alert')).toBeVisible();
    await expect(center).not.toContainText('نشرة خاصة');
    await expect(center).not.toContainText('محرر تجريبي');
  }finally{await close();}
});
