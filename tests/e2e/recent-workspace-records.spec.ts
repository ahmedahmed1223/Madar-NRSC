import { expect, test } from '@playwright/test';
import { openNav, signIn } from './helpers';

test('launcher resumes a record opened from its own screen without storing its title', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'editor@akhbar.tv', { serviceWorkers: 'block' });
  try {
    await page.keyboard.press('Control+k');
    const launcher = page.getByRole('dialog', { name: 'البحث الموحد' });
    await expect(launcher.getByRole('status').filter({ hasText: 'لا توجد سجلات مفتوحة حديثًا' })).toBeVisible();
    await page.keyboard.press('Escape');
    await openNav(page, 'الأخبار');
    await page.locator('button[title="تحرير الخبر"]').first().click();
    const headline = page.locator('#news-headline-input');
    await expect(headline).not.toHaveValue('');
    const title = await headline.inputValue();
    const pathname = new URL(page.url()).pathname;
    const id = decodeURIComponent(pathname.split('/').at(-1) || '');
    expect(id).not.toBe('');
    await expect.poll(() => page.evaluate(() => Object.keys(localStorage)
      .filter(key => key.startsWith('nrcs-recent-records:'))
      .flatMap(key => JSON.parse(localStorage.getItem(key) || '[]'))))
      .toEqual([{ kind: 'news', id }]);
    await openNav(page, 'الرئيسية');
    await page.reload();
    await expect(page.locator('main')).toBeVisible();
    await page.keyboard.press('Control+k');
    await expect(launcher.getByText('فتح مؤخراً', { exact: true })).toBeVisible();
    const recent = launcher.getByRole('option').filter({ hasText: title });
    await expect(recent).toHaveCount(1);
    await recent.click();
    await expect(headline).toHaveValue(title);
    await expect.poll(() => new URL(page.url()).pathname).toBe(pathname);
    await openNav(page, 'الرئيسية');
    await page.keyboard.press('Control+k');
    await launcher.getByRole('button', { name: 'مسح السجل' }).click();
    await expect(launcher.getByText('فتح مؤخراً', { exact: true })).toHaveCount(0);
    await expect(launcher.getByRole('status').filter({ hasText: 'لا توجد سجلات مفتوحة حديثًا' })).toBeVisible();
  } finally {
    await close();
  }
});
