import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('مدير النظام يحفظ إعداد Google أو يلغي التعديل على الهاتف', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  try {
    let saved = {
      projectId: 'existing-project', clientId: 'existing.apps.googleusercontent.com', model: 'gemini-fixture',
      enabled: false, revision: 'v1', redirectUri: 'https://madar.example.test/api/v1/ai/google/callback', canSave: true, hasSecret: true,
    };
    let writes = 0;
    let reviews = 0;
    const receipt = { expiresAt: Date.now() + 120_000, nonce: 'a'.repeat(32), proof: 'b'.repeat(64) };
    await page.route('**/api/v1/admin/ai/google/settings/review', async route => {
      reviews++;
      expect(route.request().method()).toBe('POST');
      expect(route.request().postDataJSON()).toEqual({
        projectId: saved.projectId, clientId: saved.clientId, model: 'gemini-new', enabled: true,
        expectedRevision: 'v1', replaceSecret: true,
      });
      await route.fulfill({ json: { success: true, data: {
        projectId: saved.projectId, clientId: saved.clientId, model: 'gemini-new', enabled: true,
        expectedRevision: 'v1', replaceSecret: true, review: receipt,
      } } });
    });
    await page.route('**/api/v1/admin/ai/google/settings', async route => {
      if (route.request().method() === 'PUT') {
        writes++;
        expect(route.request().postDataJSON()).toEqual({
          projectId: saved.projectId, clientId: saved.clientId, model: 'gemini-new', enabled: true, expectedRevision: 'v1',
          replaceSecret: true, review: receipt, clientSecret: 'synthetic-new-client-secret',
        });
        saved = { ...saved, model: 'gemini-new', enabled: true, revision: 'v2' };
      }
      await route.fulfill({ json: saved });
    });
    await page.goto('/settings/ai');
    const title = 'الربط بحسابات الذكاء الاصطناعي';
    const panel = page.getByRole('region', { name: title });
    await expect(panel).toBeVisible();
    await panel.getByText('إعداد Gemini عبر Google', { exact: true }).click();
    const model = panel.getByLabel('معرّف نموذج Gemini');
    const secret = panel.getByLabel('سر عميل OAuth');
    await expect(model).toHaveValue(saved.model);
    await expect(secret).toHaveValue('');
    await model.fill('gemini-discarded');
    await secret.fill('discarded-synthetic-secret');
    await panel.getByRole('button', { name: 'إلغاء التغييرات' }).click();
    await expect(model).toHaveValue(saved.model);
    await expect(secret).toHaveValue('');
    expect(writes).toBe(0);
    await model.fill('gemini-new');
    await panel.getByRole('checkbox', { name: 'إتاحة ربط حساب Google' }).check();
    await secret.fill('synthetic-new-client-secret');
    await panel.getByRole('button', { name: 'مراجعة الحفظ' }).click();
    const review = page.getByRole('dialog', { name: 'مراجعة إعداد Gemini عبر Google' });
    await expect(review).toBeVisible();
    expect(reviews).toBe(1);
    expect(writes).toBe(0);
    await review.getByRole('button', { name: 'إلغاء' }).click();
    await expect(review).toHaveCount(0);
    await panel.getByRole('button', { name: 'مراجعة الحفظ' }).click();
    await expect(review).toBeVisible();
    await review.getByRole('button', { name: 'تأكيد وحفظ' }).click();
    await expect(panel.getByText(saved.redirectUri)).toBeVisible();
    expect(writes).toBe(1);
    expect(reviews).toBe(2);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  } finally { await close(); }
});
