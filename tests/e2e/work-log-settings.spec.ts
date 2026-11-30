import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('retains work-log settings drafts across scopes and saves the keyboard order', async ({ browser }) => {
  const account = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 } });
  try {
    const { page } = account;
    await page.goto('/work-log-settings');
    const selector = page.getByLabel('اختر القسم أو قالب المؤسسة');
    await expect.poll(() => selector.getByRole('option').count()).toBeGreaterThan(2);
    const scope = await selector.getByRole('option').nth(1).getAttribute('value');
    const otherScope = await selector.getByRole('option').nth(2).getAttribute('value');
    expect(scope).toBeTruthy();
    expect(otherScope).toBeTruthy();
    await selector.selectOption(scope!);
    await page.getByRole('button', { name: 'إضافة نموذج', exact: true }).click();
    await page.getByLabel('اسم النموذج', { exact: true }).fill('نموذج تحقق الترتيب');
    await page.getByRole('button', { name: 'إضافة حقل', exact: true }).click();
    const fields = page.getByRole('list', { name: 'حقول النموذج بالترتيب' });
    await fields.getByLabel('اسم الحقل', { exact: true }).last().fill('وصف المادة');
    await fields.getByRole('button', { name: 'نقل وصف المادة لأعلى', exact: true }).press('Enter');
    const templates = page.getByRole('list', { name: 'النماذج بالترتيب' });
    await templates.getByRole('button', { name: 'نقل نموذج تحقق الترتيب لأعلى', exact: true }).press('Enter');
    await selector.selectOption(otherScope!);
    await expect(page.getByLabel('اسم النموذج', { exact: true })).not.toHaveValue('نموذج تحقق الترتيب');
    await selector.selectOption(scope!);
    await expect(page.getByLabel('اسم النموذج', { exact: true })).toHaveValue('نموذج تحقق الترتيب');
    await expect(fields.getByLabel('اسم الحقل', { exact: true }).first()).toHaveValue('وصف المادة');
    await fields.getByRole('button', { name: 'حذف وصف المادة', exact: true }).click();
    const removal = page.getByRole('alertdialog', { name: 'حذف حقل' });
    await expect(removal).toBeVisible();
    await removal.getByRole('button', { name: 'إلغاء', exact: true }).click();
    await expect(fields.getByLabel('اسم الحقل', { exact: true }).first()).toHaveValue('وصف المادة');

    const save = page.getByRole('button', { name: 'حفظ الإعدادات', exact: true });
    await save.click();
    await expect(save).toBeDisabled();
    await expect(page.getByText('الإعدادات مطابقة للنسخة المحفوظة.')).toBeVisible();
    await page.reload();
    await selector.selectOption(scope!);
    await expect(page.getByLabel('اسم النموذج', { exact: true })).toHaveValue('نموذج تحقق الترتيب');
    await expect(fields.getByLabel('اسم الحقل', { exact: true }).first()).toHaveValue('وصف المادة');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  } finally {
    await account.close();
  }
});
