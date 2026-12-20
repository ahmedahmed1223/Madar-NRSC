import { expect, test } from '@playwright/test';
import { DEMO_PASSWORD, enterWorkspace } from './helpers';
const sizes = [[1440,900],[768,1024],[390,844],[320,640]];
test('tracker controls', async ({ browser }) => {
  test.setTimeout(150000);
  for(const [width,height] of sizes){
    const page=await browser.newPage({viewport:{width,height},hasTouch:width<=768, serviceWorkers:'block'});
    await page.goto('/');
    const bounds = async(sel:string)=>page.locator(sel).evaluateAll(ns=>ns.filter(n=>n.clientWidth).map(n=>{const r=n.getBoundingClientRect();return [n.getAttribute('aria-label')?.slice(0,16)||n.textContent?.trim().slice(0,14),...([r.x,r.y,r.width,r.height].map(Math.round))]}));
    await page.locator('#login-email').waitFor();
    console.log(width,'login', JSON.stringify(await bounds('button[type=submit],summary,#login-email,#login-password')));
    await page.fill('#login-email','admin@akhbar.tv');
    await page.fill('#login-password',DEMO_PASSWORD);
    await page.click('button[type=submit]');
    await page.locator('#login-email').waitFor({state:'hidden'});
    await enterWorkspace(page);
    await page.goto('/news');
    await page.locator('#app-main').first().waitFor({timeout:4000});
    await page.locator('#workspace-ai-entry .aiw-launcher').waitFor({timeout:1200}).catch(()=>{});
    console.log(width,'header',JSON.stringify(await bounds('.workspace-topbar,.workspace-toolbar-group,.workspace-topbar button,.pinned-notes-dock button,.workspace-mobile-nav,#app-main,.aiw-launcher,[data-follow-ticker]')));
    console.log(width,'filters',JSON.stringify(await bounds('#app-main [role=tab],#app-main [aria-pressed],#app-main select')).slice(0,600));
    console.log(width,'emptyh1', await page.locator('h1:empty').count());
    await page.screenshot({path:'test-results/graphics-build89/news-'+width+'.png'});
    if(width===1440) {
      for (const path of ['news-preparation','work-log','cards','work-log-reports','work-calendar','roster']) {
        await page.goto('/'+path);
        await page.locator('#app-main button').first().waitFor({timeout:3000}).catch(()=>{});
        const tab=await page.locator('#app-main :is([aria-selected=true],[aria-pressed=true],button.bg-blue-600,button.bg-slate-900)').evaluateAll(ns=>ns.filter(n=>n.clientWidth).map(n=>[n.textContent?.slice(0,16),getComputedStyle(n).backgroundColor,getComputedStyle(n).color]));
        console.log(path, JSON.stringify(tab).slice(0,390));
      }
    }
    await page.close();
  }
});
