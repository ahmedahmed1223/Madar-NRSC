import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('chat distinguishes unavailable models from network errors, recovers in place and preserves text', async ({ browser }) => {
  const account = await signIn(browser, 'editor@akhbar.tv', { serviceWorkers: 'block', viewport: { width: 390, height: 844 } });
  const { page } = account;
  try {
    let state = 'down';
    await page.route('**/api/v1/ai-workspace/generation*', route => {
      if (state === 'down') return route.fulfill({ status: 503, json: {} });
      return route.fulfill({ json: { data: state === 'empty' ? { enabled: false, allowedModels: [] }
        : { enabled: true, allowedModels: ['demo'], defaultModel: 'demo', requestKey: 'synthetic' } } });
    });
    await page.getByRole('button', { name: /^فتح مساحة الذكاء الاصطناعي/ }).click();
    const dock = page.locator('.aiw-dock');
    await expect(dock.getByText(/تعذّر التحقق من نماذج المحادثة/)).toBeVisible({ timeout: 6000 });
    await dock.getByRole('button', { name: 'بدء محادثة', exact: true }).click();
    const field = dock.getByLabel('اكتب رسالتك');
    await field.fill('مسودة تبقى أثناء إعادة الفحص');
    state = 'empty';
    await dock.getByRole('button', { name: 'إعادة الفحص' }).click();
    await expect(dock.getByText(/لا يوجد نموذج محادثة متاح لحسابك/)).toBeVisible();
    await expect(dock.getByRole('button', { name: 'إعداد نماذج المحادثة' })).toHaveCount(0);
    state = 'ready';
    await dock.getByRole('button', { name: 'إعادة الفحص' }).click();
    await expect(dock.getByRole('button', { name: 'إعادة الفحص' })).toHaveCount(0);
    await expect(dock.getByRole('button', { name: 'خيارات المحادثة' })).toHaveAttribute('title', /demo/);
    await expect(field).toHaveValue('مسودة تبقى أثناء إعادة الفحص');
  } finally { await account.close(); }
});

test('chat directs the administrator to the independent model policy', async ({ browser }) => {
  const account = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  const { page } = account;
  try {
    await page.getByRole('button', { name: /^فتح مساحة الذكاء الاصطناعي/ }).click();
    const settings = page.getByRole('button', { name: 'إعداد نماذج المحادثة' });
    await expect(settings).toBeVisible({ timeout: 6000 });
    await settings.click();
    await expect(page.getByRole('heading', { name: 'نماذج المحادثة والمشاريع' })).toBeVisible();
  } finally { await account.close(); }
});
