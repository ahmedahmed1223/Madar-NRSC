import { expect, test } from '@playwright/test';
import { signIn, openNav } from './helpers';

const options = { serviceWorkers: 'block' as const, beforeNavigate: async (page: import('@playwright/test').Page) => {
  await page.addInitScript(() => { localStorage.setItem('nrcs-ui-style', 'midone'); localStorage.setItem('nrcs-theme', 'light'); });
}};
test('MDR-003 default docks stay reachable and movable docks clear the workspace chrome', async ({ browser }, info) => {
  const { page, close, errors } = await signIn(browser, 'admin@akhbar.tv', options);
  const ai = page.locator('.aiw-launcher');
  const notes = page.locator('.pinned-notes-dock > button:visible');
  const header = page.locator('.workspace-topbar');
  const bottom = page.locator('.workspace-mobile-nav');
  const box = async (node: typeof ai) => (await node.boundingBox())!;
  const drag = async (node: typeof ai, x: number, y: number) => {
    const r = await box(node); await page.mouse.move(r.x + r.width/2, r.y + r.height/2);
    await page.mouse.down(); await page.mouse.move(x, y, { steps: 8 }); await page.mouse.up();
  };
  try {
    await expect(page.locator('html')).toHaveAttribute('data-ui-style','midone');
    for (const [width,height] of [[320,640],[390,844],[768,1024],[1440,900]]) {
      await page.setViewportSize({width,height});
      await expect(ai).toBeVisible(); await expect(notes).toBeVisible();
      await expect(ai).toBeInViewport({ratio:1}); await expect(notes).toBeInViewport({ratio:1});
      await ai.click({trial:true}); await notes.click({trial:true});
      expect(await header.evaluate(el => el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
      await page.screenshot({path:info.outputPath('default-'+width+'.png')});
      await notes.click(); await expect(page.getByRole('region',{name:'الملاحظات المثبتة'})).toBeVisible();
      await expect(page.getByRole('region',{name:'الملاحظات المثبتة'})).toBeInViewport({ratio:.9});
      await page.keyboard.press('Escape');
      await drag(ai, 24, 5);
      await expect(ai).toHaveClass(/aiw-launcher-positioned/);
      const aa=await box(ai), h=await box(header);
      console.log('MDR-003 AI',width,aa,h);
      expect(aa.y).toBeGreaterThanOrEqual(h.y+h.height-1);
      if (await bottom.isVisible()) expect(aa.y+aa.height).toBeLessThanOrEqual((await box(bottom)).y+1);
      await drag(notes, 24, 5);
      const nn=await box(notes);
      expect(nn.y).toBeGreaterThanOrEqual(h.y+h.height-1);
      if (await bottom.isVisible()) expect(nn.y+nn.height).toBeLessThanOrEqual((await box(bottom)).y+1);
      expect(Math.max(aa.x,nn.x) < Math.min(aa.x+aa.width,nn.x+nn.width) && Math.max(aa.y,nn.y) < Math.min(aa.y+aa.height,nn.y+nn.height)).toBe(false);
      await page.getByRole('button',{name:'إرساء مساعد مدار في الشريط'}).click();
      await notes.click(); await page.getByRole('combobox',{name:'موضع الزر'}).selectOption('auto'); await page.keyboard.press('Escape');
      await expect(page.locator('#workspace-ai-entry .aiw-launcher')).toBeVisible();
      await expect(page.locator('.workspace-topbar .pinned-notes-dock')).toBeVisible();
    }
    expect(errors).toEqual([]);
  } finally { await page.context().close(); }
});
test('MDR-025 wallboard reveals and returns from kiosk without changing live controls', async ({browser}) => {
  const {page,close,errors}=await signIn(browser,'admin@akhbar.tv',options);
  const writes:string[]=[];
  try {
    await page.route('**/api/v1/data/sync',route=>{
      const ops=route.request().postDataJSON().ops ?? [];
      const hit=ops.filter((x:{c:string})=>['onAir','broadcastState'].includes(x.c)); if(hit.length){writes.push(...hit.map((x:{c:string})=>x.c));return route.abort();}
      return route.continue();
    });
    await page.goto('/wallboard'); await expect(page.getByRole('heading',{name:'شاشة غرفة الأخبار'})).toBeVisible();
    await page.keyboard.press('Tab');
    const home=page.getByRole('link',{name:'العودة إلى النظام'}); await expect(home).toBeFocused();
    await page.setViewportSize({width:320,height:640}); await expect(home).toBeVisible();
    await home.click(); await expect(page).toHaveURL('/');
    expect(writes).toEqual([]); expect(errors).toEqual([]);
  } finally {await close();}
});
test('MDR-035 Midone day appearance keeps the broadcast shell dark on all four operational screens', async({browser},info)=>{
 const {page,close,errors}=await signIn(browser,'admin@akhbar.tv',options);
 const writes:string[]=[];
 const luminance=async(selector:string)=>page.locator(selector).first().evaluate(el=>{
   const canvas=document.createElement('canvas');canvas.width=canvas.height=1;const ctx=canvas.getContext('2d')!;ctx.fillStyle=getComputedStyle(el).backgroundColor;ctx.fillRect(0,0,1,1);const [r,g,b,a]=ctx.getImageData(0,0,1,1).data;
   return {color:getComputedStyle(el).backgroundColor,luma:(.2126*r+.7152*g+.0722*b)/255,alpha:a};
 });
 try{
   await page.route('**/api/v1/data/sync',route=>{
     const ops=route.request().postDataJSON().ops??[];
     const hit=ops.filter((x:{c:string})=>['onAir','broadcastState','settings'].includes(x.c));
     if(hit.length){writes.push(...hit.map((x:{c:string})=>x.c));return route.abort();}
     return route.continue();
   });
   await page.addInitScript(() => {
     if (!['/on-air', '/studio-screen', '/monitor-room', '/breaking'].includes(location.pathname)) return;
     const frame = () => {
       const root = document.documentElement;
       if (document.body && !root.classList.contains('dark')) root.dataset.earlyLightFrame = 'true';
       if (!document.querySelector('#app-main[data-layout="broadcast"]')) requestAnimationFrame(frame);
       else root.dataset.broadcastPainted = 'true';
     };
     requestAnimationFrame(frame);
   });
   for(const route of ['/on-air','/studio-screen','/monitor-room','/breaking']){
     await page.goto(route);await expect(page.locator('#app-main')).toHaveAttribute('data-layout','broadcast');
     await expect(page.locator('html')).toHaveAttribute('data-broadcast-painted','true');
     await expect(page.locator('html')).not.toHaveAttribute('data-early-light-frame','true');
     await expect(page.locator('.workspace-loading')).toHaveCount(0);
     await expect(page.locator('html')).toHaveClass(/dark/);
     expect(await page.evaluate(()=>localStorage.getItem('nrcs-theme'))).toBe('light');
     for(const selector of ['.app-shell','.workspace-topbar']){
       const found=await luminance(selector);console.log('MDR-035',route,selector,found);
       expect.soft(found.alpha).toBe(255);expect.soft(found.luma).toBeLessThan(.25);
     }
     for(const width of [320,390,768,1440]){
       await page.setViewportSize({width,height:900});
       expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(2);
       if (route === '/on-air') {
         const show = page.locator('#onair-show');
         await expect(show).toBeVisible();
         expect(await show.evaluate(el => el.clientWidth)).toBeGreaterThanOrEqual(220);
       }
       await page.screenshot({path:info.outputPath(route.slice(1)+'-'+width+'.png')});
     }
   }
   await openNav(page,'الرئيسية');
   await expect(page.locator('html')).not.toHaveClass(/dark/);
   expect(await page.evaluate(()=>localStorage.getItem('nrcs-theme'))).toBe('light');
   await openNav(page,'غرفة المراقبة');
   await expect(page.locator('html')).toHaveClass(/dark/);
   await page.goBack();
   await expect(page.locator('html')).not.toHaveClass(/dark/);
   await page.goForward();
   await expect(page.locator('html')).toHaveClass(/dark/);
   await openNav(page,'الرئيسية');
   await page.getByRole('button',{name:/^المظهر:/}).click();
   await page.getByRole('menuitemradio',{name:/^ليلي/}).click();
   await expect(page.locator('html')).toHaveClass(/dark/);
   await openNav(page,'غرفة المراقبة');await expect(page.locator('html')).toHaveClass(/dark/);
   await openNav(page,'الرئيسية');await expect(page.locator('html')).toHaveClass(/dark/);
   expect(await page.evaluate(()=>localStorage.getItem('nrcs-theme'))).toBe('dark');
   expect(writes).toEqual([]);
   expect(errors).toEqual([]);
 }finally{await page.goto('/');await close();}
});
test('MDR-034 compact offline readiness and real chart empty states stay readable', async({browser},info)=>{
 const {page,close,errors}=await signIn(browser,'admin@akhbar.tv',options);
 try{
   const status=page.locator('.midone-offline-bar [role=status]');await expect(status).toBeVisible();
   for(const width of [320,390,768,1440]){
     await page.setViewportSize({width,height:900});
     const bar=page.locator('.midone-offline-bar');
     await expect(bar.getByRole('button')).toBeVisible();await bar.getByRole('button').click({trial:true});
     expect(await bar.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
     await page.screenshot({path:info.outputPath('dashboard-'+width+'.png')});
   }
   expect(errors).toEqual([]);
 }finally{await close();}
});

test('MDR-036 Midone sidebar uses the urgent and graphics destination label', async({browser})=>{
 const {page,close}=await signIn(browser,'admin@akhbar.tv',options);
 try{
   await openNav(page,'شريط العاجل والجرافيك');
   await expect(page).toHaveURL('/breaking');
   await openNav(page,'استوديو القوالب (OGraf)');
   await expect(page).toHaveURL('/media/graphics-studio');
   await expect(page.getByRole('heading',{name:/استوديو الجرافيك|قوالب الجرافيك/}).first()).toBeVisible();
 }finally{await close();}
});
test('MDR-033 compact Midone ticker folds and restores all actions on phone without touching the live lock', async({browser},info)=>{
 const {page,close}=await signIn(browser,'admin@akhbar.tv',{...options,viewport:{width:390,height:844},beforeNavigate:async page=>{
   await options.beforeNavigate(page);
   await page.route('**/api/v1/data',async route=>{
     const response=await route.fetch(),data=await response.json();
     data.collections.news=[];data.collections.notifications=[];
     const at=new Date().toISOString();
     data.collections.wires=Array.from({length:2},(_,i)=>({c:'wires',id:'mdr-wire-'+i,v:1,p:i,d:{id:'mdr-wire-'+i,sourceId:'mdr',sourceName:'مصدر تجريبي',title:'خبر طويل للتجربة '+i,summary:'',publishedAt:at,fetchedAt:at}}));
     await route.fulfill({response,json:data});
   });
   await page.route('**/api/v1/announcements',route=>route.fulfill({json:{rows:[]}}));
 }});
 try{
   const strip=page.getByRole('region',{name:'شريط المتابعة'});
   await expect(strip.locator('.follow-control')).toHaveCount(6);
   for (const [width, height] of [[320, 460], [390, 844], [520, 390], [639, 844], [768, 390]]) {
     await page.setViewportSize({ width, height });
     const geometry = await strip.evaluate(el => {
       const actions = Array.from(el.querySelectorAll('.follow-control, .follow-story')).map(node => node.getBoundingClientRect());
       return { width: Math.min(...actions.map(item => item.width)), height: Math.min(...actions.map(item => item.height)),
         overflow: el.scrollWidth - el.clientWidth, total: el.getBoundingClientRect().height };
     });
     expect(geometry.width).toBeGreaterThanOrEqual(44);
     expect(geometry.height).toBeGreaterThanOrEqual(44);
     expect(geometry.overflow).toBeLessThanOrEqual(1);
     expect(geometry.total).toBeLessThanOrEqual(width < 520 ? 90 : 46);
   }
   await page.setViewportSize({ width:390, height:844 });
   await strip.getByRole('button',{name:'طي شريط المتابعة'}).click();
   await expect(strip).toHaveCount(0);
   await page.getByRole('button',{name:/^الحساب /}).click();
   await page.getByRole('button',{name:'إظهار شريط المتابعة'}).click();
   await expect(strip.locator('.follow-control')).toHaveCount(6);
   await expect(strip).toBeVisible();
   await page.screenshot({path:info.outputPath('midone-follow-ticker-390.png')});
 }finally{await close();}
});

for(const style of ['modern','classic'] as const) test('MDR-035 preserves the '+style+' light preference in broadcast', async({browser})=>{
 const {page,close}=await signIn(browser,'admin@akhbar.tv',{serviceWorkers:'block',beforeNavigate:async page=>{
   await page.addInitScript(value=>{localStorage.setItem('nrcs-ui-style',value);localStorage.setItem('nrcs-theme','light');},style);
 }});
 try{
   await page.goto('/on-air');
   await expect(page.getByRole('heading',{name:'وضع الهواء',exact:true})).toBeVisible();
   await expect(page.locator('html')).toHaveAttribute('data-ui-style',style);
   await expect(page.locator('html')).not.toHaveClass(/dark/);
   expect(await page.evaluate(()=>localStorage.getItem('nrcs-theme'))).toBe('light');
 }finally{await page.goto('/');await close();}
});
test('MDR-034 empty dashboard distribution retains meaningful compact empty state',async({browser})=>{
 const {page,close}=await signIn(browser,'admin@akhbar.tv',{...options,beforeNavigate:async page=>{
   await options.beforeNavigate(page);
   await page.route('**/api/v1/data',async route=>{
     const response=await route.fetch(),data=await response.json();data.collections.news=[];
     await route.fulfill({response,json:data});
   });
 }});
 try{
   const note=page.getByRole('status').filter({hasText:'لا توجد أخبار متاحة لعرض المؤشرات ضمن نطاقك.'});
   await expect(note).toBeVisible();
   await expect(page.locator('.midone-dashboard-work-context figure[data-analytic-chart]')).toHaveCount(0);
   for(const width of [320,390,768,1440]){
     await page.setViewportSize({width,height:900});
     expect(await note.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
     expect((await note.boundingBox())!.height).toBeLessThanOrEqual(80);
   }
 }finally{await close();}
});

test('MDR-035 fixed monitoring title is readable on the forced dark broadcast header',async({browser},info)=>{
 const {page,close}=await signIn(browser,'admin@akhbar.tv',options);
 try{
   await page.goto('/monitor-room');
   const title=page.getByRole('heading',{name:'غرفة المراقبة',exact:true});
   await expect(title).toBeVisible();
   await expect(title).toHaveCSS('color','rgb(255, 255, 255)',{timeout:2500});
   await page.setViewportSize({width:768,height:900});
   await page.screenshot({path:info.outputPath('monitor-title-768.png')});
   await page.setViewportSize({width:1440,height:900});
   await page.screenshot({path:info.outputPath('monitor-title-1440.png')});
 }finally{await page.goto('/');await close();}
});
test('MDR-003 authored notes corner cannot cover the already positioned assistant',async({browser})=>{
 const {page,close}=await signIn(browser,'admin@akhbar.tv',{...options,viewport:{width:390,height:844}});
 const ai=page.locator('.aiw-launcher'),notes=page.locator('.pinned-notes-dock > button:visible');
 try{
   const r=(await ai.boundingBox())!;
   await page.mouse.move(r.x+r.width/2,r.y+r.height/2);await page.mouse.down();await page.mouse.move(24,5,{steps:8});await page.mouse.up();
   await expect(ai).toHaveClass(/aiw-launcher-positioned/);
   await notes.click();
   await page.getByRole('combobox',{name:'موضع الزر'}).selectOption('topEnd');
   await page.keyboard.press('Escape');
   const a=(await ai.boundingBox())!,n=(await notes.boundingBox())!;
   expect(Math.max(a.x,n.x)<Math.min(a.x+a.width,n.x+n.width)&&Math.max(a.y,n.y)<Math.min(a.y+a.height,n.y+n.height)).toBe(false);
   await notes.click({trial:true});await ai.click({trial:true});
 }finally{await page.context().close();}
});
