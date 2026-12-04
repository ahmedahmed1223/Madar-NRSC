import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('audit and media lists offer date bounds and ordering on a phone', async ({ browser }) => {
  const account = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 } });
  try {
    const { page } = account;
    await page.goto('/audit');
    const sort = page.getByRole('combobox', { name: 'ترتيب السجلات' });
    await sort.selectOption('asc');
    await expect(sort).toHaveValue('asc');
    await page.getByLabel('من تاريخ', { exact: true }).fill('2099-01-01');
    await expect(page.getByText('لا توجد سجلات تطابق معايير البحث أو التصفية الحالية.')).toBeVisible();
    await page.getByRole('button', { name: 'مسح الفلاتر', exact: true }).click();
    await expect(sort).toHaveValue('desc');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

    await page.goto('/media');
    const media = page.locator('main').getByRole('article');
    await expect(media.first()).toBeVisible();
    const advancedFilters = page.getByRole('button', { name: /الفلاتر والترتيب/ });
    await expect(advancedFilters).toHaveAttribute('aria-expanded', 'false');
    await advancedFilters.click();
    const mediaSort = page.getByRole('combobox', { name: 'ترتيب المواد' });
    await mediaSort.selectOption('name');
    const date = page.getByRole('group', { name: 'تاريخ الرفع' }).getByLabel('من تاريخ', { exact: true });
    await date.fill('2099-01-01');
    await expect(advancedFilters).toContainText('2');
    await expect(media).toHaveCount(0);
    await page.getByRole('button', { name: 'إعادة ضبط الفترة والترتيب' }).click();
    await expect(date).toHaveValue('');
    await expect(mediaSort).toHaveValue('library');
    await expect(media.first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  } finally {
    await account.close();
  }
});
