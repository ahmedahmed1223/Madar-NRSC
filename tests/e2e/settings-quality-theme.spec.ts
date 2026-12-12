import { expect, test } from '@playwright/test';
import { signIn } from './helpers';
import { expectTextContrast } from './theme-contrast';

for (const theme of ['light', 'dark'] as const) {
  test('editorial quality settings use the ' + theme + ' palette and protect an unsaved instruction', async ({ browser }, info) => {
    const { page, errors, close } = await signIn(browser, 'admin@akhbar.tv', {
      viewport: { width: theme === 'dark' ? 390 : 1440, height: 900 },
      serviceWorkers: 'block',
      beforeNavigate: async page => {
        await page.addInitScript(value => localStorage.setItem('nrcs-theme', value), theme);
      },
    });
    try {
      await page.goto('/settings/ai');
      const center = page.getByRole('region', { name: 'إدارة التعليمات التحريرية وجودة الذكاء الاصطناعي' });
      const heading = center.getByRole('heading', { name: 'التعليمات التحريرية ومركز الجودة' });
      await expect(heading).toBeVisible();
      const create = center.getByRole('button', { name: 'تعليمة جديدة' });
      await expect(create).toBeVisible();
      await expect(center.getByRole('textbox', { name: 'نص التعليمة', exact: true })).toHaveCount(0);
      await create.focus();
      await create.press('Enter');
      const instruction = center.getByRole('textbox', { name: 'نص التعليمة', exact: true });
      await instruction.fill('تُنسب الادعاءات إلى مصادرها وتُذكر حدود التحقق بوضوح.');
      const disclosure = center.locator('summary').filter({ hasText: 'معاينة محلية للتعليمة والعينة' });
      await disclosure.press('Enter');
      await expect(center.locator('pre')).toContainText('تُنسب الادعاءات');
      await expect(page.locator('html')).toHaveCSS('color-scheme', theme === 'dark' ? 'dark' : 'normal');

      await expectTextContrast(heading);
      await expectTextContrast(instruction);
      await expectTextContrast(center.getByRole('button', { name: 'التعليمات', exact: true }));
      await expectTextContrast(disclosure);
      await center.getByRole('button', { name: 'الأمثلة التحريرية', exact: true }).click();
      const discard = page.getByRole('alertdialog', { name: 'تغييرات غير محفوظة' });
      await expect(discard).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(discard).toBeHidden();
      await expect(instruction).toHaveValue(/تُنسب الادعاءات/);
      await expect.poll(() => center.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
      await page.locator('#settings-panel-ai-quality').scrollIntoViewIfNeeded();
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: info.outputPath('quality-settings-' + theme + '.png') });
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });
}
