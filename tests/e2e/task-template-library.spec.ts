import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('finds and applies a photography task template in the mobile assignment form', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 } });
  try {
    await page.goto('/tasks');
    await page.getByRole('button', { name: 'إسناد مهمة جديدة', exact: true }).click();
    await page.getByRole('button', { name: 'اختيار قالب مهمة', exact: true }).click();
    const picker = page.getByRole('dialog', { name: 'اختيار قالب مهمة' });
    await picker.getByRole('searchbox', { name: 'بحث القوالب' }).fill('تصوير مقابلة');
    await picker.getByRole('combobox', { name: 'القالب', exact: true }).selectOption('tpl-camera-interview');
    await expect(picker.getByText('تسليم المقابلة واللقطات المساندة', { exact: true })).toBeVisible();
    await picker.getByRole('button', { name: 'تطبيق القالب' }).click();
    await expect(page.locator('#task-title-input')).toHaveValue('تصوير مقابلة');
    await expect(page.getByLabel('تصنيف المهمة')).toHaveValue('field');
    await expect(page.getByLabel('درجة الأولوية')).toHaveValue('HIGH');
    await expect(page.getByText('تسليم المقابلة واللقطات المساندة', { exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  } finally {
    await close();
  }
});
