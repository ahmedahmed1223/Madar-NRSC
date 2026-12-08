import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('saves task search and sort and restores a personal default only in a fresh tab', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 } });
  try {
    await page.goto('/tasks');
    const modes = page.getByRole('group', { name: 'طريقة العرض' });
    await modes.getByRole('button', { name: 'قائمة', exact: true }).click();
    const search = page.getByRole('searchbox', { name: 'بحث في المهام' });
    const sort = page.getByRole('combobox', { name: 'ترتيب المهام' });
    await search.fill('تكليف المساء');
    await sort.selectOption('TITLE');
    await page.getByRole('button', { name: 'الفلاتر', exact: true }).click();
    await page.getByRole('button', { name: 'حفظ الفلتر الحالي' }).click();
    await page.getByLabel('اسم العرض المحفوظ').fill('متابعة المساء');
    await page.getByRole('button', { name: 'حفظ', exact: true }).click();

    await search.fill('استعلام عابر');
    await sort.selectOption('FOLLOW_UP');
    await page.getByRole('button', { name: 'متابعة المساء', exact: true }).click();
    await expect(search).toHaveValue('تكليف المساء');
    await expect(sort).toHaveValue('TITLE');

    await page.getByRole('button', { name: 'العرض الافتراضي: متابعة المساء', exact: true }).click();
    await expect(page.getByRole('button', { name: 'العرض الافتراضي: متابعة المساء', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: 'إعادة ضبط الفلاتر' }).click();
    await expect(search).toHaveValue('');
    await page.reload();
    await expect(search).toHaveValue('');

    const fresh = await page.context().newPage();
    await fresh.goto('/tasks');
    await expect(fresh.getByRole('searchbox', { name: 'بحث في المهام' })).toHaveValue('تكليف المساء');
    await expect(fresh.getByRole('combobox', { name: 'ترتيب المهام' })).toHaveValue('TITLE');
    expect(await fresh.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await fresh.close();
  } finally {
    await close();
  }
});
