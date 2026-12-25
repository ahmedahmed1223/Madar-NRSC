import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

for (const style of ['modern', 'midone', 'classic'] as const) {
  test(`${style}: news and guest filters display the selected Gregorian day without changing native ISO values`, async ({ browser }, testInfo) => {
    const { page, close } = await signIn(browser, 'admin@akhbar.tv', {
      viewport: { width: 390, height: 844 }, serviceWorkers: 'block',
      beforeNavigate: async page => { await page.addInitScript(next => localStorage.setItem('nrcs-ui-style', next), style); },
    });
    try {
      await page.goto('/news');
      await page.getByRole('button', { name: /^الفلاتر/ }).click();
      const from = page.getByLabel('من تاريخ:', { exact: true });
      await expect(from).toHaveAttribute('type', 'date');
      await from.fill('2026-12-17');
      await expect(from).toHaveValue('2026-12-17');
      await expect(from.locator('..').getByText('17/12/2026', { exact: true })).toBeVisible();
      const to = page.getByLabel('إلى تاريخ:', { exact: true });
      await expect(to).toHaveAttribute('min', '2026-12-17');
      await to.fill('2026-12-25');
      await expect(to.locator('..').getByText('25/12/2026', { exact: true })).toBeVisible();
      await expect(from).toHaveAttribute('max', '2026-12-25');
      await page.screenshot({ path: testInfo.outputPath(`${style}-news-date-390.png`) });
      await from.fill('');
      await expect(from.locator('..').getByText('يوم/شهر/سنة', { exact: true })).toBeVisible();
      for (const width of [320, 390, 768, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        expect(await page.locator('#news-advanced-filters').evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(2);
      }

      await page.goto('/guests');
      const time = page.locator('#app-main input[type="datetime-local"]').first();
      await time.fill('2026-12-17T13:37');
      await expect(time).toHaveValue('2026-12-17T13:37');
      await expect(time.locator('..').getByText('17/12/2026 · 13:37', { exact: true })).toBeVisible();
      await page.screenshot({ path: testInfo.outputPath(`${style}-guests-date-1440.png`) });
      await time.fill('');
      await expect(time.locator('..').getByText('يوم/شهر/سنة — ساعة:دقيقة', { exact: true })).toBeVisible();
      for (const width of [320, 390, 768, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        expect(await page.locator('#app-main').evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(2);
      }
    } finally { await close(); }
  });
}

test('Midone selected news count keeps a number, not a full-width colored stripe', async ({ browser }, testInfo) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', {
    viewport: { width: 1440, height: 900 }, serviceWorkers: 'block',
    beforeNavigate: async page => { await page.addInitScript(() => localStorage.setItem('nrcs-ui-style', 'midone')); },
  });
  try {
    await page.goto('/news');
    const active = page.locator('.midone-news-status-tabs [role=tab][aria-selected=true]');
    await expect(active).toBeVisible();
    const count = active.locator('> span:last-child');
    await expect(count).toHaveText(/^\s*\d+\s*$/);
    await expect(count).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await page.screenshot({ path: testInfo.outputPath('midone-news-selected-1440.png') });
    // Preserve the selected card itself and count at narrow sizes.
    await expect(active).toHaveAttribute('aria-selected', 'true');
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByRole('combobox', { name: 'تصفية الأخبار حسب الحالة' })).toBeVisible();
  } finally { await close(); }
});

for (const style of ['modern', 'midone'] as const) {
  test(`${style}: empty episode readiness is truthful and avoids a malformed zero-count phrase`, async ({ browser }, testInfo) => {
    const { page, close } = await signIn(browser, 'admin@akhbar.tv', {
      serviceWorkers: 'block',
      beforeNavigate: async page => { await page.addInitScript(next => localStorage.setItem('nrcs-ui-style', next), style); },
    });
    try {
      await page.goto('/episodes/ep-102');
      const readiness = page.locator('#episode-readiness');
      await expect(readiness.getByRole('heading', { name: 'جاهزية مواد الفقرات: لا فقرات مضافة بعد' })).toBeVisible();
      await expect(readiness.getByText('أضف فقرات الرانداون أولاً.', { exact: true })).toBeVisible();
      await readiness.screenshot({ path: testInfo.outputPath(`${style}-episode-empty.png`) });
    } finally { await close(); }
  });
}
