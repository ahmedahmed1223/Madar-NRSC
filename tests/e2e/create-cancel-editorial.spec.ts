import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

for (const address of ['/news/new', '/news/new?breaking=1']) {
  test('discarding new news closes the editor and reopens blank ' + address, async ({ browser }) => {
    const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 } });
    try {
      await page.goto(address);
      const breaking = address.includes('breaking=1');
      const title = breaking ? page.getByRole('textbox', { name: 'العنوان', exact: true }) : page.locator('#news-headline-input');
      const cancel = page.getByRole('button', { name: breaking ? 'إلغاء إنشاء العاجل' : 'إلغاء إنشاء الخبر', exact: true });
      await title.fill('مسودة قبل الإلغاء');
      if (!breaking) await expect(page.getByRole('status').filter({ hasText: 'نسخة احتياطية على هذا الجهاز' }).first()).toBeVisible();
      await expect(cancel).toBeEnabled();
      await cancel.click();
      const dialog = page.getByRole('alertdialog');
      await dialog.getByRole('button', { name: 'متابعة التحرير', exact: true }).click();
      await expect(title).toHaveValue('مسودة قبل الإلغاء');
      await cancel.click();
      await dialog.getByRole('button', { name: 'إلغاء الإنشاء', exact: true }).click();
      await expect(page).not.toHaveURL(/\/news\/new/);
      await page.goto(address);
      await expect(title).toHaveValue('');
      await expect(page.getByText('توجد مسودة غير محفوظة على هذا الجهاز')).toHaveCount(0);
    } finally {
      await close();
    }
  });
}

test('cancels a dirty Excel import and reopens a clean wizard', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 } });
  try {
    await page.goto('/bulletins');
    const open = page.getByRole('button', { name: 'استيراد من Excel', exact: true });
    await open.click();
    const title = page.getByLabel('عنوان النشرة', { exact: true });
    await title.fill('عنوان قبل إلغاء الاستيراد');
    await page.getByRole('button', { name: 'إلغاء الاستيراد', exact: true }).click();
    const dialog = page.getByRole('alertdialog');
    await dialog.getByRole('button', { name: 'متابعة تجهيز الملف', exact: true }).click();
    await expect(title).toHaveValue('عنوان قبل إلغاء الاستيراد');
    await page.getByRole('button', { name: 'إلغاء الاستيراد', exact: true }).click();
    await dialog.getByRole('button', { name: 'إلغاء الاستيراد', exact: true }).click();
    await expect(title).toHaveCount(0);
    await open.click();
    await expect(title).toHaveValue('');
  } finally {
    await close();
  }
});

test('cancels the current achievement batch without leaving or restoring it on reload', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'journalist@akhbar.tv', { viewport: { width: 390, height: 844 } });
  try {
    await page.goto('/work-log');
    await page.getByRole('button', { name: 'إضافة إنجاز', exact: true }).click();
    await expect(page.getByRole('group', { name: 'إنجاز 1', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'إلغاء الدفعة', exact: true }).click();
    const dialog = page.getByRole('alertdialog');
    await dialog.getByRole('button', { name: 'متابعة الإدخال', exact: true }).click();
    await expect(page.getByRole('group', { name: 'إنجاز 1', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'إلغاء الدفعة', exact: true }).click();
    await dialog.getByRole('button', { name: 'إلغاء الدفعة', exact: true }).click();
    await expect(page.getByRole('group', { name: 'إنجاز 1', exact: true })).toHaveCount(0);
    await expect(page).toHaveURL(/\/work-log$/);
    await page.reload();
    await expect(page.getByRole('button', { name: 'إضافة إنجاز', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'حفظ الدفعة', exact: true })).toHaveCount(0);
  } finally {
    await close();
  }
});
