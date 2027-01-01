/** First-use vs repeated navigation, Chromium, completely isolated demo server. No external origin. */
import { chromium, type Page } from '@playwright/test';
import { performance } from 'node:perf_hooks';
import { mkdirSync, writeFileSync } from 'node:fs';
import { DEMO_PASSWORD, openNav } from '../tests/e2e/helpers';
import { submitWorkspaceLogin } from './workspace-login';
import { WORKSPACE_AB_PAIRS, workspaceAbSchedule } from './workspace-ab-schedule';
import { waitForReportOverview } from './workspace-report-ready';
import { measureNewsFilter } from './workspace-filter-ready';
import { blockPairs } from './workspace-blocks.mjs';

const urls = { baseline: process.env.MADAR_BENCH_BASELINE_URL, candidate: process.env.MADAR_BENCH_URL };
for (const url of Object.values(urls)) if (!url || !['localhost','127.0.0.1','[::1]'].includes(new URL(url).hostname)) throw new Error('Workspace comparison requires two independently seeded local test servers');
if (urls.baseline === urls.candidate) throw new Error('Baseline and candidate must be separate servers');
for(const [variant,url] of Object.entries(urls)){
  const response=await fetch(new URL('/api/health',url!));
  const health=await response.json();
  const expected=variant==='baseline' ? process.env.MADAR_BENCH_BASELINE_VERSION ?? '10.9.0' : process.env.MADAR_BENCH_CANDIDATE_VERSION ?? '10.10.0';
  if(!response.ok||health.version!==expected)throw new Error('Unexpected measured server version: '+variant);
}
const block=Number(process.env.WORKSPACE_BLOCK) || undefined;
const repeats=block ? blockPairs : WORKSPACE_AB_PAIRS;
const output=process.env.MADAR_BENCH_OUTPUT || 'test-results/performance';
const profiles=[{name:'desktop',width:1440,height:900,throttled:false},{name:'mobile-slow4g',width:390,height:844,throttled:true}] as const;
const views = [['الأخبار','/news'],['المهام','/tasks'],['جدول الدوام','/roster'],['التقارير','/reports']] as const;
async function ready(page: Page, heading: string) {
  await page.locator('#app-main').waitFor({ state: 'visible' });
  await page.getByRole('heading', { level: 1, name: heading === 'الرئيسية' ? /مرحب|صباح|مساء|أهلًا|أهلاً/ : heading, exact: heading !== 'الرئيسية' }).first().waitFor({ state: 'visible' });
  await page.locator('.workspace-loading').waitFor({ state: 'hidden' });
  // Render the first stable painted frame, excluding background streams/polling.
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}
async function metrics(page: Page) {
  return page.evaluate(() => {
    const entries = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
    const local = entries.filter(e => new URL(e.name).origin === location.origin);
    const tasks = (window as any).__madarLongTasks as number[];
    return { resources: local.length, transferBytes: local.reduce((sum,e) => sum + e.transferSize, 0), decodedBytes: local.reduce((sum,e) => sum + e.decodedBodySize, 0), longTasks: tasks.length, longTaskMs: tasks.reduce((sum,n) => sum + n, 0), maxLongTaskMs: Math.max(0, ...tasks) };
  });
}
async function clear(page: Page) { await page.evaluate(() => { performance.clearResourceTimings(); (window as any).__madarLongTasks.length = 0; }); }
type Timing={ms:number;longTaskMs:number;longTasks:number;maxLongTaskMs:number;resources:number;transferBytes:number;decodedBytes:number};
type Sample=Timing & {profile:string;variant:string;sample:number;view:string;visit:string;headingTiming?:Timing};
const results:Sample[]=[];
const warmupResults:Sample[]=[];
const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM || undefined, headless: true });
try {
  for (const { profile, sample, variant, phase } of workspaceAbSchedule(profiles, repeats)) {
    const samples=phase==='warmup'?warmupResults:results;
    const baseURL=urls[variant]!,origin=new URL(baseURL).origin,{width,height}=profile;
    const context = await browser.newContext({ baseURL, viewport: { width, height }, locale: 'ar', serviceWorkers: 'block' });
    const errors: string[] = [];
    await context.route('**/*', route => new URL(route.request().url()).origin === origin || ['blob:', 'data:'].includes(new URL(route.request().url()).protocol) ? route.continue() : route.abort());
    const page = await context.newPage();
    if (profile.throttled) {
      const cdp=await context.newCDPSession(page);
      await cdp.send('Network.enable');
      await cdp.send('Network.emulateNetworkConditions',{offline:false,latency:150,downloadThroughput:200000,uploadThroughput:93750,connectionType:'cellular4g'});
      await cdp.send('Emulation.setCPUThrottlingRate',{rate:4});
    }
    page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(() => {
      localStorage.setItem('nrcs-ui-style', 'midone');
      localStorage.setItem('nrcs-theme', 'light');
      const samples: number[] = [];
      (window as any).__madarLongTasks = samples;
      if (!PerformanceObserver.supportedEntryTypes.includes('longtask')) throw new Error('Long task observer unavailable');
      new PerformanceObserver(list => list.getEntries().forEach(e => samples.push(e.duration))).observe({ entryTypes: ['longtask'] });
    });
    try {
      const startLogin = performance.now();
      await page.goto('/');
      await page.locator('#login-email').fill('admin@akhbar.tv');
      await page.locator('#login-password').fill(DEMO_PASSWORD);
      try {
        await submitWorkspaceLogin(page);
      } catch (error) {
        console.error('Workspace login failed', { phase, profile: profile.name, sample, variant,
          elapsedMs: performance.now() - startLogin, pageErrors: errors.length });
        throw error;
      }
      await ready(page, 'الرئيسية');
      samples.push({ profile:profile.name,variant,sample,view:'login-dashboard',visit:'cold',ms:performance.now()-startLogin,...await metrics(page) });
      for (const [heading, path] of views) {
        for (const visit of ['first', 'repeat']) {
          await clear(page);
          const start = performance.now();
          await openNav(page, heading);
          await page.waitForURL(url => url.pathname === path || url.pathname.startsWith(path + '/'));
          await ready(page, heading);
          const headingTiming = {ms:performance.now()-start,...await metrics(page)};
          if (path === '/reports') {
            // The title may paint before or after the actual report data. Gate
            // both builds on the same painted data, preserving the original
            // heading timing and its own long-task/resource window separately.
            await waitForReportOverview(page);
            samples.push({profile:profile.name,variant,sample,view:path,visit,ms:performance.now()-start,...await metrics(page),headingTiming});
          } else {
            samples.push({profile:profile.name,variant,sample,view:path,visit,...headingTiming});
          }
          if(path==='/news'&&visit==='repeat'){
            await clear(page);
            const timing=await measureNewsFilter(page,'madar-qa-no-match-87541');
            samples.push({profile:profile.name,variant,sample,view:'news-filter',visit:'interaction',...timing,...await metrics(page)});
          }
          await openNav(page, 'الرئيسية');
          await ready(page, 'الرئيسية');
        }
      }
      if (errors.length) throw new Error(`Unexpected page errors: ${errors.join('; ')}`);
    } finally { await context.close(); }
  }
 } finally {
  await browser.close();
  mkdirSync(output,{recursive:true});
  const evidence = {node:process.version,chromium:browser.version(),baseline:process.env.MADAR_BENCH_BASELINE_SHA,candidate:process.env.MADAR_BENCH_CANDIDATE_SHA,pairsPerProfile:repeats,profiles,reportReadiness:'first/repeat data-ready overview; headingTiming is original heading/frame telemetry'};
  writeFileSync(output+'/workspace-ab-raw.json',JSON.stringify({...evidence,block,results},null,2));
  writeFileSync(output+'/workspace-ab-warmup.json',JSON.stringify({...evidence,block,phase:'first-process warmup',results:warmupResults},null,2));
}
const percentile=(values:number[],p:number)=>[...values].sort((a,b)=>a-b)[Math.ceil(values.length*p)-1];
const findings=[];
for(const profile of profiles)for(const view of ['login-dashboard','news-filter',...views.map(x=>x[1])])for(const visit of view==='login-dashboard'?['cold']:view==='news-filter'?['interaction']:['first','repeat']) {
 const rows=results.filter(r=>r.profile===profile.name&&r.view===view&&r.visit===visit);
 const a=rows.filter(r=>r.variant==='baseline'),b=rows.filter(r=>r.variant==='candidate');
 if(a.length!==repeats||b.length!==repeats)throw new Error('Missing paired measurement');
 const summary=(items:Timing[])=>Object.fromEntries((['ms','longTaskMs','longTasks','maxLongTaskMs','transferBytes','decodedBytes'] as const).map(k=>[k,{p50:percentile(items.map(x=>x[k]),.5),p95:percentile(items.map(x=>x[k]),.95)}]));
 const before=summary(a),after=summary(b);
 const halves=[a.filter(x=>x.sample%2===0),a.filter(x=>x.sample%2===1)].map(items=>percentile(items.map(x=>x.ms),.95));
 // An unsettled baseline is not evidence that a candidate is safe.
 const qualified=Math.max(...halves)<=1.10*Math.min(...halves);
 const latencyPass=after.ms.p95<=before.ms.p95*1.10;
 // A single extra threshold-length task is tolerated, not a change in navigation latency.
 const longTaskPass=after.longTaskMs.p95<=before.longTaskMs.p95*1.10+50&&after.longTasks.p95<=before.longTasks.p95+1;
 const heading = view==='/reports' ? {before:summary(a.map(row=>{
   if (!row.headingTiming) throw new Error('Missing report heading observation');
   return row.headingTiming;
 })),after:summary(b.map(row=>{
   if (!row.headingTiming) throw new Error('Missing report heading observation');
   return row.headingTiming;
 }))} : undefined;
 findings.push({profile:profile.name,view,visit,before,after,heading,halves,qualified,latencyPass,longTaskPass,passed:qualified&&latencyPass&&longTaskPass});
}
writeFileSync(output+'/workspace-ab-summary.json',JSON.stringify({findings},null,2));
console.log(JSON.stringify(findings,null,2));
// Distributed runs are decided on all 240 ordered pairs by workspace-blocks.mjs.
if(!block && findings.some(r=>!r.passed))throw new Error('Workspace comparison failed or baseline variability prevents a conclusion');
