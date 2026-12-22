import { visitScreen } from './ux-navigation';
import { expect, test, type Locator } from '@playwright/test';
import { signIn } from './helpers';

async function measure(locator: Locator) {
  await expect(locator).toBeVisible();
  return locator.evaluate(async element => {
    await document.fonts.ready;
    const { top, bottom, height, width } = element.getBoundingClientRect();
    return { top, bottom, height, width, lines: Math.round(height / parseFloat(getComputedStyle(element).lineHeight)) };
  });
}

for (const theme of ['light', 'dark'] as const) {
  test(`air and studio labels have room beside or above their controls (${theme})`, async ({ browser }, info) => {
    const { page, errors, close } = await signIn(browser, 'admin@akhbar.tv', {
      serviceWorkers: 'block', locale: 'ar', timezoneId: 'Asia/Gaza',
      beforeNavigate: async page => {
        await page.addInitScript(value => localStorage.setItem('nrcs-theme', value), theme);
        await page.route('**/*', route => ['localhost', '127.0.0.1'].includes(new URL(route.request().url()).hostname)
          ? route.continue() : route.abort());
      },
    });
    try {
      const main = page.locator('#app-main');
      for (const route of ['on-air', 'studio-screen']) {
        await visitScreen(page, '/' + route);
        if (route === 'on-air') await main.locator('#onair-show').selectOption('ep-102');
        for (const [width, height] of [[320, 700], [390, 844], [1366, 768]]) {
          await page.setViewportSize({ width, height });
          if (route === 'on-air') {
            const warning = main.getByRole('region', { name: 'جاهزية الحلقة' });
            const heading = await measure(warning.getByRole('heading'));
            const hint = await measure(warning.getByText('أضف فقرة إلى الرانداون.'));
            const review = await measure(warning.getByRole('button', { name: 'مراجعة قائمة تحضير الحلقة' }));
            expect(heading.lines).toBe(1);
            expect(hint.lines).toBe(1);
            expect(review.height).toBeGreaterThanOrEqual(44);
            expect(review.top >= hint.bottom).toBe(width < 640);
          } else {
            const status = await measure(main.getByText('خارج الهواء', { exact: true }));
            const title = await measure(main.getByText('اختر الاستديو والعرض لمتابعة البث', { exact: true }));
            expect(title.width).toBeGreaterThanOrEqual(200);
            expect(title.lines).toBeLessThanOrEqual(width < 640 ? 2 : 1);
            expect(title.top >= status.bottom).toBe(width < 640);
          }
          expect(await main.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
          await page.screenshot({ path: info.outputPath(`${route}-${theme}-${width}.png`), animations: 'disabled' });
        }
      }
      expect(errors).toEqual([]);
    } finally { await close(); }
  });
}
