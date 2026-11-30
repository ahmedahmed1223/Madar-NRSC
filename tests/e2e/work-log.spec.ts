import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('an employee records several achievements in one daily batch', async ({ browser }) => {
  const staff = await signIn(browser, 'journalist@akhbar.tv');
  try {
    const page = staff.page;
    await page.goto('/tasks');
    await page.getByRole('button', { name: 'سجل العمل', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'سجل العمل', exact: true })).toBeVisible();
    const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'UTC' }).format(new Date());
    await page.getByLabel('تاريخ العمل').fill(today);
    await page.getByRole('button', { name: 'إضافة إنجاز', exact: true }).click();
    await page.getByRole('button', { name: 'إضافة إنجاز', exact: true }).click();
    const batch = page.getByRole('group').filter({ has: page.getByLabel('ملخص الإنجاز *', { exact: true }) });
    for (const [index, summary] of ['الإنجاز التجريبي الأول', 'الإنجاز التجريبي الثاني'].entries()) {
      const item = batch.nth(index);
      const required = item.locator('input[required]');
      await required.nth(0).fill('مادة اختبار السجل');
      await item.getByLabel('ملخص الإنجاز *', { exact: true }).fill(summary);
    }
    await page.getByRole('button', { name: 'حفظ الدفعة', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: 'حُفظت دفعة الإنجازات' })).toBeVisible();
    await expect(page.getByText('الإنجاز التجريبي الأول', { exact: true })).toBeVisible();
    await expect(page.getByText('الإنجاز التجريبي الثاني', { exact: true })).toBeVisible();
  } finally {
    await staff.close();
  }
});
