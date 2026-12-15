import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('archive distinguishes local access, the employee’s own grant and the optional achievements log', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'editor@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  try {
    let access: 'local' | 'denied' | 'granted' = 'local';
    const requested: string[] = [];
    await page.route('**/api/v1/media-archive/**', async route => {
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith('/capabilities')) {
        if (access === 'local') return route.fulfill({ status: 403, json: { code: 'FORBIDDEN' } });
        if (access === 'denied') return route.fulfill({ json: { enabled: false, reason: 'denied' } });
        return route.fulfill({ json: { enabled: true, binding: 'gaza-archive', archiveAchievements: false, play: false } });
      }
      requested.push(path);
      if (path.endsWith('/facets')) return route.fulfill({ json: { categories: [], tags: [], types: [] } });
      if (path.endsWith('/materials')) return route.fulfill({ json: {
        items: [{ materialId: 'm1', title: 'مادة متاحة للمحرر', state: 'active', canPlay: false }], nextCursor: null,
      } });
      return route.fulfill({ status: 404, json: {} });
    });
    await page.goto('/media-archive');
    const retry = page.getByRole('button', { name: 'إعادة فحص الوصول' });
    const userId = page.getByLabel('معرّف حسابي في مدار');
    await expect(page.getByText('تعذّر فتح الوسائط في مدار')).toBeVisible();
    await expect(userId).toHaveCount(0);
    access = 'denied';
    await retry.click();
    await expect(page.getByText('لم يسمح مَشهد بالوصول إلى الأرشيف لهذا الحساب')).toBeVisible();
    await expect(userId).toHaveValue('usr-2');
    expect(requested).toEqual([]);
    access = 'granted';
    await retry.click();
    await expect(page.getByText('يمكنك البحث في مواد الأرشيف المتاحة لك.')).toBeVisible();
    await expect(page.getByText('مادة متاحة للمحرر', { exact: true })).toBeVisible();
    await expect(userId).toHaveCount(0);
    expect(requested.some(path => path.endsWith('/achievements'))).toBe(false);
  } finally {
    await close();
  }
});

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
