import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('administrator can find new settings without enabling AI or connecting a partner', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  try {
    await page.goto('/settings');
    const search = page.getByRole('searchbox', { name: 'البحث في الإعدادات' });
    const sections = page.getByRole('navigation', { name: 'أقسام الإعدادات' });
    await search.fill('سياسة المراسلات');
    await sections.getByRole('button', { name: 'حالة النظام', exact: true }).click();
    await page.getByRole('button', { name: 'سياسة المراسلات', exact: true }).click();
    await expect(page.locator('#settings-panel-messages')).toBeFocused();

    await search.fill('إعدادات خدمة الذكاء الاصطناعي');
    await sections.getByRole('button', { name: 'الذكاء الاصطناعي', exact: true }).click();
    await expect(page).toHaveURL(/\/settings\/ai$/);
    await page.getByRole('button', { name: 'إعدادات خدمة الذكاء الاصطناعي', exact: true }).click();
    await expect(page.locator('#settings-panel-ai-service')).toBeFocused();
    await expect(page.getByRole('heading', { name: 'إعدادات خدمة الذكاء الاصطناعي' })).toBeVisible();

    await search.fill('AQ Tasks');
    await sections.getByRole('button', { name: 'التخزين', exact: true }).click();
    await page.getByRole('tab', { name: 'اتصال الخدمات' }).click();
    await expect(page.getByText('ربط AQ Tasks', { exact: true })).toBeVisible();
  } finally { await close(); }
});
