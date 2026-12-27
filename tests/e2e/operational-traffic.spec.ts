import { expect, test } from '@playwright/test';
import { signIn, openNav } from './helpers';
import { roles, sizeSweep, setupScreen, createOperationalRoles } from './operationalActors';

test.beforeAll(async ({browser}) => createOperationalRoles(browser, true));

for (const [name, login, role] of roles) {
  const email = login + '@akhbar.tv';
  const options = { serviceWorkers: 'block' as const, beforeNavigate: setupScreen, locale:'en-US' };

  test(name+' · 17 ticker actions stay readable and reachable',async({browser},info)=>{
    const {page,close}=await signIn(browser,email,options);
    try{
      const strip=page.getByRole('region',{name:'شريط المتابعة'});
      await expect(strip.locator('.follow-control')).toHaveCount(6);
      await sizeSweep(page,'17',async width=>{
        const dim=await strip.evaluate(el=>{
          const sizes=Array.from(el.querySelectorAll('button')).map(btn=>btn.getBoundingClientRect());
          return [Math.min(...sizes.map(x=>x.width)), Math.min(...sizes.map(x=>x.height)), el.getBoundingClientRect().height,el.scrollWidth-el.clientWidth];
        });
        console.log(name,'ticker',width,dim);
        expect(dim[0]).toBeGreaterThanOrEqual(width<1024?44:36);
        expect(dim[1]).toBeGreaterThanOrEqual(width<1024?44:36);
        expect(dim[2]).toBeLessThanOrEqual(width<520?90:46);
        expect(dim[3]).toBeLessThanOrEqual(1);
        if (role==='JOURNALIST')await page.screenshot({path:info.outputPath('ticker-'+width+'.png')});
        await strip.getByRole('button',{name:'طي شريط المتابعة'}).click();
        await expect(strip).toHaveCount(0);
        const restore=page.getByRole('button',{name:'إظهار شريط المتابعة'}).first();
        if(!await restore.isVisible())await page.getByRole('button',{name:/^الحساب /}).click();
        await restore.click();
        await expect(strip).toBeVisible();
      });
    }finally{await close();}
  });
  test(name+' · 16 rapid navigation preserves pending edits and recovers presence', async({browser})=>{
    test.setTimeout(120000);
    const heart='/api/v1/chat/presence/heartbeat';
    const title='تجربة استمرارية الحفظ '+name+' '+Date.now();
    const pending = new Set<string>();
    const network = { heartbeat:0, replies:0, aborted:0, saves:0, reads:0, repeatedHeartbeat:0 };
    let releasePulse!:()=>void;
    const gate=new Promise<void>(resolve=>{releasePulse=resolve;});
    const {page,errors}=await signIn(browser,email,{...options,beforeNavigate:async page=>{
      await setupScreen(page);
      await page.clock.install();
      page.on('request',req=>{
        const path=new URL(req.url()).pathname;
        if(path===heart){
          if(pending.has(heart))network.repeatedHeartbeat++;
          pending.add(heart);network.heartbeat++;
        }
        if(req.method()==='GET' && path.startsWith('/api/')) network.reads++;
        if(path==='/api/v1/data/sync'&&req.method()==='POST'&&req.postData()?.includes(title))network.saves++;
      });
      page.on('requestfailed',req=>{if(new URL(req.url()).pathname===heart){pending.delete(heart);network.aborted++;}});
      page.on('response',res=>{if(new URL(res.url()).pathname===heart){pending.delete(heart);if(res.status()===204)network.replies++;}});
      await page.route('**'+heart,async route=>{
        if(network.heartbeat!==1)return route.continue();
        await gate;
        try {await route.fulfill({ status: 204 });}catch{ /* aborted by timeout */ }
      });
    }});
    try {
      await expect.poll(()=>network.heartbeat).toBe(1);
      await page.clock.fastForward(15000);
      await expect.poll(()=>network.aborted).toBe(1);
      releasePulse();
      await page.clock.fastForward(46000);
      await expect.poll(()=>network.replies).toBeGreaterThan(0);
      const records=async()=> (await (await page.request.get('/api/v1/data')).json()).collections.personalNotes as {d:{title:string}}[];
      let n=0;
      await sizeSweep(page,'16',async width=>{
        await openNav(page,'ملاحظاتي');
        await page.locator('#app-main').getByRole('button',{name:'ملاحظة جديدة',exact:true}).first().click();
        await page.getByPlaceholder('عنوان الملاحظة').fill(title+' '+width);
        await page.getByLabel('نص الملاحظة',{exact:true}).fill('تعديل في بداية جولة التصفح');
        await page.getByRole('button',{name:'حفظ الملاحظة',exact:true}).click();
        for(const next of ['الرئيسية','المحددات','الرئيسية']) await openNav(page,next);
        n++;
        await expect.poll(async()=>(await records()).filter(r=>r.d.title.startsWith(title)).length).toBe(n);
        await expect(page.locator('#app-main')).toBeVisible();
      });
      expect(network.repeatedHeartbeat).toBe(0);
      expect(network.saves).toBe(4);
      console.log('MDR-015',name,network);
      expect(errors).toEqual([]);
    }finally{releasePulse();await page.context().close();}
  });
}
