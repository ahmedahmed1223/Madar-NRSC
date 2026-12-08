import { expect, test } from '@playwright/test';
import { openNav, signIn } from './helpers';

test('news fields survive an immediate reload, including embargo fields', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'editor@akhbar.tv');
  await openNav(page, 'الأخبار');
  await page.locator('button[title="تحرير الخبر"]').first().click();
  const title = page.getByPlaceholder('اكتب عنواناً جذاباً ودقيقاً يصف جوهر الحدث...');
  await title.fill('مسودة لا تضيع عند التحديث');
  await page.fill('#news-embargo', '2027-01-01T09:00');
  page.removeAllListeners('dialog');
  page.on('dialog', dialog => void dialog.accept());
  await page.reload();
  await page.getByRole('button', { name: 'استعادة المسودة الآن' }).click();
  await expect(title).toHaveValue('مسودة لا تضيع عند التحديث');
  await expect(page.locator('#news-embargo')).toHaveValue('2027-01-01T09:00');
  await close();
});

test('an immediate in-app route change flushes the pending news draft', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'editor@akhbar.tv');
  const installPause = () => {
    const nativeSetTimeout = window.setTimeout.bind(window);
    window.setTimeout = ((handler: TimerHandler, timeout?: number, ...args: unknown[]) =>
      nativeSetTimeout(handler, timeout === 400 ? 60_000 : timeout, ...args)) as typeof window.setTimeout;
  };
  await page.evaluate(installPause);
  await openNav(page, 'الأخبار');
  await page.locator('button[title="تحرير الخبر"]').first().click();
  const title = page.getByPlaceholder('اكتب عنواناً جذاباً ودقيقاً يصف جوهر الحدث...');
  await title.fill('مسودة تبقى بعد مغادرة المحرر فوراً');
  // A browser-history change is within the app: beforeunload does not fire.
  await page.evaluate(() => window.history.back());
  await expect(title).toHaveCount(0);
  await page.evaluate(() => window.history.forward());
  await expect(title).toBeVisible();
  const restore = page.getByRole('button', { name: 'استعادة المسودة الآن' });
  await expect(restore).toBeVisible();
  await restore.click();
  await expect(title).toHaveValue('مسودة تبقى بعد مغادرة المحرر فوراً');
  await close();
});
