import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('unsupported voice recording explains the file alternative without losing the message', async ({ browser }) => {
  const { page, errors, close } = await signIn(browser, 'editor@akhbar.tv', {
    viewport: { width: 390, height: 844 },
    beforeNavigate: async page => {
      await page.addInitScript(() => {
        Object.defineProperty(window, 'MediaRecorder', { configurable: true, value: undefined });
      });
    },
  });
  try {
    await page.goto('/messages/general');
    const thread = page.getByRole('region', { name: 'محادثة عام', exact: true });
    const composer = thread.getByLabel('نص الرسالة', { exact: true });
    await composer.fill('مسودة مع تسجيل خارجي');
    await thread.getByLabel('مرفقات الرسالة', { exact: true }).click();
    await thread.getByRole('button', { name: 'ملاحظة صوتية', exact: true }).click();
    const voice = page.getByRole('dialog', { name: 'ملاحظة صوتية', exact: true });
    await expect(voice).toContainText('يمكنك إرفاق ملف صوتي');
    await expect(voice.getByRole('button', { name: 'تسجيل ملاحظة صوتية', exact: true })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(voice).toHaveCount(0);
    await expect(composer).toHaveValue('مسودة مع تسجيل خارجي');
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
});
