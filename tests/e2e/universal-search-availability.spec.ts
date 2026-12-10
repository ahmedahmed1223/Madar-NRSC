import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

const failedQuery = 'مرجان الشفق التجريبي';
const emptyQuery = 'كهرمان الندى التجريبي';
const taskSearch = '**/api/v1/data/task-launcher-search';

for (const [width, height] of [[1366, 768], [390, 844]] as const) {
  test(`unified Arabic search distinguishes unavailable tasks from no matches at ${width}px`, async ({ browser }) => {
    const { page } = await signIn(browser, 'reporter@akhbar.tv', {
      viewport: { width, height }, serviceWorkers: 'block',
    });
    let started = () => {};
    let release = () => {};
    const observed = new Promise<void>(resolve => { started = resolve; });
    const held = new Promise<void>(resolve => { release = resolve; });
    try {
      const original = page.url();
      const writes: string[] = [];
      page.on('request', request => {
        const path = new URL(request.url()).pathname;
        if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method()) &&
            ['/api/v1/data/sync', '/api/v1/ai/copilot'].includes(path)) writes.push(path);
      });
      let unavailableAttempts = 0;
      await page.route(taskSearch, async route => {
        if (route.request().postDataJSON()?.query !== failedQuery || unavailableAttempts++ > 0) return route.continue();
        started();
        await held;
        await route.fulfill({ status: 503, json: { success: false, code: 'SEARCH_UNAVAILABLE' } }).catch(() => {});
      });

      await page.keyboard.press('Control+k');
      const launcher = page.getByRole('dialog', { name: 'البحث الموحد', exact: true });
      const query = launcher.getByRole('combobox', { name: /بحث في الأخبار/ });
      await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
      await launcher.getByLabel('نوع نتائج البحث').selectOption('المهام');
      const failed = page.waitForResponse(response => response.url().endsWith('/api/v1/data/task-launcher-search') &&
        response.request().postDataJSON()?.query === failedQuery);
      await query.fill(failedQuery);
      await observed;
      await expect(launcher.getByRole('status').filter({ hasText: 'جارٍ التحقق من نتائج المهام…' })).toBeVisible();
      await query.press('Enter');
      await expect(page).toHaveURL(original);
      release();
      expect((await failed).status()).toBe(503);
      await expect(launcher.getByRole('status').filter({ hasText: /تعذ[ّ]?ر التحقق من نتائج المهام/ })).toBeVisible();
      await expect(launcher.getByText(`لا نتائج لـ«${failedQuery}»`, { exact: true })).toHaveCount(0);
      await expect(launcher.getByRole('listbox', { name: 'نتائج البحث', exact: true }).getByRole('option')).toHaveCount(0);
      await expect(query).toBeFocused();

      const retried = page.waitForResponse(response => response.url().endsWith('/api/v1/data/task-launcher-search') &&
        response.request().postDataJSON()?.query === failedQuery);
      const retry = launcher.getByRole('button', { name: 'إعادة محاولة بحث المهام' });
      await retry.focus();
      await retry.press('Enter');
      expect((await retried).ok()).toBe(true);
      await expect(launcher.getByRole('status').filter({ hasText: `لا نتائج لـ«${failedQuery}»` })).toBeVisible();
      await expect(query).toBeFocused();

      const succeeded = page.waitForResponse(response => response.url().endsWith('/api/v1/data/task-launcher-search') &&
        response.request().postDataJSON()?.query === emptyQuery);
      await query.fill(emptyQuery);
      const response = await succeeded;
      expect(response.ok()).toBe(true);
      expect(await response.json()).toMatchObject({ query: emptyQuery, hits: [] });
      await expect(launcher.getByRole('status').filter({ hasText: `لا نتائج لـ«${emptyQuery}»` })).toBeVisible();
      await expect(launcher.getByText(/تعذ[ّ]?ر التحقق من نتائج المهام/)).toHaveCount(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await query.press('Escape');
      await expect(launcher).toHaveCount(0);
      await expect(page).toHaveURL(original);
      expect(writes).toEqual([]);
    } finally {
      release();
      await page.context().close();
    }
  });
}
