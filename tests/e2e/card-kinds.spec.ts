import { expect, test } from '@playwright/test';
import { openNav, openSettingsSection, signIn } from './helpers';

test('a configured news type is searchable when assigning work and filtering assignments on mobile', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 } });
  const name = 'تغطية ميدانية ' + Date.now();
  const title = 'تكليف ' + name;
  try {
    await page.goto('/settings');
    await openSettingsSection(page, 'قوائم الإنتاج');
    await page.getByRole('tab', { name: 'أنواع الأخبار في التكليفات' }).click();
    await page.getByLabel('اسم نوع الخبر الجديد').fill(name);
    await page.getByRole('button', { name: 'إضافة نوع', exact: true }).click();
    await page.getByRole('button', { name: 'حفظ الأنواع', exact: true }).click();
    await expect(page.getByText('حُفظت أنواع الأخبار في التكليفات', { exact: true })).toBeVisible();
    await page.reload();
    await openNav(page, 'التكليفات');
    await page.getByRole('button', { name: 'تكليف حر', exact: true }).click();
    const form = page.getByRole('region', { name: 'تكليف حر جديد' });
    await form.getByLabel('عنوان المادة *', { exact: true }).fill(title);
    await form.getByLabel('بحث: أنواع الأخبار والمواد').fill(name);
    const select = form.getByLabel('نوع المادة', { exact: true });
    await expect(select.locator('option')).toHaveCount(2);
    await select.selectOption({ label: name });
    await form.getByRole('button', { name: 'إنشاء التكليف', exact: true }).click();
    await expect(form).toBeHidden();
    await page.goto('/cards');
    await page.getByRole('combobox', { name: 'التكليفات', exact: true }).selectOption('ALL');
    const list = page.getByRole('region', { name: 'كل التكليفات' });
    await list.getByLabel('بحث: أنواع الأخبار والمواد').fill(name);
    await list.getByLabel('نوع المادة', { exact: true }).selectOption({ label: name });
    await expect(list.getByText(title, { exact: true }).first()).toBeVisible();
    await expect(list.getByLabel('بحث: أنواع الأخبار والمواد')).toHaveValue('');
  } finally { await close(); }
});
