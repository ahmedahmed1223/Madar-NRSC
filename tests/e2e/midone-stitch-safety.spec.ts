import { expect,test,type Page } from '@playwright/test';
import {signIn} from './helpers';
import {stationsOf} from '../../src/shared/stations';
const beforeNavigate=async (page:Page)=>{ await page.addInitScript(()=>{localStorage.setItem('nrcs-ui-style','midone');localStorage.setItem('nrcs-theme','light');}); };
test('Midone fixed broadcast header title remains legible',async({browser},info)=>{
 const a=await signIn(browser,'admin@akhbar.tv',{serviceWorkers:'block',beforeNavigate});
 try{
  await a.page.goto('/on-air');
  const header=a.page.locator('.midone-studio-controls').first();
  const title=header.getByRole('heading',{name:'وضع الهواء',exact:true});
  await expect(title).toBeVisible();
  for(const width of [1440,390,320]){
   await a.page.setViewportSize({width,height:900});
   const contrast=await title.evaluate(el=>{
    const canvas=document.createElement('canvas');canvas.width=canvas.height=1;const ctx=canvas.getContext('2d')!;
    const lum=(c:string)=>{ctx.clearRect(0,0,1,1);ctx.fillStyle=c;ctx.fillRect(0,0,1,1);const [r,g,b]=ctx.getImageData(0,0,1,1).data;return [r,g,b].map(x=>x/255).map(x=>x<=.04045?x/12.92:((x+.055)/1.055)**2.4).reduce((sum,x,i)=>sum+x*[.2126,.7152,.0722][i],0)};
    const fg=getComputedStyle(el).color,bg=getComputedStyle(el.closest('.midone-studio-controls')!).backgroundColor; const a=lum(fg),b=lum(bg);
    return {fg,bg,ratio:(Math.max(a,b)+.05)/(Math.min(a,b)+.05)};
   }); console.log('ON-AIR CONTRAST',width,contrast);
   await a.page.screenshot({path:info.outputPath('on-air-'+width+'.png'),animations:'disabled'});
   expect(contrast.ratio).toBeGreaterThanOrEqual(4.5);
  }
 }finally{await a.page.context().close();}
});
test('unknown episode duration gap must not be presented as exact spare time',async({browser})=>{
 const a=await signIn(browser,'admin@akhbar.tv',{serviceWorkers:'block',beforeNavigate});
 try{await a.page.goto('/episodes/ep-102?stage=script'); const region=a.page.getByRole('region',{name:'ميزانية زمن الحلقة'}); await expect(region).toBeVisible(); console.log('EMPTY EPISODE TIME',await region.innerText()); await expect(region.getByText('الفرق غير محسوم',{exact:true})).toBeVisible(); await a.page.goto('/episodes/ep-101?stage=script'); await expect(region.getByText(/مطابق للمدة/)).toBeVisible(); await expect(region.getByText('+00:00',{exact:true})).toBeVisible();}finally{await a.page.context().close();}
});
test('sample graphics clearly marked illustrative rather than approved or live',async({browser})=>{
 const a=await signIn(browser,'admin@akhbar.tv',{serviceWorkers:'block',beforeNavigate});
 try{
 await a.page.goto('/media/graphics-studio');
 const samples=a.page.getByRole('button',{name:'تجربة نماذج الشارات محليًا'});
 await expect(samples).toHaveAttribute('aria-expanded','false'); await samples.click();
 const stage=a.page.getByRole('region',{name:'معاينة شاشة البث الآمنة 16:9'});await expect(stage).toBeVisible();const writes:string[]=[]; a.page.on('request',r=>{if(/\/graphics-studio\//.test(r.url()) && ['POST','PUT','PATCH','DELETE'].includes(r.method())) writes.push(r.url());}); await stage.getByRole('button',{name:/بطاقة إحصائية/}).click(); await stage.getByLabel('السطر الرئيسي',{exact:true}).fill('قيمة تدريبية'); await expect(stage.getByText('قيمة تدريبية',{exact:true})).toBeVisible(); expect(writes).toEqual([]);console.log('SAMPLE TEXT',await stage.innerText());await expect(stage.getByText('مثال توضيحي — لا يمثل بيانات حقيقية',{exact:true})).toBeVisible();
 }finally{await a.page.context().close();}
});
test('station card counts are scoped to locally loaded open cards, not an HR workload total',async({browser})=>{
 const a=await signIn(browser,'admin@akhbar.tv',{serviceWorkers:'block',beforeNavigate});
 try{
 const response=await a.page.request.get('/api/v1/data');
 const {collections}=await response.json();
 const stations=stationsOf(collections.settings[0].d);
 expect(stations.length).toBeGreaterThanOrEqual(2);
 const ops=[0,0,1].map((si,i)=>({c:'productionCards',op:'upsert',id:'stitch-scope-card-'+i,d:{id:'stitch-scope-card-'+i,title:'تكليف تجربة '+i,kind:'REPORT',priority:'NORMAL',status:'OPEN',ownerStationId:stations[si].id,steps:[{id:'step-'+i,type:'gather',status:'TODO',complexity:1,stationId:stations[si].id}],log:[]}}));
 const saved=await a.page.request.post('/api/v1/data/sync',{headers:{'X-NRCS-Client':'web'},data:{ops}});
 expect((await saved.json()).results).toMatchObject([{ok:true},{ok:true},{ok:true}]);
 await a.page.goto('/cards');
 const group=a.page.getByRole('region',{name:'أعباء المحطات'});
 await expect(group.getByText(/ليست إجمالي الأعباء/)).toBeVisible();
 const cards=group.locator('article');await expect(cards).toHaveCount(2);
 await expect(cards.first()).toContainText(stations[0].name);await expect(cards.first()).toContainText('2 مفتوحة');
 await expect(cards.nth(1)).toContainText('1 مفتوحة');
 for(const width of [320,390,768,1440]){await a.page.setViewportSize({width,height:900});expect(await group.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(2);}
 }finally{await a.page.context().close();}
});
