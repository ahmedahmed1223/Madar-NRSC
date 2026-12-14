import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('a standalone news draft restores a flag-only edit and saves a cleared flag across reloads', async ({ browser }) => {
  const { page, close, errors } = await signIn(browser, 'editor@akhbar.tv');
  try {
    const headline = 'اختبار الحالة التحريرية للخبر ' + Date.now();
    const flag = page.getByRole('combobox', { name: 'الحالة التحريرية للخبر', exact: true });
    const save = async (name: string) => {
      const receipt = page.waitForResponse(response => response.url().endsWith('/api/v1/data/sync') &&
        response.request().method() === 'POST' && response.request().postDataJSON()?.ops?.some(
          (op: { c: string; d?: { title?: string } }) => op.c === 'news' && op.d?.title === headline));
      await page.getByRole('button', { name, exact: true }).click();
      const result = (await (await receipt).json()).results.find(
        (entry: { row?: { c: string; d?: { title?: string } } }) => entry.row?.c === 'news' && entry.row.d?.title === headline);
      expect(result).toMatchObject({ ok: true, row: { d: { title: headline, status: 'DRAFT' } } });
      return result.row;
    };
    await page.goto('/news/new');
    await page.locator('#news-headline-input').fill(headline);
    await page.getByRole('textbox', { name: 'محتوى الخبر', exact: true }).fill('نص الخبر قبل مراجعة المصدر.');
    await flag.selectOption('bflag-proofread');
    const saved = await save('حفظ كمسودة');
    expect(saved.d.editorialFlagId).toBe('bflag-proofread');
    await expect(page).toHaveURL(url => url.pathname === '/news/' + saved.id);
    // The route changes before the committed editor loads its baseline and releases the new draft guard.
    const edit = page.getByRole('button', { name: 'حفظ التغييرات', exact: true });
    await expect(edit).toBeEnabled();
    await expect(page.getByLabel('حالة حفظ الخبر')).toHaveText(/لا توجد تغييرات غير محفوظة|تم الحفظ على الخادم/);
    await page.reload();
    await expect(flag).toHaveValue('bflag-proofread');
    await expect(edit).toBeEnabled();

    // Restore the empty selection as a pending change while the server still holds the old flag.
    await flag.selectOption('');
    page.removeAllListeners('dialog');
    page.on('dialog', dialog => void dialog.accept());
    await page.reload();
    await page.getByRole('button', { name: 'استعادة المسودة الآن' }).click();
    await expect(flag).toHaveValue('');
    await expect(page.locator('#news-headline-input')).toHaveValue(headline);
    const cleared = await save('حفظ التغييرات');
    expect(cleared.id).toBe(saved.id);
    expect(cleared.d).not.toHaveProperty('editorialFlagId');
    await expect(page.getByLabel('حالة حفظ الخبر')).toContainText('تم الحفظ على الخادم');
    await page.reload();
    await expect(page.locator('#news-headline-input')).toHaveValue(headline);
    await expect(flag).toHaveValue('');
    await expect(page.getByRole('button', { name: 'استعادة المسودة الآن' })).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally { await close(); }
});
