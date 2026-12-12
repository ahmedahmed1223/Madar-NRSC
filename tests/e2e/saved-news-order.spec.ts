import { expect, test } from '@playwright/test';
import { openNav, signIn } from './helpers';

test('a named news view restores its own ordering rather than the current sort', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'editor@akhbar.tv', { serviceWorkers: 'block', viewport: { width: 1440, height: 900 } });
  try {
    await openNav(page, 'الأخبار');
    await page.locator('button[aria-controls="news-more-actions"]').click();
    const titleHeader = page.getByRole('columnheader', { name: 'عنوان الخبر والموضوع', exact: true });
    const sort = titleHeader.getByRole('button', { name: 'عنوان الخبر والموضوع', exact: true });
    await sort.click();
    await expect(titleHeader).toHaveAttribute('aria-sort', 'ascending');
    await page.getByRole('button', { name: 'حفظ الفلتر الحالي', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'حفظ فلتر الأخبار', exact: true });
    await dialog.getByRole('textbox', { name: 'اسم الفلتر', exact: true }).fill('أخباري مرتبة بالعنوان');
    await dialog.getByRole('button', { name: 'حفظ', exact: true }).click();
    await expect(dialog).toBeHidden();

    await sort.click();
    await expect(titleHeader).toHaveAttribute('aria-sort', 'descending');
    await page.reload();
    await page.locator('button[aria-controls="news-more-actions"]').click();
    await expect(titleHeader).toHaveAttribute('aria-sort', 'descending');
    await page.getByLabel('الفلاتر المحفوظة', { exact: true }).selectOption({ label: 'أخباري مرتبة بالعنوان' });
    await expect(titleHeader).toHaveAttribute('aria-sort', 'ascending');
    const titles = await page.locator('[data-news-id] [role=checkbox]').evaluateAll(boxes => boxes.map(box =>
      (box.getAttribute('aria-label') || '').replace(/^تحديد الخبر: /, '')));
    expect(titles.length).toBeGreaterThan(1);
    expect(titles).toEqual([...titles].sort((a, b) => a.localeCompare(b, 'ar', { numeric: true, sensitivity: 'base' })));
    const rows = (await (await page.request.get('/api/v1/saved-news-filters')).json()).rows;
    expect(rows.find((row: { d: { name: string } }) => row.d.name === 'أخباري مرتبة بالعنوان').d.definition)
      .toMatchObject({ sortKey: 'title', sortDir: 'asc' });
  } finally {
    await close();
  }
});
