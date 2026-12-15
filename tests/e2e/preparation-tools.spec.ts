import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('news preparation keeps one visible tool strip and a bulletin entry on phones, tablets and laptops', async ({ browser }, info) => {
  const { page, errors, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const generation: string[] = [];
    await page.route('**/api/v1/ai/copilot', route => {
      generation.push(route.request().method());
      return route.abort();
    });
    await page.goto('/news-preparation');
    const tools = page.getByRole('navigation', { name: 'أجزاء مساحة الإعداد' });
    const bulletins = page.getByRole('link', { name: 'النشرات وقصصها' });
    const chat = page.getByRole('heading', { name: 'المحادثة مع المساعد' });
    for (const [width, height] of [[1366, 768], [1024, 768], [820, 1180], [390, 844]]) {
      await page.setViewportSize({ width, height });
      await page.evaluate(dark => document.documentElement.classList.toggle('dark', dark), width === 820);
      await expect(tools).toHaveCount(1);
      await expect(tools.getByRole('button')).toHaveCount(5);
      await expect(bulletins).toHaveAttribute('href', '/bulletins');
      await expect(bulletins).toBeInViewport();
      for (const button of await tools.getByRole('button').all()) await expect(button).toBeInViewport();
      await tools.getByRole('button', { name: /المساعد/ }).click();
      await expect(chat).toBeFocused();
      await expect(chat).toBeInViewport();
      await expect(page.locator('.aiw-launcher:not(.aiw-launcher-positioned)')).toBeHidden();
      await expect(tools.getByRole('button', { pressed: true })).toHaveCount(1);
      await expect(page.locator('#app-main')).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
      if (process.env.MADAR_WORKSPACE_SCREENSHOTS === 'true') {
        await page.screenshot({ path: info.outputPath('preparation-' + width + '.png'), animations: 'disabled' });
      }
      await tools.getByRole('button', { name: /المصادر|البحث التحريري/ }).click();
      await expect(page.getByRole('heading', { name: 'المصادر والسياق' })).toBeInViewport();
      await tools.getByRole('button', { name: /الأفكار/ }).click();
      await expect(page.getByRole('heading', { name: 'بنك الأفكار' })).toBeInViewport();
      await tools.getByRole('button', { name: /البداية|المراجعة/ }).click();
    }
    await bulletins.click();
    await expect(page).toHaveURL(/\/bulletins$/);
    expect(generation).toEqual([]);
    expect(errors).toEqual([]);
  } finally { await close(); }
});

test('news preparation hides the bulletin shortcut when the module is unavailable', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', {
    serviceWorkers: 'block',
    beforeNavigate: async p => {
      await p.route('**/api/v1/data', async route => {
        const response = await route.fetch();
        const data = await response.json();
        data.modules.bulletins = false;
        await route.fulfill({ response, json: data });
      });
    },
  });
  try {
    await page.goto('/news-preparation');
    await expect(page.getByRole('navigation', { name: 'أجزاء مساحة الإعداد' })).toBeVisible();
    await expect(page.locator('main a[href="/bulletins"]')).toHaveCount(0);
  } finally { await close(); }
});
