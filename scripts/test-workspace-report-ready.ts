/** Real Chromium readiness regression control with deliberately staged synthetic DOM. */
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { waitForReportOverview } from './workspace-report-ready';

const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM || undefined, headless: true });
const page = await browser.newPage();
const shell = '<main id="app-main"><h1>التقارير</h1><div id="result"><p role="status">جارٍ تحميل أرقام التقرير من الخادم…</p></div></main>';
const kpis = '<div data-midone-kpis><span>معدل نشر الأخبار</span><strong>75%</strong></div>';
const operational = '<section aria-label="تقارير إنجاز العمل"><p role="status">جارٍ احتساب جميع الأعمال المتاحة…</p></section>';
const complete = '<section aria-label="تقارير إنجاز العمل"><figure aria-labelledby="summary"><figcaption id="summary">الأعمال حسب حالة الإنجاز</figcaption><dl><dt>مكتملة</dt><dd>3</dd></dl></figure></section>';
try {
  await page.setContent(shell);
  let settled = false;
  const waiting = waitForReportOverview(page).then(() => { settled = true; });
  await page.waitForTimeout(200);
  assert.equal(settled, false, 'Header alone must not be ready');
  await page.locator('#result').evaluate((el, html) => { el.innerHTML = html; }, kpis + operational);
  await page.waitForTimeout(200);
  assert.equal(settled, false, 'News results alone must not be ready');
  await page.locator('#result').evaluate((el, html) => { el.innerHTML = html; }, kpis + complete);
  await waiting;
  assert.equal(await page.getByText('75%', {exact:true}).isVisible(), true);
  assert.equal(await page.getByText('3', {exact:true}).isVisible(), true);
  await page.setContent(shell);
  await page.locator('#result').evaluate(el => { el.innerHTML = '<p role="alert">تعذر تحميل التقرير</p>'; });
  await assert.rejects(waitForReportOverview(page), /Report overview failed/);
  await page.setContent(shell);
  await page.locator('#result').evaluate((el, html) => { el.innerHTML = html; }, kpis + '<section aria-label="تقارير إنجاز العمل"><p role="alert">تعذر تحميل التقرير الكامل</p></section>');
  await assert.rejects(waitForReportOverview(page), /Report overview failed/);
  console.log('Report readiness: staged data, news failure, operational failure PASS');
} finally {
  await browser.close();
}
