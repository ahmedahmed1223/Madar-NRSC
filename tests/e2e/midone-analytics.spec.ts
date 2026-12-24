import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('Midone dashboard charts use real scoped statuses, selectable series and points on mobile and desktop in day and night', async ({ browser }, info) => {
  const account = await signIn(browser,'admin@akhbar.tv',{ viewport:{width:1440,height:900}, serviceWorkers:'block', beforeNavigate:async page=>{await page.addInitScript(()=>{localStorage.setItem('nrcs-ui-style','midone');localStorage.setItem('nrcs-theme','light');});} });
  try {
    const {page} = account;
    const trend=page.locator('figure[data-analytic-chart="trend"]').filter({hasText:'التدفق التحريري'});
    const donut=page.locator('figure[data-analytic-chart="distribution"]').filter({hasText:'حالات الأخبار المتاحة'});
    await expect(trend).toBeVisible(); await expect(donut).toBeVisible();
    const {collections:{news}}=await (await page.request.get('/api/v1/data')).json();
    const actualCount=new Set(news.filter((row:any)=>!row.d.deletedAt).map((row:any)=>row.id)).size;
    const total=donut.locator('strong').first();
    await expect(total).toHaveText(new Intl.NumberFormat('ar').format(actualCount));
    const series=trend.getByRole('group',{name:'سلاسل الرسم البياني'});
    const published=series.getByRole('button',{name:'أخبار منشورة حالياً'});
    await expect(published).toHaveAttribute('aria-pressed','true');
    await published.press('Space');
    await expect(published).toHaveAttribute('aria-pressed','false');
    await expect(trend.getByRole('definition')).toHaveCount(1);
    await published.press('Space');
    const point=trend.getByRole('combobox',{name:'اختيار نقطة الاتجاه'});
    await expect(point.locator('option')).toHaveCount(7);
    await point.selectOption({index:0}); const first=await point.inputValue();
    await point.press('ArrowDown'); await expect(point).not.toHaveValue(first);
    await trend.locator('summary').click();
    await expect(trend.getByRole('table').getByRole('row')).toHaveCount(8);
    for(const width of [320,390,768,1440]){
      await page.setViewportSize({width,height:900});
      for(const chart of [trend,donut]) {
        expect(await chart.evaluate(node=>node.scrollWidth-node.clientWidth)).toBeLessThanOrEqual(2);
      }
      expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(2);
      if(width===320) {
        // Small complete tables must fit without requiring an undiscoverable swipe.
        const table = trend.getByRole('table');
        const fit = await table.evaluate(node => {
          const container = node.parentElement!;
          const bounds = container.getBoundingClientRect();
          return container.scrollWidth-container.clientWidth<=1 && [...node.querySelectorAll('th,td')].every(cell => { const rect=cell.getBoundingClientRect(); return rect.left>=bounds.left-1 && rect.right<=bounds.right+1; });
        });
        expect(fit).toBe(true);
        // A tall chart itself may be taller than the viewport. Scroll its heading,
        // not the whole card, so the sticky workspace toolbar cannot obscure it.
        const caption=trend.locator('figcaption');
        await caption.evaluate(node=>node.scrollIntoView({block:'start'}));
        const captionRect=await caption.boundingBox();
        const toolbarRect=await page.locator('.workspace-topbar').first().boundingBox();
        expect(captionRect && toolbarRect && captionRect.y >= toolbarRect.y+toolbarRect.height-2).toBe(true);
        await page.screenshot({path:info.outputPath('midone-trend-mobile.png')});
      }
    }
    await trend.scrollIntoViewIfNeeded(); await page.screenshot({path:info.outputPath('midone-trend-light.png')});
    await page.getByRole('button',{name:/^المظهر:/}).click();
    await page.getByRole('menuitemradio',{name:/^ليلي/}).click();
    await expect(page.locator('html')).toHaveClass(/dark/);
    await trend.scrollIntoViewIfNeeded(); await page.screenshot({path:info.outputPath('midone-trend-dark.png')});
    await donut.scrollIntoViewIfNeeded(); await page.screenshot({path:info.outputPath('midone-distribution-dark.png')});
    expect(account.errors).toEqual([]);
  } finally {await account.close();}
});
