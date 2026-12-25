import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

const sizes = [[320, 640], [390, 844], [768, 1024], [1440, 900]] as const;
// The seed baseline was KPI y 546/531/508/432 and work y 1369/990/1019/759.
// Allow readable wrapping on the smallest viewport, retaining clear material
// gains rather than clipping the clock, authorization-specific labels or notes.
const limits = {320: {heading: 240, kpi:515, work:920}, 390: {heading: 220, kpi:480, work:825}, 768: {heading: 165, kpi:395, work:685}, 1440: {heading: 125, kpi:385, work:660}};

test('Midone dashboard prioritizes work at every viewport while retaining the actions and measured content', async ({ browser }, info) => {
  const { page, errors } = await signIn(browser, 'admin@akhbar.tv', {
    serviceWorkers: 'block',
    beforeNavigate: async page => { await page.addInitScript(() => {
      localStorage.setItem('nrcs-ui-style', 'midone');
      localStorage.setItem('nrcs-theme', 'light');
    }); },
  });
  try {
    const heading = page.locator('.midone-dashboard-heading');
    const metrics = page.locator('.midone-dashboard-metric-grid');
    const work = page.getByTestId('my-work');
    const actions = heading.locator('.workspace-actions button');
    const readiness = page.locator('.midone-offline-bar');
    await expect(metrics.locator('li')).toHaveCount(4);
    await expect(work).toBeVisible();
    await expect(readiness.getByRole('status')).toContainText('بيانات العمل جاهزة', { timeout: 25_000 });
    await expect(actions).toHaveCount(3);
    const originalActions = await actions.allTextContents();
    const originalMetrics = await metrics.locator('.midone-dashboard-metric-name, .midone-dashboard-metric-value, .midone-dashboard-metric-note').allTextContents();
    const spark = metrics.getByRole('img', { name: /الأخبار المضافة حسب اليوم/ });
    await expect(spark).toBeVisible();
    const originalSpark = await spark.getAttribute('aria-label');
    for (const [width, height] of sizes) {
      await page.setViewportSize({ width, height });
      await page.locator('.app-scroll').evaluate(el => { el.scrollTop = 0; });
      await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      const h = (await heading.boundingBox())!, k = (await metrics.boundingBox())!, w = (await work.boundingBox())!, o = (await readiness.boundingBox())!;
      const first = (await metrics.locator('li').first().boundingBox())!;
      const cols = await metrics.evaluate(el => getComputedStyle(el).gridTemplateColumns.split(' ').length);
      console.log('MDR-density', width, JSON.stringify({ headingHeight:h.height, kpiY:k.y, kpiHeight:k.height, firstHeight:first.height, workY:w.y, offlineHeight:o.height, cols }));
      await page.screenshot({ path: info.outputPath('dashboard-'+width+'.png') });
      expect.soft(h.height, width+' welcome height').toBeLessThanOrEqual(limits[width].heading);
      expect.soft(k.y, width+' first KPI y').toBeLessThanOrEqual(limits[width].kpi);
      expect.soft(w.y, width+' first work panel y').toBeLessThanOrEqual(limits[width].work);
      expect.soft(cols, width+' KPI columns').toBeGreaterThanOrEqual(2);
      expect.soft(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
      expect.soft(await heading.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      expect.soft(await metrics.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      expect(await actions.allTextContents()).toEqual(originalActions);
      expect(await metrics.locator('.midone-dashboard-metric-name, .midone-dashboard-metric-value, .midone-dashboard-metric-note').allTextContents()).toEqual(originalMetrics);
      expect(await spark.getAttribute('aria-label')).toBe(originalSpark);
      for (const action of await actions.all()) {
        await expect(action).toBeVisible();
        expect.soft((await action.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      }
      const offlineButton = readiness.getByRole('button', { name:'مساحة العمل دون اتصال' });
      await expect(offlineButton).toBeVisible();
      if(width < 768) expect.soft((await offlineButton.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    }
    // Real navigation and keyboard/pointer hit-testing; do not mutate any
    // records. The compact card remains an actual button, not a dummy graphic.
    await page.setViewportSize({width:390, height:844});
    await page.getByRole('button', {name:'الميدان السريع',exact:true}).click();
    await expect(page.getByRole('button', {name:/الميدان السريع.*العودة للرئيسية/})).toHaveAttribute('aria-pressed','true');
    await page.getByRole('button', {name:/الميدان السريع.*العودة للرئيسية/}).click();
    await expect(metrics).toBeVisible();
    await page.setViewportSize({width:1440,height:900});
    await page.getByRole('tab', { name:'البث والنشرات اليوم' }).click();
    await expect(page.getByRole('region', {name:'مؤشرات البث اليوم'})).toBeVisible();
    await page.getByRole('tab', { name:'مؤشرات الإدارة' }).click();
    await expect(page.getByRole('tabpanel', {name:'مؤشرات الإدارة'})).toBeVisible();
    await page.getByRole('tab', { name:'عملي الآن' }).click();
    await expect(work.getByRole('button', {name:'تخصيص عملي'})).toBeVisible();
    for(const action of await actions.all()) await action.click({trial:true});
    await readiness.getByRole('button', {name:'مساحة العمل دون اتصال'}).click({trial:true});
    await metrics.getByRole('button', {name:/مهام مفتوحة/}).click();
    await expect(page).toHaveURL(/\/tasks\?queue=open/);
    expect(errors).toEqual([]);
  } finally { await page.context().close(); }
});

test('Midone compact dashboard preserves readable dark surfaces and normal neighboring designs', async ({ browser }, info) => {
  for (const [style, theme] of [['midone','dark'],['modern','light'],['classic','light']] as const) {
    const { page, errors } = await signIn(browser,'admin@akhbar.tv',{
      viewport:{width:390,height:844},
      serviceWorkers:'block',
      beforeNavigate: async page=>{ await page.addInitScript(([style,theme])=>{
        localStorage.setItem('nrcs-ui-style',style);localStorage.setItem('nrcs-theme',theme);
      },[style,theme]); }
    });
    try {
      await expect(page.locator('html')).toHaveAttribute('data-ui-style',style);
      const heading=page.locator('.midone-dashboard-heading');
      const metrics=page.locator('.midone-dashboard-metric-grid');
      await expect(heading).toBeVisible();
      await expect(metrics.locator('li')).toHaveCount(4);
      const cell = metrics.locator('li').first().locator('button');
      await expect(cell).toBeVisible();
      if(style==='midone'){
        await expect(page.locator('html')).toHaveClass(/dark/);
        expect(await cell.evaluate(el=>getComputedStyle(el).display)).toBe('grid');
        const contrast=await heading.getByRole('heading',{level:1}).evaluate(el=>{
          const canvas=document.createElement('canvas');canvas.width=canvas.height=1;const ctx=canvas.getContext('2d')!;
          const lum=(color:string)=>{ctx.clearRect(0,0,1,1);ctx.fillStyle=color;ctx.fillRect(0,0,1,1);const [r,g,b]=ctx.getImageData(0,0,1,1).data;return [r,g,b].map(x=>x/255).map(x=>x<=.04045?x/12.92:((x+.055)/1.055)**2.4).reduce((sum,x,i)=>sum+x*[.2126,.7152,.0722][i],0)};
          const fg=lum(getComputedStyle(el).color);const bg=lum(getComputedStyle(el.closest('header')!).backgroundColor);return (Math.max(fg,bg)+.05)/(Math.min(fg,bg)+.05);
        });
        expect(contrast).toBeGreaterThanOrEqual(4.5);
        await page.screenshot({path:info.outputPath('dashboard-dark-390.png')});
      } else {
        // No scoped density layout in classic or modern.
        expect(await cell.evaluate(el=>getComputedStyle(el).display)).not.toBe('grid');
        await expect(page.locator('html')).not.toHaveClass(/dark/);
      }
      expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
      expect(errors).toEqual([]);
    }finally{await page.context().close();}
  }
});
