import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('formats a list, previews it and reopens the saved note', async ({ browser }) => {
  const { page, close, errors } = await signIn(browser, 'editor@akhbar.tv');
  try {
    await page.goto('/personal-notes/new');
    await page.getByRole('textbox', { name: 'العنوان', exact: true }).fill('متابعة التقرير');
    const body = page.getByRole('textbox', { name: 'نص الملاحظة' });
    await body.fill('التصوير\nالمونتاج');
    await body.press('Control+a');
    await page.getByRole('button', { name: 'قائمة مرقمة' }).click();
    await expect(body).toHaveValue('1. التصوير\n2. المونتاج');
    await page.getByRole('button', { name: 'معاينة التنسيق' }).click();
    await expect(page.getByRole('region', { name: 'معاينة نص الملاحظة' }).locator('ol > li')).toHaveCount(2);
    await page.getByRole('button', { name: 'حفظ الملاحظة', exact: true }).click();
    const notes = page.getByRole('list', { name: 'قائمة الملاحظات' });
    await expect(notes.locator('ol > li').last()).toHaveText('المونتاج');
    await page.reload();
    await notes.getByRole('button', { name: 'متابعة التقرير', exact: true }).click();
    await expect(body).toHaveValue('1. التصوير\n2. المونتاج');
    expect(errors).toEqual([]);
  } finally { await close(); }
});
