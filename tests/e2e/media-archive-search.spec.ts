import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('archive Arabic suggestions keep the active filter and only search after an explicit action', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  try {
    const materialSearches: Array<{ state: string | null; query: string }> = [];
    const material = { materialId: 'id:interview', title: 'مقابلة إسعاف', tags: ['الميدان'], state: 'active', canPlay: false };
    await page.route('**/api/v1/media-archive/**', async route => {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith('/capabilities')) return route.fulfill({ json: { enabled: true, transcript: true, binding: 'gaza-archive' } });
      if (url.pathname.endsWith('/facets')) return route.fulfill({ json: { categories: [], tags: [], types: [] } });
      if (url.pathname.endsWith('/materials')) {
        const query = url.searchParams.get('q') ?? '';
        const state = url.searchParams.get('state');
        materialSearches.push({ state, query });
        const items = state !== 'archived' && (query === '' || query === 'مقابلة') ? [material] : [];
        return route.fulfill({ json: { items, total: items.length, nextCursor: null } });
      }
      return route.fulfill({ status: 404, json: {} });
    });
    await page.goto('/media-archive');
    await expect(page.getByText('مقابلة إسعاف', { exact: true })).toBeVisible();
    const input = page.getByRole('searchbox', { name: 'عبارة البحث' });
    const search = page.getByRole('button', { name: 'بحث', exact: true });
    const suggestion = page.getByRole('group', { name: 'اقتراحات', exact: true }).getByRole('button', { name: 'مقابلة', exact: true });
    await input.fill('مقاب');
    await expect(suggestion).toBeVisible();
    expect(materialSearches).toEqual([{ state: 'all', query: '' }]);
    await input.press('ArrowDown');
    await expect(suggestion).toBeFocused();
    await input.fill('مقاتلة');
    await search.click();
    const corrected = page.getByRole('button', { name: 'مقابلة', exact: true });
    await expect(corrected).toBeVisible();
    expect(materialSearches.at(-1)).toEqual({ state: 'all', query: 'مقاتلة' });
    await corrected.click();
    await expect(page.getByText('مقابلة إسعاف', { exact: true })).toBeVisible();
    expect(materialSearches.at(-1)).toEqual({ state: 'all', query: 'مقابلة' });
    await page.getByRole('combobox', { name: 'حالة المادة' }).selectOption('archived');
    await expect(page.getByText('لا توجد نتائج مطابقة.', { exact: true })).toBeVisible();
    await input.fill('مقاب');
    await expect(suggestion).toHaveCount(0);
    expect(materialSearches.at(-1)).toEqual({ state: 'archived', query: 'مقابلة' });
    await page.getByRole('button', { name: 'داخل التفريغ' }).click();
    await page.getByRole('button', { name: 'مسح البحث' }).click();
    await expect(page.getByRole('group', { name: 'عمليات بحث سابقة' })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  } finally {
    await close();
  }
});
