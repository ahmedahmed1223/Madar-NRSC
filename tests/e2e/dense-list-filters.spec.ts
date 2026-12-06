import { mp4Fixture } from '../uploadFixtures';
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

test('filters uploaded and downloaded files by storage category, action and employee', async ({ browser }) => {
  const account = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 } });
  const { page } = account;
  try {
    const uploaded = await page.request.post('/api/v1/media/upload', {
      headers: { 'X-NRCS-Client': 'web', 'Content-Type': 'video/mp4', 'X-File-Name': 'audit-test-clip.mp4' },
      data: mp4Fixture('media audit fixture'),
    });
    expect(uploaded.status()).toBe(201);
    const { data } = await uploaded.json();
    const download = await page.request.get(data.url, { params: { download: '1' } });
    expect(download.ok()).toBe(true);
    await page.goto('/audit');
    await page.getByRole('combobox', { name: 'فئة التدقيق' }).selectOption('storage');
    const filename = page.getByRole('cell', { name: 'audit-test-clip.mp4' });
    await expect(filename).toHaveCount(2);
    await page.getByLabel('نوع الإجراء', { exact: true }).selectOption('STORAGE_FILE_DOWNLOAD');
    const row = page.getByRole('row').filter({ hasText: 'audit-test-clip.mp4' });
    await expect(row).toHaveCount(1);
    await expect(row).toContainText('تنزيل ملف');
    const actor = 'أحمد المنصوري';
    await expect(row.getByRole('cell', { name: actor })).toBeVisible();
    await page.getByLabel('المستخدم', { exact: true }).selectOption({ label: actor });
    await expect(row).toHaveCount(1);
    await page.getByRole('combobox', { name: 'فئة التدقيق' }).selectOption('access');
    await expect(filename).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  } finally {
    await account.close();
  }
});
