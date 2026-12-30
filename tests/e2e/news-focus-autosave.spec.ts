import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('the first local backup does not move the writing line in mobile focus mode', async ({ browser }) => {
  const { page } = await signIn(browser, 'producer@akhbar.tv', {
    viewport: { width: 390, height: 844 }, serviceWorkers: 'block',
  });
  try {
    await page.goto('/news/new');
    const toggle = page.getByRole('button', { name: 'وضع التركيز', exact: true });
    const drafts = page.locator('nav[aria-label="مسودات الأخبار المفتوحة"]');
    const editor = page.locator('#news-body-editor').getByRole('textbox');
    await toggle.press('Enter');
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await expect(drafts).toHaveCount(0);
    await editor.evaluate(field => {
      field.focus();
      document.execCommand('insertHTML', false, Array.from({ length: 56 }, (_, i) =>
        '<p>الفقرة رقم ' + (i + 1) + ' من مسودة طويلة محررة للاختبار.</p>').join(''));
    });
    const paragraph = editor.getByText('الفقرة رقم 27 من مسودة طويلة محررة للاختبار.', { exact: true });
    const before = await paragraph.evaluate(node => {
      node.scrollIntoView({ block: 'center' });
      getSelection()?.collapse(node.firstChild, 8);
      return node.getBoundingClientRect().top;
    });
    await expect(page.getByRole('status', { name: 'حالة حفظ الخبر' })).toContainText('نسخة احتياطية');
    // Refresh the shell after the debounced write, without depending on the next sync or clock tick.
    await page.evaluate(() => window.dispatchEvent(new Event('madar-record-draft')));
    await expect(drafts).toHaveCount(1);
    await expect.poll(async () => Math.abs(await paragraph.evaluate(node => node.getBoundingClientRect().top) - before)).toBeLessThanOrEqual(18);
    await expect(drafts).toBeHidden();
    await expect(editor).toBeFocused();
    expect(await paragraph.evaluate(node => getSelection()?.focusNode === node.firstChild && getSelection()?.focusOffset)).toBe(8);
    await toggle.click();
    await expect(drafts.getByRole('button', { name: 'استعادة المسودة السابقة' })).toBeVisible();
  } finally {
    await page.context().close();
  }
});
