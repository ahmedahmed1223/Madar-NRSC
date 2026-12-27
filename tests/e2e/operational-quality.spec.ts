import { expect, test } from '@playwright/test';
import { signIn, openNav } from './helpers';
import { roles, sizeSweep, setupScreen, createOperationalRoles } from './operationalActors';

test.beforeAll(async ({browser}) => createOperationalRoles(browser));

for (const [name, login, role] of roles) {
  const email = login + '@akhbar.tv';
  const options = { serviceWorkers: 'block' as const, beforeNavigate: setupScreen, locale:'en-US' };

  test(name + ' · 03 reversed range, 04 day-first native dates', async ({ browser }, info) => {
    const { page, close, errors } = await signIn(browser,email,options);
    try {
      await page.goto('/work-focus');
      await expect(page.getByRole('heading',{ name: 'المحددات',exact:true })).toBeVisible();
      const create = page.getByRole('button',{name:'محدد جديد',exact:true});
      if (role !== 'JOURNALIST') {
        await create.click({timeout:10000});
        await page.getByLabel('عنوان المحدد',{exact:true}).fill('نطاق متعارض');
        await page.getByLabel('تاريخ البدء',{exact:true}).fill('2026-12-14');
      }
      await sizeSweep(page,'03',async width => {
        if (role === 'JOURNALIST') { await expect(create).toHaveCount(0); return; }
        const end = page.getByLabel('تاريخ الانتهاء',{exact:true});
        await end.fill('2026-12-13');
        await expect(end).toHaveAttribute('aria-invalid','true');
        await page.getByRole('button',{name:'حفظ المحدد',exact:true}).click();
        await expect(page.getByRole('alert').filter({hasText:'تاريخ الانتهاء في يوم البدء أو بعده'})).toBeVisible();
        expect(await end.evaluate((el: HTMLInputElement) => el.validationMessage)).toBe('');
        if (role === 'STATION_MANAGER') await page.screenshot({path:info.outputPath('range-'+width+'.png')});
        await end.fill('2026-12-15');
        await expect(end).not.toHaveAttribute('aria-invalid','true');
      });
      await page.goto('/news');
      await page.getByRole('button',{name:/^الفلاتر/}).click();
      const input = page.getByLabel('من تاريخ:',{exact:true});
      await sizeSweep(page,'04',async width => {
        await input.fill('');
        await expect(input.locator('..').getByText('يوم/شهر/سنة',{exact:true})).toBeVisible();
        await input.fill('2026-11-23');
        await expect(input).toHaveValue('2026-11-23');
        await expect(input).toHaveCSS('opacity','0');
        await expect(input.locator('..').getByText('23/11/2026',{exact:true})).toBeVisible();
        await expect(page.getByLabel('إلى تاريخ:',{exact:true})).toHaveAttribute('min','2026-11-23');
        if (role === 'JOURNALIST') await page.screenshot({path:info.outputPath('day-'+width+'.png')});
      });
      expect(errors).toEqual([]);
    } finally { await close(); }
  });

  test(name + ' · 11 global chat and editorial tools, 15 floating clearance', async ({browser},info)=>{
    const {page,close,errors}=await signIn(browser,email,options);
    try {
      await page.goto('/news/new');
      const ai = page.locator('#workspace-ai-entry .aiw-launcher');
      await expect(ai).toBeVisible();
      const tools = page.getByText('أدوات الخبر',{exact:true});
      await tools.click();
      const editor = page.getByRole('button',{name:'المساعد الذكي',exact:true});
      await sizeSweep(page,'11',async width=>{
        await expect(ai).toHaveAccessibleName(/محادثة عامة/);
        await expect(editor).toContainText('للنص');
        const trigger = page.locator('[data-ai-tools] summary');
        await trigger.click();
        const menu = page.locator('[data-ai-tools] ul');
        await expect(menu).toBeVisible();
        const rect = await menu.boundingBox();
        expect(rect!.x).toBeGreaterThanOrEqual(0);
        expect(rect!.x + rect!.width).toBeLessThanOrEqual(width);
        await menu.getByRole('button', {name:/اقتراح الشارات/}).click({trial:true});
        await trigger.click();
        await expect(menu).toBeHidden();
        await expect(page.locator('.editor-text-actions > [role="group"]')).toHaveCount(0);
        await editor.click({trial:true});
        if (role === 'EDITOR') await page.screenshot({path:info.outputPath('tools-'+width+'.png')});
      });
      await page.goto('/news');
      const filter = page.getByRole('button',{name:/^الفلاتر/});
      await sizeSweep(page,'15',async width=>{
        await filter.scrollIntoViewIfNeeded();
        const from=await ai.boundingBox(),to=await filter.boundingBox();
        await page.mouse.move(from!.x+8,from!.y+8);
        await page.mouse.down();
        await page.mouse.move(to!.x+to!.width/2,to!.y+to!.height/2,{steps:10});
        await page.mouse.up();
        await expect(ai).toHaveClass(/aiw-launcher-positioned/);
        await filter.click({trial:true,timeout:3500});
        await ai.click({trial:true,timeout:3500});
        await expect(ai).toBeInViewport({ratio:.99});
        if(role==='STATION_MANAGER')await page.screenshot({path:info.outputPath('float-'+width+'.png')});
        await page.getByRole('button',{name:'إرساء مساعد مدار في الشريط'}).click();
      });
      expect(errors).toEqual([]);
    } finally {await close();}
  });
  test(name + ' · 13 navigation and 14 workspace identity',async({browser},info)=>{
    test.setTimeout(100000);
    const {page,close,errors}=await signIn(browser,email,options);
    try {
      for (const route of ['programs','cards','reports','media/graphics-studio','monitor-room']) {
        await page.goto('/'+route);
        const main=page.locator('#app-main');
        await expect(main).toBeVisible();
        await expect(main.locator('.workspace-loading')).toHaveCount(0);
        const heading = main.locator('h1,h2,[role=alert]').first();
        await expect(heading).toBeVisible();
        await expect(heading).not.toHaveText(/ليست ضمن صفحات دورك|غير متاحة/);
        await sizeSweep(page,'13+14 '+route,async width=>{
          expect(await main.evaluate(el=>getComputedStyle(el).fontFamily)).toContain('IBM Plex Sans Arabic');
          const trash=main.locator('.workspace-trash:visible');
          if(await trash.count()){
            await expect(trash.first()).toHaveAccessibleName(/محذوفات/);
            await expect(trash.first().locator('svg.lucide-trash-2')).toHaveCount(1);
            expect((await trash.first().boundingBox())!.width).toBeGreaterThanOrEqual(width<1024?44:36);
          }
          const nav=main.getByRole('navigation',{name:'مسار الصفحة'});
          if(await nav.count())await expect(nav.first().locator('[aria-current=page]')).toHaveCount(1);
          if (role==='SUPER_ADMIN')await page.screenshot({path:info.outputPath(route.replace('/','-')+'-'+width+'.png')});
        });
        console.log(name, route, await main.getAttribute('data-module'),(await main.locator('h1,h2,[role=alert]').first().innerText()).slice(0,45));
      }
      expect(errors).toEqual([]);
    }finally{await close();}
  });

  test(name + ' · 18 broadcast transitions',async({browser},info)=>{
    test.setTimeout(105000);
    const {page,close,errors}=await signIn(browser,email,options);
    const writes:string[]=[];
    page.on('request',req=>{
      if(req.method()==='GET')return;
      if(/(broadcast|on-air|cg-bridge|playout)/.test(new URL(req.url()).pathname) ||
        (req.url().endsWith('/data/sync') && req.postDataJSON().ops.some((op:{c:string})=>['onAir','broadcastState'].includes(op.c)))) writes.push(req.method());
    });
    try {
      const host = 'https://newsroom-fixture.example.com/';
      await page.route('**/api/v1/monitor-room', async route=>{
        const response = await route.fetch();
        const payload = await response.json() as {data: {config:{channels:unknown[];defaultIds:string[]}}[]};
        const channel={id:'fb0b8085-8a8d-444a-a2da-9c979d45f98a',name:'بروفة للمشغل',format:'hls',enabled:true,feedIds:[],url:host+'local.m3u8'};
        for(const station of payload.data)Object.assign(station.config,{channels:[channel],defaultIds:[channel.id]});
        await route.fulfill({response,json:payload});
      });
      await page.route(host+'**',route=>{
        const cors={'access-control-allow-origin':'*'};
        if(route.request().url().endsWith('segment.ts'))return route.fulfill({headers:cors,contentType:'video/mp2t',path:'tests/e2e/fixtures/monitor-segment.ts.bin'});
        return route.fulfill({headers:cors,contentType:'application/vnd.apple.mpegurl',body:'#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:2\n#EXTINF:2.000,\nsegment.ts\n#EXT-X-ENDLIST\n'});
      });
      await page.addInitScript(() => {
        if (window.top !== window) return;
        const frame=()=>{
          const html=document.documentElement;
          if (document.body && document.querySelector('main[data-layout="broadcast"]') && !html.classList.contains('dark')) html.dataset.qaLight='true';
          requestAnimationFrame(frame);
        };
        requestAnimationFrame(frame);
      });
      await sizeSweep(page,'18',async width=>{
        await page.goto('/monitor-room');
        const stage=page.locator('#app-main[data-layout="broadcast"]');
        await expect(stage).toBeVisible();
        await expect(page.locator('html')).toHaveClass(/dark/);
        await page.reload();
        await expect(stage).toBeVisible();
        await expect(page.locator('.workspace-loading')).toHaveCount(0);
        await expect(page.locator('html')).not.toHaveAttribute('data-qa-light','true');
        await expect(page.locator('html')).toHaveClass(/dark/);
        await openNav(page,'الرئيسية');
        await expect(page.locator('html')).not.toHaveClass(/dark/);
        await openNav(page,'غرفة المراقبة');
        await expect(stage).toBeVisible();
        await expect(page.locator('html')).not.toHaveAttribute('data-qa-light','true');
        await page.getByRole('button',{name:'تشغيل بروفة للمشغل',exact:true}).click();
        const video=page.frameLocator('iframe[title="بث بروفة للمشغل"]').locator('video');
        await expect.poll(()=>video.evaluate((el:HTMLVideoElement)=>el.currentTime)).toBeGreaterThan(0);
        expect(await video.evaluate((el:HTMLVideoElement)=>el.videoWidth)).toBeGreaterThan(0);
        if (role==='GENERAL_MANAGER') await page.screenshot({path:info.outputPath('air-'+width+'.png')});
      });
      expect(writes).toEqual([]);
      expect(errors).toEqual([]);
    }finally{await close();}
  });
}
