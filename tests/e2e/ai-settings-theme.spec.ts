import { expect, test } from '@playwright/test';
import { signIn } from './helpers';
import { expectTextContrast } from './theme-contrast';

for (const theme of ['light', 'dark'] as const) {
  test('AI setup inherits the modern settings palette in ' + theme, async ({ browser }) => {
    const { page, close } = await signIn(browser, 'admin@akhbar.tv', {
      viewport: { width: theme === 'dark' ? 390 : 1360, height: 844 }, serviceWorkers: 'block',
      beforeNavigate: async page => {
        await page.addInitScript(value => {
          localStorage.setItem('nrcs-theme', value);
          localStorage.setItem('nrcs-ui-style', 'modern');
        }, theme);
      },
    });
    try {
      await page.route('**/api/v1/admin/runtime', async route => {
        const response = await route.fetch();
        const json = await response.json();
        json.data.aiProviderCatalogAvailable = true;
        return route.fulfill({ response, json });
      });
      await page.goto('/settings/ai');
      await expect(page.locator('html')).toHaveAttribute('data-ui-style', 'modern');
      await expect(page.locator('html')).toHaveCSS('color-scheme', theme === 'dark' ? 'dark' : 'normal');
      const setup = page.locator('.ai-setup-wizard');
      await expect(setup).toBeVisible();
      const surface = page.locator('section[aria-labelledby="ai-workspace-local-settings-title"]');
      await expect(surface).toBeVisible();
      await expect(setup).toHaveCSS('background-color', await surface.evaluate(node => getComputedStyle(node).backgroundColor));
      for (const selector of ['.step-badge', '.status-chip', '.row-label', '.sage-footer p', '.sage-action-bar']) {
        await expectTextContrast(setup.locator(selector).first());
      }
      for (const section of ['ai-workspace-assistant', 'ai-providers', 'ai-workspace-local', 'ai-service']) {
        const heading = page.locator('#settings-panel-' + section).getByRole('heading').first();
        await expect(heading).toBeVisible();
        await expectTextContrast(heading);
      }
      expect(await setup.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    } finally { await close(); }
  });
}
