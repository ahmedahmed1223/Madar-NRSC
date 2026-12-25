import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

for (const [route, prompt, width] of [
  ['news-preparation', 'راجع قبل التسليم', 1366],
  ['programmes-preparation', 'ابنِ خطة الحلقة', 375],
] as const) {
  test(`editorial modes in ${route} offer local next steps without sending a draft`, async ({ browser }) => {
    const attempts: string[] = [];
    const { page, close, errors } = await signIn(browser, 'admin@akhbar.tv', {
      serviceWorkers: 'block',
      beforeNavigate: async page => {
        await page.route('**/*', async request => {
          const url = new URL(request.request().url());
          if (url.pathname.endsWith('/generate') || url.pathname.endsWith('/copilot') || url.port === '11434') {
            attempts.push(url.pathname);
            return request.abort();
          }
          return request.continue();
        });
      },
    });
    try {
      await page.setViewportSize({ width, height: 800 });
      await page.goto('/' + route);
      const entry = page.getByRole('group', { name: 'محادثة مع مساعد مدار' });
      await entry.getByRole('button', { name: 'الوضع الاستباقي' }).click();
      const dock = page.locator('.aiw-dock[aria-label="مساحة مساعد مدار"]');
      const step = dock.getByRole('group', { name: 'اقتراح استباقي' });
      await expect(step.getByRole('button', { name: prompt })).toBeVisible();
      await step.getByRole('button', { name: prompt }).click();
      const input = dock.getByLabel('اكتب رسالتك', { exact: true });
      await expect(input).toHaveValue(/المقدمة|الجمهور/);
      await input.fill('إجمالي العائلات ١٢');
      const tools = dock.getByRole('button', { name: 'أدوات ومقترحات المحادثة', exact: true });
      await expect(tools).toHaveAttribute('aria-expanded', 'true');
      await expect(step.getByRole('button', { name: 'دقّق الأرقام' })).toBeVisible();
      await tools.click();
      await expect(tools).toHaveAttribute('aria-expanded', 'false');
      await expect(step).toBeHidden();
      await tools.click();
      await expect(step.getByRole('button', { name: 'دقّق الأرقام' })).toBeVisible();
      await step.getByRole('button', { name: 'دقّق الأرقام' }).click();
      await expect(input).toHaveValue(/١٢\nاعرض الأرقام/);
      await dock.getByRole('button', { name: 'الوضع الحر' }).click();
      await expect(input).toHaveValue(/١٢\nاعرض الأرقام/);
      await expect(step).toHaveCount(0);
      expect(await dock.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
      const save = dock.getByRole('button', { name: 'حفظ المسودة', exact: true });
      await save.click({ timeout: 5000 });
      await expect(save).toHaveCount(0);
      await dock.getByRole('button', { name: 'إغلاق مساحة المساعد' }).click({ timeout: 5000 });
      await expect(dock).toBeHidden();
      expect(attempts).toEqual([]);
      expect(errors).toEqual([]);
    } finally { try { if (!page.isClosed()) await page.goto('/'); } finally { await close(); } }
  });
}
