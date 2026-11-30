import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('an employee records several achievements in one daily batch', async ({ browser }) => {
  const staff = await signIn(browser, 'journalist@akhbar.tv');
  try {
    const page = staff.page;
    await page.goto('/work-log');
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
    await page.getByRole('button', { name: 'تقرير إنجازي', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'تقرير إنجازي', exact: true })).toBeVisible();
    await page.getByRole('combobox', { name: 'الفترة', exact: true }).selectOption('custom');
    await page.getByLabel('من تاريخ', { exact: true }).fill(today);
    await page.getByLabel('إلى تاريخ', { exact: true }).fill(today);
    await page.getByRole('combobox', { name: 'مصدر الإنجاز', exact: true }).selectOption('manual');
    await page.getByRole('button', { name: 'عرض التقرير', exact: true }).click();
    const report = page.getByRole('region', { name: 'تفاصيل الإنجازات' });
    await expect(report.getByText('الإنجاز التجريبي الأول', { exact: true })).toBeVisible();
    await expect(report.getByText('الإنجاز التجريبي الثاني', { exact: true })).toBeVisible();
    await page.getByRole('combobox', { name: 'مصدر الإنجاز', exact: true }).selectOption('cg');
    await page.getByRole('button', { name: 'عرض التقرير', exact: true }).click();
    await expect(report.getByText('لا توجد إنجازات تطابق الفترة والمصدر المحددين.')).toBeVisible();
  } finally {
    await staff.close();
  }
});
