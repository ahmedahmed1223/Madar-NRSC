import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

for (const [route, width, height] of [['/work-log-reports', 1440, 900], ['/news', 768, 1024]] as const) {
  test(`MDR-003/031 movable assistant clears ${route} controls without losing its position`, async ({ browser }) => {
    const { page, close, errors } = await signIn(browser, 'admin@akhbar.tv', {
      viewport: { width, height }, serviceWorkers: 'block',
      beforeNavigate: async page => { await page.addInitScript(() => localStorage.setItem('nrcs-ui-style', 'midone')); },
    });
    try {
      await page.goto(route);
      const target = route === '/news'
        ? page.getByRole('button', { name: /طوابير سير العمل/ })
        : page.locator('.midone-log-entries').getByRole('combobox', { name: 'حالة الإنجاز', exact: true });
      const assistant = page.locator('#workspace-ai-entry .aiw-launcher');
      await expect(target).toBeVisible();
      await target.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
      await expect(assistant).toBeVisible();
      const from = (await assistant.boundingBox())!;
      const to = (await target.boundingBox())!;
      await page.mouse.move(from.x + 10, from.y + 10);
      await page.mouse.down();
      await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 8 });
      await page.mouse.up();
      await expect.poll(() => target.evaluate(el => {
        const rect = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
      })).toBe(true);
      await target.click({ trial: true });
      await expect(assistant).toBeVisible();
      if (route === '/news') {
        await target.click();
        await page.getByRole('group', { name: 'فرز المسؤوليات' }).getByRole('button', { name: /غير مسند/ }).click();
        await target.click();
        await expect(target).toContainText('غير مسند');
      }
      await page.goto('/');
      await expect(assistant).toHaveClass(/aiw-launcher-positioned/);
      expect(errors).toEqual([]);
    } finally { await close(); }
  });
}
