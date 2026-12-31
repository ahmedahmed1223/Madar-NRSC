import type { Page } from '@playwright/test';

// These markers exist in both pinned builds. The operational chart is rendered
// only from an actual response, unlike the section's initial placeholder totals.
function reportOverviewState(): 'ready' | 'error' | false {
  const main = document.querySelector('#app-main');
  const dom = { visible(element: Element | null | undefined) { return !!element &&
    element.getBoundingClientRect().width > 0 &&
    element.getBoundingClientRect().height > 0 &&
    getComputedStyle(element).visibility !== 'hidden'; } };
  if (!main) return false;
  if ([...main.querySelectorAll('[role="alert"]')].some(dom.visible)) return 'error';
  const section = main.querySelector('section[aria-label="تقارير إنجاز العمل"]');
  const chart = [...(section?.querySelectorAll('figure') ?? [])].find(figure =>
    figure.querySelector('figcaption')?.textContent?.trim() === 'الأعمال حسب حالة الإنجاز');
  const loading = [...main.querySelectorAll('[role="status"]')].some(element =>
    dom.visible(element) && ['جارٍ تحميل أرقام التقرير من الخادم…', 'جارٍ احتساب جميع الأعمال المتاحة…']
      .includes(element.textContent?.trim() ?? ''));
  return !loading && dom.visible(main.querySelector('[data-midone-kpis]')) &&
    dom.visible(chart) && dom.visible(chart?.querySelector('dl dd:not([aria-hidden])')) ? 'ready' : false;
}

/** Identical semantic stop for first and repeat overview navigation on both builds. */
export async function waitForReportOverview(page: Page) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const state = await page.waitForFunction(reportOverviewState, undefined, {timeout: Math.max(1, deadline - Date.now())});
    const value = await state.jsonValue();
    await state.dispose();
    if (value === 'error') throw new Error('Report overview failed: visible report alert');
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    const painted = await page.evaluate(reportOverviewState);
    if (painted === 'error') throw new Error('Report overview failed: visible report alert');
    if (painted === 'ready') return;
  }
  throw new Error('Report overview failed: no stable data-ready frame');
}
