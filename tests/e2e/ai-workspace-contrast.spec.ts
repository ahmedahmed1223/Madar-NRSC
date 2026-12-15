import { expect, test } from '@playwright/test';
import { signIn } from './helpers';
import { expectTextContrast } from './theme-contrast';

for (const theme of ['light', 'dark'] as const) {
  test('modern assistant keeps readable fields, messages and hovered controls in ' + theme, async ({ browser }) => {
    const { page, close } = await signIn(browser, 'admin@akhbar.tv', {
      viewport: { width: 1366, height: 840 }, serviceWorkers: 'block',
      beforeNavigate: async page => {
        await page.addInitScript(value => {
          localStorage.setItem('nrcs-theme', value);
          localStorage.setItem('nrcs-ui-style', 'modern');
        }, theme);
      },
    });
    try {
      await page.route('**/api/v1/ai-workspace/generation*', route => route.fulfill({ json: { data: {
        enabled: true, allowedModels: ['local'], defaultModel: 'local', requestKey: 'synthetic',
      } } }));
      await page.route('**/api/v1/ai-workspace/**/generate*', route => route.fulfill({
        contentType: 'text/event-stream', body: [
          { type: 'accepted', id: 'mock', model: 'local', createdAt: Date.now() },
          { type: 'delta', text: 'رد محلي تجريبي' }, { type: 'complete' },
        ].map(frame => 'data: ' + JSON.stringify(frame) + '\n\n').join(''),
      }));
      const html = page.locator('html');
      await expect(html).toHaveAttribute('data-ui-style', 'modern');
      await expect(html).toHaveCSS('color-scheme', theme === 'dark' ? 'dark' : 'normal');
      const launcher = page.locator('.aiw-launcher');
      await expectTextContrast(launcher);
      await launcher.hover();
      await expectTextContrast(launcher);
      await launcher.click();
      const dock = page.locator('.aiw-dock');
      const options = dock.getByRole('button', { name: 'خيارات المحادثة' });
      await options.click();
      await expectTextContrast(options);
      await expectTextContrast(dock.getByLabel('النموذج المحلي'));
      await dock.getByRole('checkbox', { name: 'محادثة مؤقتة' }).check();
      const composer = dock.getByLabel('اكتب رسالة مؤقتة');
      await expectTextContrast(composer, '::placeholder');
      await composer.fill('محادثة تحقق');
      await expectTextContrast(composer);
      const send = dock.getByRole('button', { name: 'إرسال', exact: true });
      await expect(send).toBeEnabled();
      await expectTextContrast(send);
      await send.hover();
      await expectTextContrast(send);
      await send.click();
      const reply = dock.locator('.aiw-message-assistant');
      await expect(reply).toContainText('رد محلي تجريبي');
      const action = reply.locator('.aiw-message-actions button').first();
      for (const width of [1366, 390]) {
        await page.setViewportSize({ width, height: 840 });
        await expectTextContrast(dock.locator('.aiw-message-user'));
        await expectTextContrast(reply);
        await expectTextContrast(action);
        await action.hover();
        await expectTextContrast(action);
        await expectTextContrast(dock.locator('.aiw-composer-footer small'));
      }
    } finally { await close(); }
  });
}
