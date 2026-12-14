import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('guest transfer previews before insertion and exports selection, whole library and one organization', async ({ browser }) => {
  const { page, close, errors } = await signIn(browser, 'admin@akhbar.tv', {
    viewport: { width: 390, height: 844 }, serviceWorkers: 'block',
  });
  try {
    await page.goto('/guests');
    const importGuests = page.getByRole('button', { name: 'استيراد الضيوف', exact: true });
    const exportGuests = page.getByRole('button', { name: 'تصدير الضيوف', exact: true });
    await importGuests.click();
    const preview = page.getByRole('dialog', { name: 'استيراد الضيوف' });
    const table = [
      'الاسم الكامل,الجهة,البريد الإلكتروني,الهاتف',
      'أمل عادل,جامعة الندى,amal@madar.example,+97055551982',
      'سليم باحث,جامعة الندى,salim@madar.example,0595556727',
      'امل عادل,جامعة الندى,,',
      'ضيف ملف غير صالح,مركز آخر,invalid,',
      'ضيف غير محدد,مركز آخر,,',
    ].join('\r\n');
    await preview.getByLabel('ملف الضيوف').setInputFiles({ name: 'guests.csv', mimeType: 'text/csv', buffer: Buffer.from(table) });
    await expect(preview.getByRole('status')).toContainText('جاهز للإضافة 3 · مكرر 1 · غير صالح 1');
    await expect(preview.getByLabel('استيراد الصف 4')).toBeDisabled();
    await expect(preview.getByLabel('استيراد الصف 5')).toBeDisabled();
    await preview.getByLabel('استيراد الصف 6').uncheck();
    await preview.getByRole('button', { name: 'تأكيد استيراد المحدّد (2)' }).click();
    await expect(preview).toBeHidden();
    await expect(page.getByText(/اكتمل الاستيراد/)).toBeVisible();
    const search = page.getByRole('searchbox', { name: 'البحث في دليل الضيوف' });
    await search.fill('جامعة الندى');
    await page.getByRole('checkbox', { name: 'تحديد للتصدير أمل عادل' }).check();
    await search.fill('سليم باحث');
    await exportGuests.click();
    const modal = page.getByRole('dialog', { name: 'تصدير الضيوف' });
    const scope = modal.getByLabel('نطاق التصدير');
    const contacts = modal.getByRole('checkbox', { name: /تضمين الهاتف/ });
    const download = async () => {
      const result = page.waitForEvent('download');
      await modal.getByRole('button', { name: /تنزيل الملف/ }).click();
      const file = await result;
      await expect(modal).toBeHidden();
      return readFile(await file.path());
    };
    await expect(scope).toHaveValue('selected');
    await expect(contacts).not.toBeChecked();
    await modal.getByLabel('صيغة الملف').selectOption('csv');
    const selected = (await download()).toString('utf8');
    expect(selected).toContain('أمل عادل');
    expect(selected).not.toContain('سليم باحث');
    expect(selected).not.toContain('amal@madar.example');
    await exportGuests.click();
    await scope.selectOption('all');
    await modal.getByLabel('صيغة الملف').selectOption('csv');
    const all = (await download()).toString('utf8');
    expect(all).toContain('أمل عادل');
    expect(all).toContain('سليم باحث');
    expect(all).not.toContain('ضيف غير محدد');
    await exportGuests.click();
    await scope.selectOption('organization');
    await modal.getByRole('combobox', { name: 'جهة التصدير' }).selectOption('جامعة الندى');
    await contacts.check();
    await expect(modal.getByRole('button', { name: 'تنزيل الملف (2)' })).toBeEnabled();
    const excel = await download();
    await importGuests.click();
    await preview.getByLabel('ملف الضيوف').setInputFiles({
      name: 'guests.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: excel,
    });
    await expect(preview.getByRole('status')).toContainText('جاهز للإضافة 0 · مكرر 2');
    await expect(preview).toContainText('amal@madar.example');
    await expect(preview).toContainText('0595556727');
    await expect(preview.getByRole('button', { name: /تأكيد استيراد/ })).toBeDisabled();
    await preview.getByRole('button', { name: 'إلغاء', exact: true }).click();
    expect(errors).toEqual([]);
  } finally { await close(); }
});

test('a user with view access only sees no transfer controls', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'journalist@akhbar.tv');
  try {
    await page.goto('/guests');
    await expect(page.getByRole('heading', { name: 'الضيوف', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: /استيراد الضيوف|تصدير الضيوف/ })).toHaveCount(0);
    await expect(page.getByRole('checkbox', { name: /تحديد للتصدير/ })).toHaveCount(0);
  } finally { await close(); }
});
