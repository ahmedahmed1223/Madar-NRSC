import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('coverage timeline labels a linked article’s recorded dates and source in Arabic', async ({ browser }, testInfo) => {
  const { page, close, errors } = await signIn(browser, 'editor@akhbar.tv', {
    viewport: { width: 1440, height: 900 }, serviceWorkers: 'block',
  });
  try {
    const readNews = async () => {
      const { collections } = await (await page.request.get('/api/v1/data')).json();
      return collections.news.find((row: { id: string }) => row.id === 'nws-1');
    };
    const before = await readNews();
    expect(before.d.eventDate).not.toBe(before.d.publishDate);
    await page.goto('/stories');
    await page.getByRole('button', { name: 'فتح ملف التغطية: الانتخابات البرلمانية 2026', exact: true }).click();
    await page.getByRole('tab', { name: 'غرفة العمليات', exact: true }).click();
    const timeline = page.getByRole('list', { name: 'آخر أحداث التغطية', exact: true });
    const article = timeline.getByRole('listitem').filter({ hasText: 'أُضيف خبر' }).filter({ hasText: before.d.title });
    await expect(article.getByRole('link', { name: before.d.title, exact: true })).toHaveAttribute('href', '/news/nws-1');
    const eventDate = article.getByText('تاريخ الحدث المسجّل', { exact: true }).locator('..').locator('time');
    const published = article.getByText('أول نشر مسجّل', { exact: true }).locator('..').locator('time');
    await expect(eventDate).toHaveAttribute('datetime', new Date(before.d.eventDate).toISOString());
    await expect(published).toHaveAttribute('datetime', new Date(before.d.publishDate).toISOString());
    await expect(article.getByText(before.d.sourceName, { exact: true })).toBeVisible();

    for (const [width, scheme] of [[1440, 'light'], [390, 'dark']] as const) {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
      await expect.poll(() => page.locator('html').evaluate(node => node.classList.contains('dark'))).toBe(scheme === 'dark');
      await article.scrollIntoViewIfNeeded();
      await expect(eventDate).toBeVisible();
      await expect(published).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      if (process.env.MADAR_WORKSPACE_SCREENSHOTS === 'true') {
        await page.screenshot({ path: testInfo.outputPath('coverage-timeline-' + width + '-' + scheme + '.png'), animations: 'disabled' });
      }
    }
    expect((await readNews()).v).toBe(before.v);
    expect(errors).toEqual([]);
  } finally { await close(); }
});
