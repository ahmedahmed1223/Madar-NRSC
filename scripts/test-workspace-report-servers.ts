/** Isolated real app controls before the fixed A/B sample: never production. */
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { DEMO_PASSWORD, enterWorkspace, openNav } from '../tests/e2e/helpers';
import { waitForReportOverview } from './workspace-report-ready';
import { measureNewsFilter } from './workspace-filter-ready';

const urls = [process.env.MADAR_BENCH_BASELINE_URL, process.env.MADAR_BENCH_URL];
assert(urls[0] !== urls[1], 'Two separate fixture servers required');
for (const [index, url] of urls.entries()) {
  assert(url && ['localhost','127.0.0.1','[::1]'].includes(new URL(url).hostname), 'Only local fixture servers are allowed');
  const response = await fetch(new URL('/api/health', url));
  assert(response.ok);
  assert.equal((await response.json()).version, index === 0 ? process.env.MADAR_BENCH_BASELINE_VERSION ?? '10.9.0' : process.env.MADAR_BENCH_CANDIDATE_VERSION ?? '10.10.0');
}
const browser = await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM || undefined,headless:true});
try {
  for (const [index,url] of urls.entries()) for (const fail of [false,true]) {
    const origin = new URL(url!).origin;
    const context = await browser.newContext({baseURL:url,viewport:{width:1440,height:900},locale:'ar',serviceWorkers:'block'});
    let release = () => {};
    try {
      await context.route('**/*', route => new URL(route.request().url()).origin === origin || ['blob:','data:'].includes(new URL(route.request().url()).protocol) ? route.continue() : route.abort());
      const page = await context.newPage();
      await page.addInitScript(() => { localStorage.setItem('nrcs-ui-style','midone'); localStorage.setItem('nrcs-theme','light'); });
      await page.goto('/');
      await page.locator('#login-email').fill('admin@akhbar.tv');
      await page.locator('#login-password').fill(DEMO_PASSWORD);
      await page.locator('button[type=submit]').click();
      await enterWorkspace(page);
      if (!fail) {
        await openNav(page,'الأخبار');
        const timing=await measureNewsFilter(page,'madar-qa-no-match-control');
        assert(timing.ms>0 && timing.driverMs>0);
        console.log(index===0?'baseline':'candidate','filter painted',timing);
        await openNav(page,'الرئيسية');
      }
      const paused = new Promise<void>(resolve => {release=resolve;});
      const isNewsReport = (value: URL) => value.pathname === '/api/v1/reports/news';
      await page.route(isNewsReport, async route => {
        await paused;
        if (fail) await route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'synthetic report failure'})});
        else await route.continue();
      });
      const request = page.waitForRequest(req => isNewsReport(new URL(req.url())));
      await openNav(page,'التقارير');
      await request;
      await page.getByRole('heading',{level:1,name:'التقارير',exact:true}).waitFor({state:'visible'});
      let settled = false;
      const ready = waitForReportOverview(page).then(() => {settled=true;return 'ready';}, e => {settled=true;return String(e);});
      await page.waitForTimeout(250);
      assert.equal(settled,false,'Visible heading with deliberately paused API must stay pending');
      release();
      const outcome = await ready;
      if (fail) assert.match(outcome,/Report overview failed/);
      else assert.equal(outcome,'ready');
      console.log(index===0?'baseline':'candidate',fail?'report error rejected':'delayed data ready');
    } finally {
      release();
      await context.close();
    }
  }
} finally {await browser.close();}
