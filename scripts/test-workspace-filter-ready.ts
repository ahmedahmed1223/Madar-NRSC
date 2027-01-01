/** Browser-only controls. No Madar server, credentials or external requests. */
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { measureNewsFilter } from './workspace-filter-ready';

const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM || undefined, headless: true });
const page = await browser.newPage();
const term = 'madar-qa-no-match-87541';
const result = `لا نتائج لـ«${term}» ضمن الفلاتر الحالية.`;
const field = '<input type="search" aria-label="البحث في الأخبار">';
try {
  // A visible match outside the workspace, a stale label and a hidden correct
  // result inside must not qualify the filter. Reveal via CSS without new text.
  await page.setContent(`<aside>${result}</aside><main id="app-main">${field}
    <p>لا نتائج لـ«خبر قديم»</p><p id="result" style="visibility:hidden">${result}</p></main>`);
  let settled = false;
  const waiting = measureNewsFilter(page, term).then(value => { settled = true; return value; });
  await page.waitForFunction(q => document.querySelector('input')?.value === q, term);
  await page.waitForTimeout(180);
  assert.equal(settled, false, 'Hidden or unrelated result accepted');
  const delayed = await page.locator('#result').evaluate(el => {
    const revealed = performance.now();
    el.style.visibility = 'visible';
    return revealed;
  });
  const timing = await waiting;
  assert.ok(timing.ms >= 175 && timing.driverMs >= timing.ms, 'Input or delayed visibility excluded');
  assert.ok(await page.evaluate(() => performance.now()) > delayed);

  // A result removed on the following frame must not end the measurement.
  await page.setContent(`<main id="app-main">${field}<p id="result"></p></main>`);
  await page.locator('input').evaluate((el, text) => {
    el.addEventListener('input', () => {
      const output = document.querySelector('#result')!;
      output.textContent = text;
      requestAnimationFrame(() => {
        output.textContent = 'لا نتائج لـ«اسم مختلف»';
        setTimeout(() => { output.textContent = text; }, 160);
      });
    }, { once: true });
  }, result);
  const stable = await measureNewsFilter(page, term);
  assert.ok(stable.ms >= 160 && stable.driverMs >= stable.ms, 'Transient frame accepted');
  console.log('News filter readiness: delayed visibility, hidden and wrong labels, painted result PASS');
} finally {
  await browser.close();
}
