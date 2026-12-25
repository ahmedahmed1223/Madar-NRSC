/** First-use vs repeated navigation, Chromium, completely isolated demo server. No external origin. */
import { chromium, type Page } from '@playwright/test';
import { performance } from 'node:perf_hooks';
import { DEMO_PASSWORD, enterWorkspace, openNav } from '../tests/e2e/helpers';

const baseURL = process.env.MADAR_BENCH_URL;
if (!baseURL || !['localhost', '127.0.0.1', '[::1]'].includes(new URL(baseURL).hostname)) throw new Error('MADAR_BENCH_URL must point to an independently seeded local test server');
const repeats = Number(process.env.MADAR_BENCH_REPEATS ?? 5);
if (!Number.isInteger(repeats) || repeats < 2 || repeats > 30) throw new Error('MADAR_BENCH_REPEATS must be 2–30');
const views = [
  ['الأخبار', '/news'], ['المهام', '/tasks'], ['جدول الدوام', '/roster'], ['مكتبة الوسائط', '/media'], ['التقارير', '/reports'], ['الإعدادات', '/settings'],
] as const;
const origin = new URL(baseURL).origin;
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
const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM || undefined, headless: true });
try {
  for (const width of [390, 1440]) for (let sample = 0; sample < repeats; sample++) {
    const context = await browser.newContext({ baseURL, viewport: { width, height: 900 }, locale: 'ar', serviceWorkers: 'block' });
    const errors: string[] = [];
    await context.route('**/*', route => new URL(route.request().url()).origin === origin || ['blob:', 'data:'].includes(new URL(route.request().url()).protocol) ? route.continue() : route.abort());
    const page = await context.newPage();
    page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(() => {
      localStorage.setItem('nrcs-ui-style', 'midone');
      localStorage.setItem('nrcs-theme', 'light');
      const samples: number[] = [];
      (window as any).__madarLongTasks = samples;
      if (PerformanceObserver.supportedEntryTypes.includes('longtask')) new PerformanceObserver(list => list.getEntries().forEach(e => samples.push(e.duration))).observe({ entryTypes: ['longtask'] });
    });
    try {
      const startLogin = performance.now();
      await page.goto('/');
      await page.locator('#login-email').fill('admin@akhbar.tv');
      await page.locator('#login-password').fill(DEMO_PASSWORD);
      await page.locator('button[type=submit]').click();
      await enterWorkspace(page);
      await ready(page, 'الرئيسية');
      console.log(JSON.stringify({ width, sample, view: 'login-dashboard', visit: 'cold', ms: performance.now() - startLogin, ...await metrics(page) }));
      for (const [heading, path] of views) {
        for (const visit of ['first', 'repeat']) {
          await clear(page);
          const start = performance.now();
          await openNav(page, heading);
          await page.waitForURL(url => url.pathname === path || url.pathname.startsWith(path + '/'));
          await ready(page, heading);
          console.log(JSON.stringify({ width, sample, view: path, visit, ms: performance.now() - start, ...await metrics(page) }));
          await openNav(page, 'الرئيسية');
          await ready(page, 'الرئيسية');
        }
      }
      if (errors.length) throw new Error(`Unexpected page errors: ${errors.join('; ')}`);
    } finally { await context.close(); }
  }
} finally { await browser.close(); }
